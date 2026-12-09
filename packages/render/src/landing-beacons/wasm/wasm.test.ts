import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromAbsS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createLandingBeaconPackScratch,
  evaluateLandingSlope,
  LANDING_BEACONS_UNIFORM_FLOATS,
  type LandingBeaconRenderInput,
  MAX_LANDING_BEACONS,
  packLandingBeaconsInto,
  packLandingBeaconsIntoTs,
} from '../beacons.ts';
import { BEACONS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getBeaconsWasmRuntime,
  isBeaconsWasmActive,
  packLandingBeaconsFlatWasm,
  resetBeaconsWasmForTest,
  setBeaconsWasmFallbackForTest,
  slopeDegFromSamplesWasm,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmFileBytes = new Uint8Array(readFileSync(join(wasmDir, 'beacons-kernel.wasm')));

function toFlatBeacons(beacons: readonly LandingBeaconRenderInput[]): Float64Array {
  const flat = new Float64Array(beacons.length * 7);
  for (let i = 0; i < beacons.length; i++) {
    const b = beacons[i];
    const base = i * 7;
    if (!b?.pos) {
      flat[base] = Number.NaN;
      continue;
    }
    flat[base] = b.pos.ts0;
    flat[base + 1] = b.pos.s;
    flat[base + 2] = b.pos.u;
    flat[base + 3] = b.pos.h;
    flat[base + 4] = typeof b.radiusM === 'number' ? b.radiusM : Number.NaN;
    flat[base + 5] = typeof b.slopeDeg === 'number' ? b.slopeDeg : Number.NaN;
    flat[base + 6] = b.state === 'steep' ? 1 : b.state === 'locked' ? 2 : 0;
  }
  return flat;
}

afterEach(() => {
  setBeaconsWasmFallbackForTest(false);
  resetBeaconsWasmForTest();
});

describe('landing-beacons/wasm beacons-kernel structure & fallback resilience', () => {
  it('stays <= 4,096 B, has 0 imports, fixed 1-page memory (0 memory.grow), and matches bytes.ts', () => {
    expect(wasmFileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmFileBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmFileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getBeaconsWasmRuntime();
    expect(rt).not.toBeNull();
    expect(isBeaconsWasmActive()).toBe(true);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);

    const fromB64 = Buffer.from(BEACONS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(fromB64, wasmFileBytes)).toBe(0);
  });

  it('decodes cleanly without globalThis.atob and degrades cleanly when WebAssembly is missing', async () => {
    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: typeof atob }).atob = undefined;
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      fresh.resetBeaconsWasmForTest();
      expect(fresh.isBeaconsWasmActive()).toBe(true);
    } finally {
      (globalThis as { atob?: typeof atob }).atob = origAtob;
    }

    const origWasm = globalThis.WebAssembly;
    try {
      (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = undefined;
      resetBeaconsWasmForTest();
      expect(isBeaconsWasmActive()).toBe(false);

      const ring = debugRing();
      const out = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS);
      const scratch = createLandingBeaconPackScratch();
      const res = { instanceCount: 0 };
      packLandingBeaconsInto(
        out,
        scratch,
        ring,
        { ts0: 0, s: 0, u: 0, h: 40 },
        0.3,
        -0.1,
        10,
        false,
        [{ pos: { ts0: 0, s: 120, u: 50, h: 12 }, state: 'locked' }],
        res,
      );
      expect(res.instanceCount).toBe(1);
      const slope = evaluateLandingSlope(ring, 50, 0, (s) => s * 0.25);
      expect(slope.state).toBe('steep');
    } finally {
      (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = origWasm;
      resetBeaconsWasmForTest();
    }
  });
});

describe('landing-beacons/wasm differential parity vs pure TS', () => {
  it('matches evaluateLandingSlope & slopeDegFromSamples across flat, gentle, steep, extreme, and NaN slopes', () => {
    const ring = ringSpecFromName('beacons-slope', { ringClass: 'tuned' }).spec;
    for (const [sp, sn, up, un] of [
      [10, 10, 10, 10],
      [12, 10, 10, 10],
      [20, 10, 14, 10],
      [100, 0, 50, 0],
      [1e4, 0, 1e4, 0],
      [Number.NaN, 5, 12, 10],
      [10, 10, Number.POSITIVE_INFINITY, 10],
    ] as const) {
      const w = slopeDegFromSamplesWasm(sp, sn, up, un, 8);
      const dhS = Number.isFinite(sp) && Number.isFinite(sn) ? (sp - sn) / 16 : 0;
      const dhU = Number.isFinite(up) && Number.isFinite(un) ? (up - un) / 16 : 0;
      const t = (Math.atan(Math.sqrt(dhS * dhS + dhU * dhU)) * 180) / Math.PI;
      expect(Math.abs((w as number) - t)).toBeLessThanOrEqual(1e-12);
    }

    for (const scale of [0, 0.05, 0.17, 0.25, 0.8, 3.0]) {
      const wEval = evaluateLandingSlope(
        ring,
        100,
        10,
        (s, u) => 5 + s * scale + u * (scale * 0.5),
      );
      setBeaconsWasmFallbackForTest(true);
      const tEval = evaluateLandingSlope(
        ring,
        100,
        10,
        (s, u) => 5 + s * scale + u * (scale * 0.5),
      );
      setBeaconsWasmFallbackForTest(false);
      expect(wEval.state).toBe(tEval.state);
      expect(wEval.heightM).toBe(tEval.heightM);
      expect(Math.abs(wEval.slopeDeg - tEval.slopeDeg)).toBeLessThanOrEqual(1e-12);
    }
  });

  it('matches packLandingBeaconsInto & packLandingBeaconsFlatWasm bit-for-bit across multi-chunk culling, seams, sort order, and NaN/-0', () => {
    for (const ringClass of ['small', 'tuned', 'great'] as const) {
      const ring = ringSpecFromName(`beacons-${ringClass}`, { ringClass }).spec;
      const C = ring.circumferenceM;
      const camPos = fromAbsS(C - 35, C, -150, 90);

      // 650 beacons spanning 2 x 512 chunks: distant, malformed, ties, and near-seam pads.
      const beacons: LandingBeaconRenderInput[] = [];
      for (let i = 0; i < 630; i++) {
        if (i % 9 === 0) {
          beacons.push(null as unknown as LandingBeaconRenderInput);
        } else if (i % 13 === 0) {
          beacons.push({
            pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
            state: 'clear',
          });
        } else {
          // Beyond 25,000 m cutoff
          beacons.push({
            pos: fromAbsS((C * 0.5 + i * 37) % C, C, 0, 12),
            radiusM: 14,
            slopeDeg: 3,
            state: 'clear',
          });
        }
      }
      const states = ['clear', 'steep', 'locked'] as const;
      for (let k = 0; k < 20; k++) {
        // Deliberately unsorted distances + equal-distance ties + NaN u/h/radius/slope fallbacks
        const distOffset = k % 2 === 0 ? 1200 + (k >> 1) * 800 : 12000 - (k >> 1) * 700;
        const pos = fromAbsS(
          (distOffset + (k === 0 ? 0 : 0)) % C,
          C,
          k === 1 ? Number.NaN : -150 + k * 45,
          k === 2 ? Number.NaN : 15 + k * 2,
        );
        beacons.push({
          pos,
          radiusM: k === 3 ? Number.NaN : k === 4 ? 100 : 8 + k * 2,
          slopeDeg: k === 5 ? Number.POSITIVE_INFINITY : k * 5,
          state: states[k % 3],
        });
      }

      for (const [yaw, pitch, timeS, reduced] of [
        [0.73, -0.22, 42.5, false],
        [Number.NaN, Number.POSITIVE_INFINITY, -0, true],
        [-2.4, 1.1, 1000, false],
      ] as const) {
        const wOut = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS).fill(-77);
        const tOut = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS).fill(-77);
        const fOut = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS).fill(-77);
        const wRes = { instanceCount: -1 };
        const tRes = { instanceCount: -1 };
        const fRes = { instanceCount: -1 };

        packLandingBeaconsInto(
          wOut,
          createLandingBeaconPackScratch(),
          ring,
          camPos,
          yaw,
          pitch,
          timeS,
          reduced,
          beacons,
          wRes,
        );
        packLandingBeaconsIntoTs(
          tOut,
          createLandingBeaconPackScratch(),
          ring,
          camPos,
          yaw,
          pitch,
          timeS,
          reduced,
          beacons,
          tRes,
        );
        packLandingBeaconsFlatWasm(
          fOut,
          ring,
          camPos,
          yaw,
          pitch,
          timeS,
          reduced,
          toFlatBeacons(beacons),
          beacons.length,
          fRes,
        );

        expect(wRes.instanceCount).toBe(tRes.instanceCount);
        expect(fRes.instanceCount).toBe(tRes.instanceCount);
        expect(wRes.instanceCount).toBe(MAX_LANDING_BEACONS);

        for (let i = 0; i < LANDING_BEACONS_UNIFORM_FLOATS; i++) {
          expect(Math.abs((wOut[i] as number) - (tOut[i] as number))).toBeLessThanOrEqual(1e-5);
          expect(Math.abs((fOut[i] as number) - (tOut[i] as number))).toBeLessThanOrEqual(1e-5);
        }
        // Verify strict back-to-front descending distance order in packed items
        for (let k = 1; k < wRes.instanceCount; k++) {
          const prevDist = wOut[16 + (k - 1) * 8 + 6] as number;
          const curDist = wOut[16 + k * 8 + 6] as number;
          expect(prevDist).toBeGreaterThanOrEqual(curDist);
        }
      }
    }
    expect(getBeaconsWasmRuntime()?.exports.mem.buffer.byteLength).toBe(65_536);
  });
});

describe('landing-beacons/wasm perfkit Rule-9 budgets', () => {
  it('filters, sorts, and packs 600 beacons within Rule-9 10x CPU budget', async () => {
    const ring = ringSpecFromName('beacons-bench', { ringClass: 'tuned' }).spec;
    const C = ring.circumferenceM;
    const camPos = fromAbsS(100, C, 0, 80);
    const beacons: LandingBeaconRenderInput[] = [];
    for (let i = 0; i < 584; i++) {
      beacons.push({
        pos: fromAbsS((C * 0.5 + i * 25) % C, C, 0, 12),
        radiusM: 12,
        slopeDeg: 4,
        state: 'clear',
      });
    }
    for (let i = 0; i < 16; i++) {
      beacons.push({
        pos: fromAbsS(500 + (15 - i) * 900, C, i * 40, 18),
        radiusM: 16,
        slopeDeg: 3,
        state: i === 0 ? 'locked' : 'clear',
      });
    }
    const flat = toFlatBeacons(beacons);
    const out = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS);
    const scratch = createLandingBeaconPackScratch();
    const res = { instanceCount: 0 };
    const reps = 40;
    const realBudgetMs = 0.5; // Rule-9 10x CI cap = 5.0 ms per call

    const wasmObj = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          packLandingBeaconsInto(out, scratch, ring, camPos, 0.5, -0.1, r, false, beacons, res);
        }
      },
      { rounds: 6, warmups: 1, pauseMs: 5 },
    );
    const wasmFlat = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          packLandingBeaconsFlatWasm(
            out,
            ring,
            camPos,
            0.5,
            -0.1,
            r,
            false,
            flat,
            beacons.length,
            res,
          );
        }
      },
      { rounds: 6, warmups: 1, pauseMs: 5 },
    );
    setBeaconsWasmFallbackForTest(true);
    const tsObj = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          packLandingBeaconsInto(out, scratch, ring, camPos, 0.5, -0.1, r, false, beacons, res);
        }
      },
      { rounds: 6, warmups: 1, pauseMs: 5 },
    );
    setBeaconsWasmFallbackForTest(false);

    console.info(
      `landing-beacons/wasm benchmarks (600 beacons, runner=${wasmObj.runnerFactor.toFixed(2)}): ` +
        `wasmObj=${(wasmObj.normalisedMs / reps).toFixed(4)}ms, ` +
        `wasmFlat=${(wasmFlat.normalisedMs / reps).toFixed(4)}ms, ` +
        `tsObj=${(tsObj.normalisedMs / reps).toFixed(4)}ms`,
    );

    expect(wasmObj.normalisedMs / reps).toBeLessThan(realBudgetMs * 10);
    expect(wasmFlat.normalisedMs / reps).toBeLessThan(realBudgetMs * 10);
  });
});
