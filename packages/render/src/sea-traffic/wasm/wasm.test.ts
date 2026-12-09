import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syntheticHeightRaw } from '../../terrain/synthetic.ts';
import {
  createSeaTrafficPackScratch,
  packSeaTrafficInto,
  SEA_VESSEL_INSTANCE_FLOATS,
  type SeaTrafficGroundSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeSeaTrafficWasmBase64,
  getSeaTrafficWasmBytes,
  getSeaTrafficWasmModule,
  resetSeaTrafficWasmForTest,
  setSeaTrafficWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

function u32Bits(buf: Float32Array, count: number): number[] {
  const view = new Uint32Array(buf.buffer, buf.byteOffset, count * SEA_VESSEL_INSTANCE_FLOATS);
  return Array.from(view);
}

function captureSamplerParity(
  ring: RingSpec,
  cam: { ts0: number; s: number; u: number; h: number },
  yaw: number,
  fov: number,
  drawDistM: number,
  cruiseTimeS: number,
  maxVessels = 128,
  baseSampler: SeaTrafficGroundSampler = syntheticHeightRaw,
): {
  readonly count: number;
  readonly bits: number[];
  readonly calls: Array<readonly [number, number, number]>;
} {
  const calls: Array<readonly [number, number, number]> = [];
  const wrapped: SeaTrafficGroundSampler = (r, ts0, sOff, u) => {
    calls.push([ts0, sOff, u]);
    return baseSampler(r, ts0, sOff, u);
  };
  const scratch = createSeaTrafficPackScratch(maxVessels);
  const count = packSeaTrafficInto(ring, cam, yaw, fov, drawDistM, cruiseTimeS, scratch, wrapped);
  return { count, bits: u32Bits(scratch.instances, count), calls };
}

describe('sea-traffic wasm kernel', () => {
  afterEach(() => {
    resetSeaTrafficWasmForTest();
    vi.restoreAllMocks();
  });

  it('embeds a <= 4,096 B zero-import static 1-page module matching build.ts --check', () => {
    const wasmBytes = getSeaTrafficWasmBytes();
    const committed = new Uint8Array(readFileSync(join(wasmDir, 'sea-traffic-kernel.wasm')));
    expect(wasmBytes.byteLength).toBe(committed.byteLength);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(Array.from(wasmBytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(
      Array.from(decodeSeaTrafficWasmBase64(Buffer.from(committed).toString('base64'))),
    ).toEqual(Array.from(committed));

    const mod = getSeaTrafficWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const inst = new WebAssembly.Instance(mod, {});
      const mem = inst.exports.mem;
      expect(mem).toBeInstanceOf(WebAssembly.Memory);
      expect((mem as WebAssembly.Memory).buffer.byteLength).toBe(65_536);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('maintains 0-ULP bitwise output and exact groundSampler call sequence parity against pure TS', () => {
    const great = ringSpecFromName('wasm-sea-great', presets.great).spec;
    const islandA = ringSpecFromName('wasm-sea-island-a', cylinderPresets.islandThree).spec;
    const islandB = ringSpecFromName('wasm-sea-island-b', cylinderPresets.islandThreeBanded).spec;
    const oddBanded: RingSpec = { ...islandB, bands: 3, seed: 919191n };
    const shoreSampler: SeaTrafficGroundSampler = (_r, ts0, sOff, u) => {
      const wave = Math.sin(ts0 * 0.041 + sOff * 0.017 + u * 0.0029);
      return wave > 0.25 ? 6 : -4.5;
    };

    const cases = [
      {
        name: 'great-water',
        ring: great,
        cam: { ts0: 150, s: 14, u: -200, h: 45 },
        yaw: 0.4,
        fov: 1.2,
        drawDistM: 4_000,
        timeS: 12.5,
        sampler: () => -6,
      },
      {
        name: 'great-wrap-before-seam',
        ring: great,
        cam: { ts0: Math.floor(great.circumferenceM / 64) - 1, s: 58, u: 120, h: 80 },
        yaw: 0.0,
        fov: 1.25,
        drawDistM: 4_000,
        timeS: 24,
        sampler: shoreSampler,
      },
      {
        name: 'great-wrap-after-seam',
        ring: great,
        cam: { ts0: 0, s: 2, u: 120, h: 80 },
        yaw: 0.0,
        fov: 1.25,
        drawDistM: 4_000,
        timeS: 24,
        sampler: shoreSampler,
      },
      {
        name: 'oneill-option-a',
        ring: islandA,
        cam: { ts0: 12, s: 8, u: 100, h: 40 },
        yaw: -0.6,
        fov: 1.15,
        drawDistM: 4_000,
        timeS: 0,
        sampler: () => -5,
      },
      {
        name: 'oneill-option-b-6bands',
        ring: islandB,
        cam: { ts0: 18, s: 24, u: -150, h: 60 },
        yaw: 0.9,
        fov: 1.2,
        drawDistM: 4_500,
        timeS: 8.2,
        sampler: () => -8,
      },
      {
        name: 'oneill-option-b-3bands-capped',
        ring: oddBanded,
        cam: { ts0: 4, s: 12, u: 0, h: 55 },
        yaw: 1.4,
        fov: 1.2,
        drawDistM: 4_000,
        timeS: 5,
        cap: 8,
        sampler: () => -4,
      },
      {
        name: 'synthetic-great-default',
        ring: great,
        cam: { ts0: 0, s: 0, u: 0, h: 50 },
        yaw: Number.NaN,
        fov: 1.2,
        drawDistM: 4_000,
        timeS: 3,
      },
    ];

    for (const c of cases) {
      setSeaTrafficWasmDisabledForTest(false);
      const wasmRes = captureSamplerParity(
        c.ring,
        c.cam,
        c.yaw,
        c.fov,
        c.drawDistM,
        c.timeS,
        c.cap ?? 128,
        c.sampler,
      );
      setSeaTrafficWasmDisabledForTest(true);
      const tsRes = captureSamplerParity(
        c.ring,
        c.cam,
        c.yaw,
        c.fov,
        c.drawDistM,
        c.timeS,
        c.cap ?? 128,
        c.sampler,
      );

      expect(wasmRes.count, `${c.name} count`).toBe(tsRes.count);
      expect(wasmRes.bits, `${c.name} 0-ULP bits`).toEqual(tsRes.bits);
      expect(wasmRes.calls, `${c.name} sampler call sequence`).toEqual(tsRes.calls);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing, compilation throws, or inputs are non-finite', () => {
    const great = ringSpecFromName('wasm-sea-fb', presets.great).spec;
    const cam = { ts0: 90, s: 12, u: 0, h: 40 };

    setSeaTrafficWasmDisabledForTest(true);
    const ref = createSeaTrafficPackScratch();
    const refCount = packSeaTrafficInto(great, cam, 0.3, 1.2, 4_000, 10, ref, () => -6);
    const refBits = u32Bits(ref.instances, refCount);
    resetSeaTrafficWasmForTest();

    const origWa = globalThis.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const sMissing = createSeaTrafficPackScratch();
      const cMissing = packSeaTrafficInto(great, cam, 0.3, 1.2, 4_000, 10, sMissing, () => -6);
      expect(cMissing).toBe(refCount);
      expect(u32Bits(sMissing.instances, cMissing)).toEqual(refBits);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWa,
        configurable: true,
        writable: true,
      });
    }

    resetSeaTrafficWasmForTest();
    vi.spyOn(WebAssembly, 'Module').mockImplementation(() => {
      throw new WebAssembly.CompileError('blocked by CSP');
    });
    const sCsp = createSeaTrafficPackScratch();
    const cCsp = packSeaTrafficInto(great, cam, 0.3, 1.2, 4_000, 10, sCsp, () => -6);
    expect(cCsp).toBe(refCount);
    expect(u32Bits(sCsp.instances, cCsp)).toEqual(refBits);

    resetSeaTrafficWasmForTest();
    const sEdge = createSeaTrafficPackScratch();
    expect(
      packSeaTrafficInto(great, { ts0: Number.NaN, s: 0, u: 0, h: 40 }, 0, 1.2, 4_000, 0, sEdge),
    ).toBe(0);
    expect(
      packSeaTrafficInto(
        great,
        { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 40 },
        0,
        1.2,
        4_000,
        0,
        sEdge,
      ),
    ).toBe(0);
    const cNegZero = packSeaTrafficInto(
      great,
      { ts0: -0, s: -0, u: -0, h: 40 },
      -0,
      1.2,
      4_000,
      -0,
      sEdge,
      () => -6,
    );
    expect(cNegZero).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < cNegZero * SEA_VESSEL_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(sEdge.instances[i])).toBe(true);
    }
  });

  it('meets Rule-9 perfkit CPU budget for 50x packSeaTrafficInto batches', async () => {
    const great = ringSpecFromName('wasm-sea-perf', presets.great).spec;
    const scratch = createSeaTrafficPackScratch();
    const cam = { ts0: 150, s: 12, u: 0, h: 50 };

    const m = await measureBudget(
      () => {
        let total = 0;
        for (let i = 0; i < 50; i++) {
          total += packSeaTrafficInto(great, cam, 0.4, 1.2, 4_000, i * 0.25, scratch, () => -6);
        }
        return total;
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    console.info(
      `[sea-traffic wasm perf] 50x pack: ms=${m.ms.toFixed(4)}ms (norm=${m.normalisedMs.toFixed(4)}ms, perFrame=${(m.ms / 50).toFixed(4)}ms, factor=${m.runnerFactor.toFixed(2)})`,
    );

    // Rule-9: real budget is 5.0 ms per 50x pack batch (0.10 ms/frame); CI asserts at 10x (50.0 ms).
    expect(m.normalisedMs).toBeLessThan(50.0);
  });
});
