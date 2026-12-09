import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { cylinderCamRelPos } from '../../wgsl/cylinder.ts';
import {
  type AuroraCurtainRenderInput,
  auroraPaletteToId,
  packAuroraCurtainsInto,
  packAuroraCurtainsIntoTs,
  RIM_AURORA_STORAGE_FLOATS,
  RIM_AURORA_UNIFORM_FLOATS,
} from '../aurora.ts';
import { AURORA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  cylinderCamRelPosWasm,
  deltaPosSWasm,
  getAuroraWasmRuntime,
  isAuroraWasmActive,
  packAuroraFlatWasm,
  resetAuroraWasmForTest,
  setAuroraWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmFileBytes = new Uint8Array(readFileSync(join(wasmDir, 'aurora-kernel.wasm')));

function toFlatBuffer(curtains: readonly AuroraCurtainRenderInput[]): Float64Array {
  const flat = new Float64Array(curtains.length * 10);
  for (let i = 0; i < curtains.length; i++) {
    const item = curtains[i];
    const base = i * 10;
    if (!item?.pos) {
      flat[base] = Number.NaN;
      continue;
    }
    flat[base] = item.pos.ts0;
    flat[base + 1] = item.pos.s;
    flat[base + 2] = item.pos.u;
    flat[base + 3] = item.pos.h;
    flat[base + 4] = item.spanS;
    flat[base + 5] = item.ribbonHeightM;
    flat[base + 6] = item.baseAltitudeM;
    flat[base + 7] = item.intensity;
    const hasPhase = item.phaseOffset !== undefined && item.phaseOffset !== null;
    flat[base + 8] = auroraPaletteToId(item.palette) | (hasPhase ? 0 : 4);
    flat[base + 9] = hasPhase ? (item.phaseOffset as number) : 0;
  }
  return flat;
}

afterEach(() => {
  setAuroraWasmFallbackForTest(false);
  resetAuroraWasmForTest();
});

describe('rim-aurora/wasm aurora-kernel structure & fallback resilience', () => {
  it('stays <= 4,096 B, has 0 imports, fixed 1-page memory (0 memory.grow), and matches bytes.ts', () => {
    expect(wasmFileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmFileBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmFileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getAuroraWasmRuntime();
    expect(rt).not.toBeNull();
    expect(isAuroraWasmActive()).toBe(true);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);

    const fromB64 = Buffer.from(AURORA_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(fromB64, wasmFileBytes)).toBe(0);
  });

  it('decodes cleanly without globalThis.atob and falls back automatically when WebAssembly is missing', async () => {
    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: typeof atob }).atob = undefined;
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      fresh.resetAuroraWasmForTest();
      expect(fresh.isAuroraWasmActive()).toBe(true);
    } finally {
      (globalThis as { atob?: typeof atob }).atob = origAtob;
    }

    const origWasm = globalThis.WebAssembly;
    try {
      (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = undefined;
      resetAuroraWasmForTest();
      expect(isAuroraWasmActive()).toBe(false);

      const ring = debugRing();
      const u = new Float32Array(RIM_AURORA_UNIFORM_FLOATS);
      const s = new Float32Array(RIM_AURORA_STORAGE_FLOATS);
      const res = packAuroraCurtainsInto(
        u,
        s,
        [
          {
            pos: { ts0: 0, s: 25, u: 400, h: 0 },
            spanS: 3000,
            ribbonHeightM: 1200,
            baseAltitudeM: 1800,
            intensity: 0.9,
            palette: 'emerald-teal',
          },
        ],
        ring,
        { ts0: 0, s: 0, u: 0, h: 50 },
        { skyLight: 0.2, eclipseBoost: 0, activityLevel: 0.7 },
        12,
        false,
      );
      expect(res.reason).toBe('ok');
      expect(res.instances).toBe(12);
    } finally {
      (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = origWasm;
      resetAuroraWasmForTest();
    }
  });
});

describe('rim-aurora/wasm differential parity vs pure TS', () => {
  it('matches deltaPosS and cylinderCamRelPos across small/tuned/great rings, seam wraps, and extreme angles', () => {
    const specs = (['small', 'tuned', 'great'] as const).map(
      (ringClass) => ringSpecFromName('aurora-parity', { ringClass }).spec,
    );
    for (const ring of specs) {
      const C = ring.circumferenceM;
      const tiles = C / 64;
      const cases: Array<[number, number, number, number]> = [
        [0, 0, 0, 0],
        [0, -0, 0, -0],
        [0, 10, tiles - 1, 50],
        [tiles - 1, 55, 0, 12],
        [0, 0, Math.floor(tiles / 2), 0],
        [0, 0, -Math.floor(tiles / 2), 0],
        [1000, 12.5, 1020, 48.25],
      ];
      for (const [aTs0, aS, bTs0, bS] of cases) {
        const w = deltaPosSWasm(aTs0, aS, bTs0, bS, C);
        const t = deltaPosS({ ts0: aTs0, s: aS, u: 0, h: 0 }, { ts0: bTs0, s: bS, u: 0, h: 0 }, C);
        expect(Object.is(w, t)).toBe(true);
      }

      const relW: [number, number, number] = [0, 0, 0];
      for (const ds of [-C * 0.5, -50_000, -120, -0, 0, 150, 80_000, C * 0.5]) {
        cylinderCamRelPosWasm(ds, 1400, 2200, 60, ring.radiusM, relW);
        const relT = cylinderCamRelPos(ds, 1400, 2200, 60, ring.radiusM);
        expect(Math.abs(relW[0] - relT[0])).toBeLessThanOrEqual(1e-7);
        expect(Object.is(relW[1], relT[1])).toBe(true);
        expect(Math.abs(relW[2] - relT[2])).toBeLessThanOrEqual(1e-7);
      }
    }

    // Extreme angle > 1e9 rad never traps in WASM i32 conversion.
    const hugeOut: [number, number, number] = [0, 0, 0];
    cylinderCamRelPosWasm(1e15, 0, 1000, 0, 1000, hugeOut);
    expect(Number.isFinite(hugeOut[0])).toBe(true);
    expect(Number.isFinite(hugeOut[2])).toBe(true);
  });

  it('matches packAuroraCurtainsInto & packAuroraFlatWasm bit-for-bit across multi-chunk culling, seams, NaN/-0, and skip reasons', () => {
    const ring = ringSpecFromName('aurora-tuned', { ringClass: 'tuned' }).spec;
    const C = ring.circumferenceM;
    const viewPos = { ts0: 0, s: C - 45, u: -300, h: 80 };
    const activity = { skyLight: 0.96, eclipseBoost: 0.65, activityLevel: 1.1 };

    // Build 700 curtains (spans 2 x 512-item chunks): mostly distant/invalid, plus valid curtains near seam.
    const curtains: AuroraCurtainRenderInput[] = [];
    for (let i = 0; i < 680; i++) {
      if (i % 7 === 0) {
        curtains.push(null as unknown as AuroraCurtainRenderInput);
      } else if (i % 11 === 0) {
        curtains.push({
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
          spanS: 2000,
          ribbonHeightM: 1000,
          baseAltitudeM: 1200,
          intensity: 0.9,
          palette: 'emerald-teal',
        });
      } else if (i % 13 === 0) {
        curtains.push({
          pos: { ts0: 0, s: 10, u: 0, h: 0 },
          spanS: 2000,
          ribbonHeightM: 1000,
          baseAltitudeM: 1200,
          intensity: 0.01, // Below 0.02 cutoff
          palette: 'violet-magenta',
        });
      } else {
        // Far side of ring -> culled by maxViewDistM
        curtains.push({
          pos: { ts0: Math.floor(C / 128), s: i * 10, u: 0, h: 0 },
          spanS: 2000,
          ribbonHeightM: 1200,
          baseAltitudeM: 1500,
          intensity: 0.9,
          palette: 'solar-storm',
        });
      }
    }
    const palettes = ['emerald-teal', 'violet-magenta', 'solar-storm'] as const;
    for (let k = 0; k < 20; k++) {
      curtains.push({
        pos: { ts0: 0, s: k === 0 ? -0 : 20 + k * 450, u: -300 + k * 250, h: 0 },
        spanS: 100 + k * 5000,
        ribbonHeightM: 50 + k * 4500,
        baseAltitudeM: 100 + k * 6500,
        intensity: 0.25 + k * 0.1,
        palette: palettes[k % 3] as (typeof palettes)[number],
        ...(k % 3 === 0 ? {} : { phaseOffset: k === 1 ? Number.NaN : k * 0.13 - 0.2 }),
      });
    }

    const wU = new Float32Array(RIM_AURORA_UNIFORM_FLOATS).fill(-99);
    const wS = new Float32Array(RIM_AURORA_STORAGE_FLOATS).fill(-99);
    const tU = new Float32Array(RIM_AURORA_UNIFORM_FLOATS).fill(-99);
    const tS = new Float32Array(RIM_AURORA_STORAGE_FLOATS).fill(-99);
    const fU = new Float32Array(RIM_AURORA_UNIFORM_FLOATS).fill(-99);
    const fS = new Float32Array(RIM_AURORA_STORAGE_FLOATS).fill(-99);

    const wRes = packAuroraCurtainsInto(wU, wS, curtains, ring, viewPos, activity, -0, false);
    const tRes = packAuroraCurtainsIntoTs(tU, tS, curtains, ring, viewPos, activity, -0, false);
    const fRes = packAuroraFlatWasm(
      fU,
      fS,
      toFlatBuffer(curtains),
      curtains.length,
      ring,
      viewPos,
      activity,
      -0,
      false,
    );

    expect(wRes).toEqual(tRes);
    expect(fRes).toEqual(tRes);
    expect(wRes.reason).toBe('ok');
    expect(wRes.instances).toBe(16 * 12);

    for (let i = 0; i < RIM_AURORA_UNIFORM_FLOATS; i++) {
      expect(Object.is(wU[i], tU[i])).toBe(true);
      expect(Object.is(fU[i], tU[i])).toBe(true);
    }
    for (let i = 0; i < RIM_AURORA_STORAGE_FLOATS; i++) {
      expect(Object.is(wS[i], tS[i])).toBe(true);
      expect(Object.is(fS[i], tS[i])).toBe(true);
    }
    expect(getAuroraWasmRuntime()?.exports.mem.buffer.byteLength).toBe(65_536);

    // Check skip reasons parity
    expect(packAuroraCurtainsInto(wU, wS, [], ring, viewPos, activity, 1, false)).toEqual({
      instances: 0,
      reason: 'empty',
    });
    expect(
      packAuroraCurtainsInto(
        wU,
        wS,
        curtains,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        viewPos,
        activity,
        1,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'vacuum' });
    expect(
      packAuroraCurtainsInto(
        wU,
        wS,
        curtains,
        ring,
        viewPos,
        { skyLight: 0.99, eclipseBoost: 0.05, activityLevel: 0.5 },
        1,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'bright-noon' });
    expect(
      packAuroraCurtainsInto(
        wU,
        wS,
        curtains,
        ring,
        { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        activity,
        1,
        false,
      ),
    ).toEqual({ instances: 0, reason: 'invalid' });
  });
});

describe('rim-aurora/wasm perfkit Rule-9 budgets', () => {
  it('culls and packs 600 curtains cleanly within Rule-9 10x CPU budget', async () => {
    const ring = ringSpecFromName('aurora-bench', { ringClass: 'tuned' }).spec;
    const C = ring.circumferenceM;
    const viewPos = { ts0: 0, s: 120, u: 0, h: 60 };
    const activity = { skyLight: 0.2, eclipseBoost: 0.3, activityLevel: 1.0 };
    const curtains: AuroraCurtainRenderInput[] = [];
    for (let i = 0; i < 584; i++) {
      curtains.push({
        pos: { ts0: Math.floor(C / 128), s: i * 15, u: 0, h: 0 },
        spanS: 2000,
        ribbonHeightM: 1200,
        baseAltitudeM: 1500,
        intensity: 0.85,
        palette: 'emerald-teal',
      });
    }
    for (let i = 0; i < 16; i++) {
      curtains.push({
        pos: { ts0: 0, s: 200 + i * 900, u: 500, h: 0 },
        spanS: 3500,
        ribbonHeightM: 1500,
        baseAltitudeM: 1800,
        intensity: 0.9,
        palette: 'violet-magenta',
      });
    }
    const flat = toFlatBuffer(curtains);
    const u = new Float32Array(RIM_AURORA_UNIFORM_FLOATS);
    const s = new Float32Array(RIM_AURORA_STORAGE_FLOATS);
    const reps = 40;
    const realBudgetMs = 0.5; // Rule-9 10x CI cap = 5.0 ms per pack call

    const wasmObj = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          packAuroraCurtainsInto(u, s, curtains, ring, viewPos, activity, r, false);
        }
      },
      { rounds: 6, warmups: 1, pauseMs: 5 },
    );
    const wasmFlat = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          packAuroraFlatWasm(u, s, flat, curtains.length, ring, viewPos, activity, r, false);
        }
      },
      { rounds: 6, warmups: 1, pauseMs: 5 },
    );
    setAuroraWasmFallbackForTest(true);
    const tsObj = await measureBudget(
      () => {
        for (let r = 0; r < reps; r++) {
          packAuroraCurtainsInto(u, s, curtains, ring, viewPos, activity, r, false);
        }
      },
      { rounds: 6, warmups: 1, pauseMs: 5 },
    );
    setAuroraWasmFallbackForTest(false);

    console.info(
      `rim-aurora/wasm benchmarks (600 curtains, runner=${wasmObj.runnerFactor.toFixed(2)}): ` +
        `wasmObj=${(wasmObj.normalisedMs / reps).toFixed(4)}ms, ` +
        `wasmFlat=${(wasmFlat.normalisedMs / reps).toFixed(4)}ms, ` +
        `tsObj=${(tsObj.normalisedMs / reps).toFixed(4)}ms`,
    );

    expect(wasmObj.normalisedMs / reps).toBeLessThan(realBudgetMs * 10);
    expect(wasmFlat.normalisedMs / reps).toBeLessThan(realBudgetMs * 10);
  });
});
