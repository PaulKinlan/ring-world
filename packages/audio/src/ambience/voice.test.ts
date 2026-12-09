import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { type AmbienceParams, emptyAmbienceParams, ringSeedToAudioSeed } from './params.ts';
import { startAmbienceAudio } from './start.ts';
import { AmbienceVoice } from './voice.ts';
import { AMBIENCE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  isAmbienceWasmActive,
  resetAmbienceWasmCacheForTest,
  setForceAmbienceTsFallback,
} from './wasm/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const RATE = 48_000;
const BLOCK = 128;

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Binary unavailable in this environment.
    }
  }
  return null;
}

function renderBlocks(
  voice: AmbienceVoice,
  blocks: number,
  heightM: number,
  speedMps: number,
  params: Readonly<AmbienceParams>,
): { left: Float32Array; right: Float32Array } {
  const total = blocks * BLOCK;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  for (let b = 0; b < blocks; b++) {
    voice.render(bl, br, BLOCK, heightM, speedMps, params);
    left.set(bl, b * BLOCK);
    right.set(br, b * BLOCK);
  }
  return { left, right };
}

function rms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const count = buf.length - start;
  for (let i = start; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, count));
}

/** High-frequency energy ratio estimated via first-difference RMS divided by signal RMS. */
function brightness(buf: Float32Array, start = 0): number {
  let diffSum = 0;
  const count = buf.length - start - 1;
  for (let i = start + 1; i < buf.length; i++) {
    const d = (buf[i] ?? 0) - (buf[i - 1] ?? 0);
    diffSum += d * d;
  }
  return Math.sqrt(diffSum / Math.max(1, count)) / Math.max(rms(buf, start), 1e-9);
}

/** Coefficient of variation of 100 ms window RMS values (measures wave-lap pulsing). */
function envelopeCv(buf: Float32Array, start = 0): number {
  const win = Math.floor(RATE * 0.1);
  const vals: number[] = [];
  for (let i = start; i + win <= buf.length; i += win) {
    vals.push(rms(buf.subarray(i, i + win)));
  }
  const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, vals.length);
  return Math.sqrt(variance) / Math.max(mean, 1e-9);
}

describe('AmbienceVoice', () => {
  it('monotonically reduces wind level and brightness as shelter increases from 0 to 1', () => {
    const levels: number[] = [];
    const bright: number[] = [];
    for (const shelter of [0, 0.5, 1]) {
      const p = emptyAmbienceParams();
      p.shelter = shelter;
      const v = new AmbienceVoice(RATE, 0x12345678, p);
      const { left } = renderBlocks(v, 360, 400, 20, p);
      const tail = Math.floor(left.length * 0.35);
      levels.push(rms(left, tail));
      bright.push(brightness(left, tail));
    }
    expect(levels[0]).toBeGreaterThan(levels[1] ?? 0);
    expect(levels[1]).toBeGreaterThan(levels[2] ?? 0);
    expect(bright[0]).toBeGreaterThan(bright[1] ?? 0);
    expect(bright[1]).toBeGreaterThan(bright[2] ?? 0);
  });

  it('strongly muffles brightness when submerged', () => {
    const dryP = emptyAmbienceParams();
    dryP.waterProximity = 0.6;
    dryP.waterFlow = 0.8;
    const wetP = { ...dryP, submerged: 1 };
    const dry = renderBlocks(new AmbienceVoice(RATE, 42, dryP), 320, 10, 12, dryP).left;
    const wet = renderBlocks(new AmbienceVoice(RATE, 42, wetP), 320, 10, 12, wetP).left;
    const tail = Math.floor(dry.length * 0.4);
    expect(brightness(wet, tail)).toBeLessThan(brightness(dry, tail) * 0.35);
  });

  it('scales water from exact silence at proximity 0, shifts lap variance with flow, and honors pan and mono', () => {
    const silentP = emptyAmbienceParams();
    silentP.windGain = 0;
    silentP.waterProximity = 0;
    const silent = renderBlocks(new AmbienceVoice(RATE, 7, silentP), 80, 0, 0, silentP);
    expect(rms(silent.left)).toBe(0);
    expect(rms(silent.right)).toBe(0);

    const lapP = { ...silentP, waterProximity: 1, waterFlow: 0 };
    const rushP = { ...silentP, waterProximity: 1, waterFlow: 1 };
    const lap = renderBlocks(new AmbienceVoice(RATE, 7, lapP), 3_000, 0, 0, lapP).left;
    const rush = renderBlocks(new AmbienceVoice(RATE, 7, rushP), 3_000, 0, 0, rushP).left;
    const tail = RATE;
    expect(rms(lap, tail)).toBeGreaterThan(0.01);
    expect(brightness(rush, tail)).toBeGreaterThan(brightness(lap, tail) * 1.3);
    expect(envelopeCv(lap, tail)).toBeGreaterThan(envelopeCv(rush, tail) * 1.8);

    const panP = { ...rushP, waterPan: -1 };
    const panned = renderBlocks(new AmbienceVoice(RATE, 9, panP), 240, 0, 0, panP);
    expect(rms(panned.left, 4096)).toBeGreaterThan(rms(panned.right, 4096) * 20);

    const monoP = { ...panP, mono: true };
    const mono = renderBlocks(new AmbienceVoice(RATE, 9, monoP), 240, 0, 0, monoP);
    let maxLrDiff = 0;
    for (let i = 0; i < mono.left.length; i++) {
      maxLrDiff = Math.max(maxLrDiff, Math.abs((mono.left[i] ?? 0) - (mono.right[i] ?? 0)));
    }
    expect(maxLrDiff).toBe(0);
  });

  it('is silent in vacuum, deterministic per ring seed, distinct across seeds, and stays finite under abrupt jumps', () => {
    const vacP = emptyAmbienceParams();
    vacP.airDensity = 0;
    vacP.waterProximity = 1;
    const vac = renderBlocks(new AmbienceVoice(RATE, 1, vacP), 80, 500, 40, vacP);
    expect(rms(vac.left)).toBe(0);

    const p = emptyAmbienceParams();
    const sA = ringSeedToAudioSeed(0x4152435741524401n);
    const sB = ringSeedToAudioSeed(0x4152435741524402n);
    const a1 = renderBlocks(new AmbienceVoice(RATE, sA, p), 60, 200, 10, p).left;
    const a2 = renderBlocks(new AmbienceVoice(RATE, sA, p), 60, 200, 10, p).left;
    const b1 = renderBlocks(new AmbienceVoice(RATE, sB, p), 60, 200, 10, p).left;
    expect(a1).toEqual(a2);
    expect(a1).not.toEqual(b1);

    const voice = new AmbienceVoice(RATE, sA, p);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const extremes: AmbienceParams[] = [
      p,
      {
        ...p,
        shelter: 1,
        submerged: 1,
        waterProximity: 1,
        waterFlow: 1,
        waterPan: 1,
        windGain: 2,
        waterGain: 2,
      },
      { ...p, airDensity: Number.NaN, waterPan: Number.POSITIVE_INFINITY, mono: true },
      { ...p, airDensity: 0, waterProximity: 0 },
    ];
    for (let step = 0; step < 80; step++) {
      const cur = extremes[step % extremes.length] ?? p;
      voice.render(l, r, BLOCK, step % 2 === 0 ? 0 : 40_000, step % 3 === 0 ? 0 : 120, cur);
      for (let i = 0; i < BLOCK; i++) {
        const lv = l[i] ?? Number.NaN;
        const rv = r[i] ?? Number.NaN;
        expect(Number.isFinite(lv) && lv >= -1 && lv <= 1).toBe(true);
        expect(Number.isFinite(rv) && rv >= -1 && rv <= 1).toBe(true);
      }
    }
  });

  it('renders a 128-frame stereo quantum well within 10x the 0.15 ms real-time budget', async () => {
    const p = emptyAmbienceParams();
    p.waterProximity = 0.7;
    p.waterFlow = 0.4;
    const voice = new AmbienceVoice(RATE, 0x9e3779b9, p);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const blocksPerBatch = 1000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < blocksPerBatch; i++) voice.render(l, r, BLOCK, 600, 18, p);
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawPerBlockMs = m.ms / blocksPerBatch;
    const normPerBlockMs = m.normalisedMs / blocksPerBatch;
    // Real budget: 0.15 ms per 128-frame stereo quantum at 48 kHz (2.67 ms deadline);
    // test fails only at 10x (AGENTS.md rule 9) to avoid shared-CI wall-clock flakes.
    console.log(
      `AmbienceVoice.render 128-frame stereo: raw=${rawPerBlockMs.toFixed(5)} ms, norm=${normPerBlockMs.toFixed(5)} ms (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    expect(normPerBlockMs).toBeLessThan(0.15 * 10);
  });

  it('guards non-finite sampleRate and invalid or oversized frame counts (#820)', () => {
    const p = emptyAmbienceParams();
    for (const badRate of [Number.POSITIVE_INFINITY, Number.NaN, 0, -48_000]) {
      const v = new AmbienceVoice(badRate, 0x1234, p);
      expect(v.sampleRate).toBe(48_000);
      const { left } = renderBlocks(v, 40, 200, 15, p);
      expect(rms(left)).toBeGreaterThan(0.001);
      expect(Number.isFinite(rms(left))).toBe(true);
    }

    const v = new AmbienceVoice(RATE, 0x1234, p);
    const l = new Float32Array(16);
    const r = new Float32Array(8);
    for (const badN of [0, -16, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      v.render(l, r, badN, 200, 15, p);
      expect(v.frames).toBe(0);
    }
    // Clamps to shortest channel length (8) instead of advancing frames by 128.
    v.render(l, r, 128, 200, 15, p);
    expect(v.frames).toBe(8);
    for (let i = 0; i < 8; i++) {
      expect(Number.isFinite(l[i])).toBe(true);
      expect(Number.isFinite(r[i])).toBe(true);
    }
    expect(l[8]).toBe(0);
  });

  it('keeps filter cutoffs inside Nyquist and outputs finite samples at very low sample rates (#930)', () => {
    const p = emptyAmbienceParams();
    p.shelter = 1;
    p.waterProximity = 0.8;
    const lowRateVoice = new AmbienceVoice(30, 0x1234, p);
    const { left, right } = renderBlocks(lowRateVoice, 12, 200, 15, p);
    for (let i = 0; i < left.length; i++) {
      const lv = left[i] ?? Number.NaN;
      const rv = right[i] ?? Number.NaN;
      expect(Number.isFinite(lv) && lv >= -1 && lv <= 1).toBe(true);
      expect(Number.isFinite(rv) && rv >= -1 && rv <= 1).toBe(true);
    }
  });

  it('preserves hard-right water loudness on right=null mono outputs and coalesces pending messages / guards detached stats() (#1695)', async () => {
    const rightWater: AmbienceParams = {
      ...emptyAmbienceParams(),
      windGain: 0,
      waterProximity: 1,
      waterFlow: 1,
      waterPan: 1,
      mono: false,
    };
    const voice = new AmbienceVoice(RATE, 77, rightWater);
    const monoBuf = new Float32Array(BLOCK);
    let sumSq = 0;
    let totalSamples = 0;
    for (let b = 0; b < 120; b++) {
      voice.render(monoBuf, null, BLOCK, 0, 0, rightWater);
      for (let i = 0; i < BLOCK; i++) {
        const s = monoBuf[i] ?? 0;
        expect(Number.isFinite(s)).toBe(true);
        sumSq += s * s;
      }
      totalSamples += BLOCK;
    }
    expect(Math.sqrt(sumSq / totalSamples)).toBeGreaterThan(0.02);

    // startAmbienceAudio coalesces pending params/windOverride while preserving stats and guards detached ports.
    let resolveAddModule!: () => void;
    const addModule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAddModule = resolve;
        }),
    );
    let throwOnNextPost = false;
    const posted: unknown[] = [];

    class MockAmbienceNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn((m: unknown) => {
          if (throwOnNextPost) throw new Error('port detached');
          posted.push(m);
        }),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }

    vi.stubGlobal('AudioWorkletNode', MockAmbienceNode);
    try {
      const output = {
        gain: {
          value: 0.6,
          setTargetAtTime: vi.fn(() => {
            throw new Error('closed context');
          }),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => output,
        audioWorklet: { addModule },
      } as unknown as BaseAudioContext;

      const handle = startAmbienceAudio(ctx, null, { forceCopyParams: true });
      handle.setVolume(1.1);
      expect(output.gain.value).toBe(1.1);

      for (let i = 0; i < 25; i++) {
        handle.setParams({ shelter: i / 25 });
        handle.setWindOverride(i / 25);
      }
      const pendingStats = handle.stats();

      resolveAddModule();
      await handle.ready;

      const paramMsgs = posted.filter((m) => (m as { type?: string }).type === 'params');
      const overrideMsgs = posted.filter((m) => (m as { type?: string }).type === 'windOverride');
      const statsMsgs = posted.filter((m) => (m as { type?: string }).type === 'stats');
      expect(paramMsgs).toHaveLength(1);
      expect(overrideMsgs).toHaveLength(1);
      expect(statsMsgs).toHaveLength(1);

      throwOnNextPost = true;
      expect(() => handle.setParams({ shelter: 0.5 })).not.toThrow();
      expect(() => handle.setWindOverride(0.4)).not.toThrow();
      await expect(handle.stats()).rejects.toThrow('stats postMessage failed');

      handle.stop();
      await expect(pendingStats).rejects.toThrow('audio stopped');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses <= 4,096 B zero-import synchronous WAT/WASM with <= 1e-6 parity against TS fallback across sweeps and realms', () => {
    const rawBytes = Uint8Array.from(atob(AMBIENCE_KERNEL_WASM_B64), (c) => c.charCodeAt(0));
    expect(rawBytes.byteLength).toBeLessThanOrEqual(4096);
    const committedWasm = new Uint8Array(readFileSync(join(HERE, 'wasm', 'ambience-kernel.wasm')));
    expect(Buffer.compare(rawBytes, committedWasm)).toBe(0);
    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(HERE, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
    const mod = new WebAssembly.Module(rawBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(isAmbienceWasmActive()).toBe(true);

    const configs: Array<{
      name: string;
      sampleRate: number;
      seed: bigint | number;
      blocks: number;
      blockSize: number;
      hasRight: boolean;
      params: AmbienceParams[];
    }> = [
      {
        name: 'wind-water-surf-sweep',
        sampleRate: RATE,
        seed: 0x4152435741524401n,
        blocks: 60,
        blockSize: BLOCK,
        hasRight: true,
        params: [
          { ...emptyAmbienceParams(), shelter: 0, waterProximity: 0.4, waterFlow: 0.1 },
          {
            ...emptyAmbienceParams(),
            shelter: 0.35,
            waterProximity: 0.85,
            waterFlow: 0.9,
            waterPan: -0.7,
          },
          {
            ...emptyAmbienceParams(),
            shelter: 0.9,
            submerged: 0.8,
            waterProximity: 1,
            waterGain: 1.8,
            windGain: 1.6,
          },
          {
            ...emptyAmbienceParams(),
            shelter: 0,
            waterProximity: 1,
            waterFlow: 1,
            windGain: 2,
            waterGain: 2,
          },
        ],
      },
      {
        name: 'mono-collapse',
        sampleRate: RATE,
        seed: 0x9e3779b9,
        blocks: 30,
        blockSize: BLOCK,
        hasRight: true,
        params: [
          { ...emptyAmbienceParams(), waterProximity: 1, waterFlow: 1, waterPan: 1, mono: true },
        ],
      },
      {
        name: 'right-null-mono',
        sampleRate: RATE,
        seed: 77,
        blocks: 30,
        blockSize: BLOCK,
        hasRight: false,
        params: [{ ...emptyAmbienceParams(), waterProximity: 1, waterFlow: 0.8, waterPan: 1 }],
      },
      {
        name: 'odd-chunk-4097',
        sampleRate: RATE,
        seed: 0xfeed_beefn,
        blocks: 3,
        blockSize: 4097,
        hasRight: true,
        params: [
          { ...emptyAmbienceParams(), shelter: 0.25, waterProximity: 0.9, waterFlow: 0.7 },
          { ...emptyAmbienceParams(), shelter: 0.65, waterProximity: 0.4, waterPan: -0.6 },
        ],
      },
      {
        name: 'low-rate-and-denormal-decay',
        sampleRate: 480,
        seed: 42,
        blocks: 40,
        blockSize: BLOCK,
        hasRight: true,
        params: [
          { ...emptyAmbienceParams(), shelter: 0.2, waterProximity: 0.9, windGain: 1 },
          { ...emptyAmbienceParams(), airDensity: 0, waterProximity: 0, windGain: 0, waterGain: 0 },
        ],
      },
      {
        name: 'multi-chunk-above-4096',
        sampleRate: RATE,
        seed: 0x1234,
        blocks: 2,
        blockSize: 5120,
        hasRight: true,
        params: [{ ...emptyAmbienceParams(), waterProximity: 0.7, waterFlow: 0.6 }],
      },
    ];

    try {
      let globalWorst = 0;
      for (const cfg of configs) {
        setForceAmbienceTsFallback(false);
        const wasmVoice = new AmbienceVoice(
          cfg.sampleRate,
          cfg.seed,
          cfg.params[0] ?? emptyAmbienceParams(),
        );
        setForceAmbienceTsFallback(true);
        const tsVoice = new AmbienceVoice(
          cfg.sampleRate,
          cfg.seed,
          cfg.params[0] ?? emptyAmbienceParams(),
        );

        const wl = new Float32Array(cfg.blockSize);
        const wr = cfg.hasRight ? new Float32Array(cfg.blockSize) : null;
        const tl = new Float32Array(cfg.blockSize);
        const tr = cfg.hasRight ? new Float32Array(cfg.blockSize) : null;

        for (let b = 0; b < cfg.blocks; b++) {
          const cur = cfg.params[b % cfg.params.length] ?? emptyAmbienceParams();
          const h = (b % 5) * 400;
          const spd = 12 + (b % 7) * 18;
          setForceAmbienceTsFallback(false);
          wasmVoice.render(wl, wr, cfg.blockSize, h, spd, cur);
          setForceAmbienceTsFallback(true);
          tsVoice.render(tl, tr, cfg.blockSize, h, spd, cur);

          for (let i = 0; i < cfg.blockSize; i++) {
            const dl = Math.abs((wl[i] ?? 0) - (tl[i] ?? 0));
            if (dl > globalWorst) globalWorst = dl;
            expect(dl, `${cfg.name} L[${b}:${i}]`).toBeLessThanOrEqual(1e-6);
            if (wr && tr) {
              const dr = Math.abs((wr[i] ?? 0) - (tr[i] ?? 0));
              if (dr > globalWorst) globalWorst = dr;
              expect(dr, `${cfg.name} R[${b}:${i}]`).toBeLessThanOrEqual(1e-6);
            }
          }
        }
        expect(Math.abs(wasmVoice.windLevel - tsVoice.windLevel)).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(wasmVoice.waterLevel - tsVoice.waterLevel)).toBeLessThanOrEqual(1e-6);
      }
      expect(globalWorst).toBeLessThanOrEqual(1e-6);

      // Verify interleaved dual-voice isolation against independent TS fallback voices.
      setForceAmbienceTsFallback(false);
      const wasmA = new AmbienceVoice(RATE, 0x1111_2222, emptyAmbienceParams());
      const wasmB = new AmbienceVoice(RATE, 0x3333_4444, emptyAmbienceParams());
      setForceAmbienceTsFallback(true);
      const tsA = new AmbienceVoice(RATE, 0x1111_2222, emptyAmbienceParams());
      const tsB = new AmbienceVoice(RATE, 0x3333_4444, emptyAmbienceParams());
      const dualWl = new Float32Array(BLOCK);
      const dualWr = new Float32Array(BLOCK);
      const dualTl = new Float32Array(BLOCK);
      const dualTr = new Float32Array(BLOCK);
      for (let b = 0; b < 8; b++) {
        const pA = { ...emptyAmbienceParams(), shelter: 0.1 * b, waterProximity: 0.8 };
        const pB = { ...emptyAmbienceParams(), shelter: 0.9 - 0.1 * b, waterProximity: 0.3 };
        setForceAmbienceTsFallback(false);
        wasmA.render(dualWl, dualWr, BLOCK, 50 * b, 15, pA);
        setForceAmbienceTsFallback(true);
        tsA.render(dualTl, dualTr, BLOCK, 50 * b, 15, pA);
        for (let i = 0; i < BLOCK; i++) {
          expect(Math.abs((dualWl[i] ?? 0) - (dualTl[i] ?? 0))).toBeLessThanOrEqual(1e-6);
          expect(Math.abs((dualWr[i] ?? 0) - (dualTr[i] ?? 0))).toBeLessThanOrEqual(1e-6);
        }
        setForceAmbienceTsFallback(false);
        wasmB.render(dualWl, dualWr, BLOCK, 300 + 20 * b, 25, pB);
        setForceAmbienceTsFallback(true);
        tsB.render(dualTl, dualTr, BLOCK, 300 + 20 * b, 25, pB);
        for (let i = 0; i < BLOCK; i++) {
          expect(Math.abs((dualWl[i] ?? 0) - (dualTl[i] ?? 0))).toBeLessThanOrEqual(1e-6);
          expect(Math.abs((dualWr[i] ?? 0) - (dualTr[i] ?? 0))).toBeLessThanOrEqual(1e-6);
        }
      }

      // Verify pure-JS base64 decoding path when `atob` is absent (AudioWorkletGlobalScope).
      setForceAmbienceTsFallback(false);
      vi.stubGlobal('atob', undefined);
      resetAmbienceWasmCacheForTest();
      expect(isAmbienceWasmActive()).toBe(true);

      // Verify graceful TS fallback when WebAssembly is absent or restricted.
      vi.stubGlobal('WebAssembly', undefined);
      resetAmbienceWasmCacheForTest();
      expect(isAmbienceWasmActive()).toBe(false);
      const fallbackVoice = new AmbienceVoice(RATE, 0x9e3779b9, emptyAmbienceParams());
      const out = renderBlocks(fallbackVoice, 8, 200, 20, emptyAmbienceParams());
      expect(rms(out.left)).toBeGreaterThan(0.001);
    } finally {
      vi.unstubAllGlobals();
      setForceAmbienceTsFallback(false);
      resetAmbienceWasmCacheForTest();
    }
  });

  it('guards closed-port pre-boot pending flush, nullish opts/onmessage, and nullish render left buffer', async () => {
    const voice = new AmbienceVoice(RATE, 77);
    expect(() =>
      voice.render(null as unknown as Float32Array, null, BLOCK, 0, 0, emptyAmbienceParams()),
    ).not.toThrow();

    let resolveAddModule!: () => void;
    const addModule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAddModule = resolve;
        }),
    );
    const created: Array<{
      port: {
        onmessage: ((ev: MessageEvent) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
    }> = [];

    class ThrowingPortNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(() => {
          throw new Error('port closed at boot');
        }),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }

    vi.stubGlobal('AudioWorkletNode', ThrowingPortNode);
    try {
      const output = {
        gain: { value: 0.6, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      const ctx = {
        sampleRate: RATE,
        currentTime: 0,
        destination: {},
        createGain: () => output,
        audioWorklet: { addModule },
      } as unknown as BaseAudioContext;

      const handle = startAmbienceAudio(
        ctx,
        null,
        null as unknown as Parameters<typeof startAmbienceAudio>[2],
      );
      handle.setParams(null as unknown as Partial<AmbienceParams>);
      const queuedStats = handle.stats();

      resolveAddModule();
      await expect(handle.ready).resolves.toBeUndefined();
      await expect(queuedStats).rejects.toThrow('stats postMessage failed');
      expect(created[0]?.connect).toHaveBeenCalledTimes(1);
      expect(() =>
        created[0]?.port.onmessage?.({ data: null } as unknown as MessageEvent),
      ).not.toThrow();
      handle.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
