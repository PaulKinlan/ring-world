import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { decodeCrashReplay, encodeCrashReplay, encodeCrashReplayTs } from './codec.ts';
import {
  CRASH_REPLAY_FORMAT_VERSION,
  CRASH_REPLAY_MAX_ENCODED_BYTES,
  type CrashReplayAnchor,
  type CrashReplayTick,
  type CrashReplayTrace,
} from './types.ts';
import {
  getReplayCodecWasmBytes,
  resetReplayCodecWasmCacheForTests,
  tryEncodeCrashReplayWasm,
} from './wasm.ts';

function makeAnchor(over: Partial<CrashReplayAnchor> = {}): CrashReplayAnchor {
  const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  return {
    v: CRASH_REPLAY_FORMAT_VERSION,
    spec,
    spawn: { ts0: 2, s: 14.5, u: -3.25, h: 12.75 },
    look: [0.4, -0.15],
    timeS: 42.5,
    mode: 'walk',
    flySpeed: 1.5,
    tick: 100,
    worldTick: 200,
    consumedX: 1.25,
    consumedY: -0.75,
    timeScale: 1,
    initialButtons: 0b101,
    ...over,
  };
}

function makeRichTicks(count: number, highEntropy = false): CrashReplayTick[] {
  const ticks: CrashReplayTick[] = [];
  for (let i = 0; i < count; i++) {
    if (!highEntropy && i % 200 >= 20) {
      ticks.push({
        buttons: 0b101,
        moveX: 60,
        moveY: -30,
        dLookX: 0,
        dLookY: 0,
        dWheel: 0,
        dJumpPresses: 0,
        dFlyTogglePresses: 0,
        dSurveyPresses: 0,
      });
      continue;
    }
    ticks.push({
      buttons: (i * 17 + 3) & 0xffff,
      moveX: ((i * 13) % 256) - 128,
      moveY: ((i * 29) % 256) - 128,
      dLookX: ((i * 733) % 4096) - 2048,
      dLookY: ((i * 911) % 4096) - 2048,
      dWheel: i % 5 === 0 ? ((i * 7) % 128) - 64 : 0,
      dJumpPresses: i % 11 === 0 ? (i % 4) + 1 : 0,
      dFlyTogglePresses: i % 23 === 0 ? 2 : 0,
      dSurveyPresses: i % 37 === 0 ? 1 : 0,
      ...(i % 19 === 0 ? { dtS: 1 / 60 + (i % 4) * 0.002 } : {}),
      ...(i % 29 === 0 ? { mode: i % 58 === 0 ? 'fly' : 'walk' } : {}),
      ...(i % 31 === 0 ? { flySpeed: 0.5 + (i % 5) * 0.4 } : {}),
    });
  }
  return ticks;
}

describe('sim/replay WASM binary RLE/delta-varint & base64url encoder', () => {
  it('stays strictly <= 4,096 bytes with zero imports for synchronous compilation', () => {
    const bytes = getReplayCodecWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('encodeReplayTicks');
    expect(exportNames).toContain('encodeBase64Url');
  });

  it('produces bit-exact encoded strings vs TS across empty, RLE, high-entropy trim, base64url rem, and >14k grow traces', () => {
    const cases: CrashReplayTrace[] = [
      { anchor: makeAnchor(), ticks: [] },
      { anchor: makeAnchor({ initialButtons: 0 }), ticks: makeRichTicks(640, false) },
      { anchor: makeAnchor(), ticks: makeRichTicks(1800, true) },
      {
        anchor: makeAnchor(),
        ticks: [
          {
            buttons: Number.NaN,
            moveX: 250,
            moveY: -250,
            dLookX: 1e12,
            dLookY: -1e12,
            dWheel: Number.POSITIVE_INFINITY,
            dJumpPresses: -3,
            dFlyTogglePresses: 300,
            dSurveyPresses: 1000,
            dtS: 1e308,
            flySpeed: 1e308,
          },
          {
            buttons: 0b10,
            moveX: 127,
            moveY: -128,
            dLookX: -512,
            dLookY: 256,
            dWheel: -32,
            dJumpPresses: 1,
            dFlyTogglePresses: 1,
            dSurveyPresses: 2,
            dtS: 0.025,
            mode: 'fly',
            flySpeed: 2.25,
          },
        ],
      },
      // Stress WASM memory.grow cleanly above initial 8-page (14,336-tick) buffer
      {
        anchor: makeAnchor({ initialButtons: 0 }),
        ticks: new Array<CrashReplayTick>(16_000).fill({
          buttons: 0,
          moveX: 0,
          moveY: 0,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        }),
      },
    ];

    for (const trace of cases) {
      const wasmStr = encodeCrashReplay(trace);
      const tsStr = encodeCrashReplayTs(trace);
      expect(wasmStr).toBe(tsStr);
      expect(wasmStr.length).toBeLessThanOrEqual(CRASH_REPLAY_MAX_ENCODED_BYTES);

      const dec = decodeCrashReplay(wasmStr);
      expect(decodeCrashReplay(tsStr)).toEqual(dec);
    }
  });

  it('matches TS fallback when anchor overflows or raw budget exceeds bounds', () => {
    const trace: CrashReplayTrace = {
      anchor: makeAnchor(),
      ticks: makeRichTicks(10, false),
    };
    expect(tryEncodeCrashReplayWasm(new Uint8Array(200), 0, 0, 0, trace.ticks, 17_000)).toBeNull();
    expect(tryEncodeCrashReplayWasm(new Uint8Array(16_384), 0, 0, 0, trace.ticks, 100)).toBeNull();

    expect(() =>
      encodeCrashReplay({
        anchor: makeAnchor({
          spec: { ...makeAnchor().spec, name: 'x'.repeat(2700) },
        }),
        ticks: [],
      }),
    ).toThrow(RangeError);
  });

  it('falls back cleanly to pure TS when synchronous WebAssembly.Module fails (workerd)', () => {
    const trace: CrashReplayTrace = {
      anchor: makeAnchor(),
      ticks: makeRichTicks(800, true),
    };
    const expected = encodeCrashReplayTs(trace);

    const spy = vi.spyOn(WebAssembly, 'Module').mockImplementation((() => {
      throw new Error('CompileError: WebAssembly.Module() disallowed on workerd');
    }) as unknown as typeof WebAssembly.Module);
    try {
      resetReplayCodecWasmCacheForTests();
      expect(tryEncodeCrashReplayWasm(new Uint8Array(200), 0, 0, 0, trace.ticks, 2000)).toBeNull();

      const fallbackStr = encodeCrashReplay(trace);
      expect(fallbackStr).toBe(expected);
      expect(decodeCrashReplay(fallbackStr)).toEqual(decodeCrashReplay(expected));
    } finally {
      spy.mockRestore();
      resetReplayCodecWasmCacheForTests();
    }
  });

  it('encodes high-entropy 1,800-tick binary-search crash replays within Rule-9 CPU budget', async () => {
    const trace: CrashReplayTrace = {
      anchor: makeAnchor(),
      ticks: makeRichTicks(1800, true),
    };
    // Real budget <= 1.0 ms; 10x shared-CI cap = 10 ms (AGENTS.md rule 9).
    const m = await measureBudget(() => encodeCrashReplay(trace));
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('matches pure TS byte-for-byte on null/sparse ticks and non-finite dtS/flySpeed streaks', () => {
    const base = makeAnchor();
    const spec = {
      ...base.spec,
      star: { ...base.spec.star, luminositySun: Number.NaN },
      atmosphere: { ...base.spec.atmosphere, density: Number.NaN },
    };
    const neutral: CrashReplayTick = {
      buttons: 0,
      moveX: 0,
      moveY: 0,
      dLookX: 0,
      dLookY: 0,
      dWheel: 0,
      dJumpPresses: 0,
      dFlyTogglePresses: 0,
      dSurveyPresses: 0,
    };
    const trace: CrashReplayTrace = {
      anchor: { ...base, spec },
      ticks: [
        null as unknown as CrashReplayTick,
        null as unknown as CrashReplayTick,
        { ...neutral, dtS: Number.NaN, flySpeed: Number.POSITIVE_INFINITY },
        { ...neutral, dtS: 0, flySpeed: Number.NaN },
        { ...neutral, buttons: 3, dtS: 0.02, flySpeed: 12 },
      ],
    };
    const encoded = encodeCrashReplay(trace);
    const tsEncoded = encodeCrashReplayTs(trace);
    expect(encoded).toBe(tsEncoded);
    const decoded = decodeCrashReplay(encoded);
    expect(decoded.ticks).toHaveLength(5);
    expect(Number.isFinite(decoded.anchor.spec.star.luminositySun)).toBe(true);
    expect(Number.isFinite(decoded.anchor.spec.atmosphere.density)).toBe(true);
  });

  it('bounds WASM linear memory to 64 pages (4 MiB) and fails closed above cap (#5831)', () => {
    const mod = new WebAssembly.Module(getReplayCodecWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(8 * 65_536);
    expect(() => mem.grow(64)).toThrow(RangeError);
    expect(tryEncodeCrashReplayWasm(new Uint8Array(200), 0, 0, 0, [], 200_000)).toBeNull();
  });
});
