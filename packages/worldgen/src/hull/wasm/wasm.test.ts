// Bit-exact 0-ULP parity, binary invariant, and @arcward/perfkit budget tests for the
// synchronous WAT/WASM hull surface kernel (`packages/worldgen/src/hull/wasm/`, issue #5291).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { isCavePosInOneillWindow } from '../../caves/index.ts';
import { ringContext } from '../../context/ring-context.ts';
import { hullFeaturesInSector } from '../features.ts';
import { hullHatches } from '../hatches.ts';
import { hullSurfaceInto, hullSurfaceIntoTs } from '../surface.ts';
import { createHullSurfaceSample, type HullDetail, type HullSurfaceSample } from '../types.ts';
import {
  disposeHullWasmInstance,
  getHullKernelWasmBytes,
  getHullKernelWasmModule,
  isHullWasmAvailable,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

const f64BitsBuf = new ArrayBuffer(8);
const f64View = new Float64Array(f64BitsBuf);
const u64View = new BigUint64Array(f64BitsBuf);

function f64Bits(x: number): bigint {
  f64View[0] = x;
  return u64View[0] ?? 0n;
}

function expectBitExactSample(
  actual: HullSurfaceSample,
  expected: HullSurfaceSample,
  label: string,
): void {
  expect(actual.material, `${label} material`).toBe(expected.material);
  expect(actual.materialId, `${label} materialId`).toBe(expected.materialId);
  expect(actual.featureKind, `${label} featureKind`).toBe(expected.featureKind);
  expect(f64Bits(actual.datumM), `${label} datumM`).toBe(f64Bits(expected.datumM));
  expect(f64Bits(actual.reliefM), `${label} reliefM`).toBe(f64Bits(expected.reliefM));
  expect(f64Bits(actual.heightM), `${label} heightM`).toBe(f64Bits(expected.heightM));
  expect(f64Bits(actual.normalS), `${label} normalS`).toBe(f64Bits(expected.normalS));
  expect(f64Bits(actual.normalU), `${label} normalU`).toBe(f64Bits(expected.normalU));
  expect(f64Bits(actual.normalH), `${label} normalH`).toBe(f64Bits(expected.normalH));
  expect(f64Bits(actual.roughness), `${label} roughness`).toBe(f64Bits(expected.roughness));
  expect(f64Bits(actual.grip), `${label} grip`).toBe(f64Bits(expected.grip));
  expect(f64Bits(actual.emissive), `${label} emissive`).toBe(f64Bits(expected.emissive));
}

const SMALL_CTX = ringContext(ringSpecFromName('amber-hollow', presets.small).spec);
const TUNED_CTX = ringContext(ringSpecFromName('verdigris-span', presets.tuned).spec);
const BISHOP_CTX = ringContext(ringSpecFromName('kestrel-arc', { ringClass: 'bishop' }).spec);
const ORBITAL_CTX = ringContext(ringSpecFromName('ochre-basin', { ringClass: 'orbital' }).spec);
const GREAT_CTX = ringContext(ringSpecFromName('seam-great', { ringClass: 'great' }).spec);
const ONEILL_A_CTX = ringContext(
  ringSpecFromName('island-three-a', {
    ends: 'caps',
    bands: 1,
    generator: 'oneill-habitat-v1',
  }).spec,
);
const ONEILL_B_CTX = ringContext(
  ringSpecFromName('island-three-hull', {
    ends: 'caps',
    bands: 6,
    generator: 'oneill-banded-v1',
  }).spec,
);

describe('worldgen-hull WAT/WASM kernel (#5291)', () => {
  it('satisfies <= 4,096 B sync cap, zero imports, WebAssembly.validate, and build.ts --check', () => {
    const bytes = getHullKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(isHullWasmAvailable()).toBe(true);

    const mod = getHullKernelWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
      expect(exports).toContain('mem');
      expect(exports).toContain('eval');
    }

    // Verify committed .wasm and bytes.ts are strictly in sync with hull-kernel.wat.
    execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
  });

  it('build.ts --check passes without wat2wasm, and a rebuild without it fails cleanly (#6003)', () => {
    const env = { ...process.env, ARCWARD_WAT2WASM: join(wasmDir, 'no-such-wat2wasm') };
    const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
      env,
    });
    expect(out).toContain('wasm check passed');
    expect(out).toContain('wat2wasm absent');
    expect(() =>
      execFileSync(process.execPath, [join(wasmDir, 'build.ts')], { stdio: 'pipe', env }),
    ).toThrow();
  });

  it('matches pure-TS hullSurfaceIntoTs bit-for-bit (0-ULP) across all ring classes, O’Neill options, seams, and detail levels', () => {
    const rings = [
      ['small', SMALL_CTX],
      ['tuned', TUNED_CTX],
      ['bishop', BISHOP_CTX],
      ['orbital', ORBITAL_CTX],
      ['great', GREAT_CTX],
      ['oneill-a', ONEILL_A_CTX],
      ['oneill-b', ONEILL_B_CTX],
    ] as const;

    const details: readonly HullDetail[] = ['coarse', 'medium', 'fine'];
    const outWasm = createHullSurfaceSample();
    const outTs = createHullSurfaceSample();
    let totalProbes = 0;

    for (const [ringName, ctx] of rings) {
      const halfW = ctx.halfWidthM;
      const maxTs0 = ctx.tilesAround0;
      const probes: RingPos[] = [
        // Origin, seam wraps, and negative/overflow ts0.
        { ts0: 0, s: 0, u: 0, h: 0 },
        { ts0: maxTs0 - 1, s: TILE_BASE_M - 0.25, u: 0, h: 0 },
        { ts0: maxTs0 - 1, s: TILE_BASE_M - 0.75, u: 128, h: 0 },
        { ts0: maxTs0, s: 0, u: -512, h: 0 },
        { ts0: -1, s: TILE_BASE_M, u: 256, h: 0 },
        { ts0: 7, s: 63.75, u: -1024.25, h: 0 },
        // Rim edges (+halfWidthM triggers uProbe = safeU - stepM, uSign = -1),
        // hatch super-cell border straddle (u = -0.25 -> +0.25), spill-pipe 1,024 m border straddle,
        // and extreme ts0 overflow safety.
        { ts0: 12, s: 19.25, u: halfW, h: 0 },
        { ts0: 12, s: 19.25, u: -halfW, h: 0 },
        { ts0: 12, s: 19.25, u: halfW * 0.92, h: 0 },
        { ts0: 12, s: 19.25, u: -halfW * 0.88, h: 0 },
        { ts0: 15, s: 63.75, u: -0.25, h: 0 },
        { ts0: 15, s: 63.75, u: 1023.75, h: 0 },
        { ts0: 1e305, s: 17.5, u: 320, h: 0 },
        // Non-finite inputs.
        { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: 0 },
      ];

      // Deterministic lattice spanning plates, primary/secondary ribs, patch bays,
      // radiators (with 4 m fins), spill-pipes, impact scars, and rim roots.
      const stride = Math.max(1, Math.floor(maxTs0 / 24));
      for (let ix = 0; ix < 24; ix++) {
        for (let iu = -3; iu <= 3; iu++) {
          probes.push({
            ts0: ix * stride + ((ix * 7) % 19),
            s: ((ix * 13 + (iu + 4) * 9) % 63) + 0.37,
            u: (iu / 3.2) * halfW * 0.95 + (ix % 5) * 11.25,
            h: 0,
          });
        }
      }

      for (const detail of details) {
        for (let i = 0; i < probes.length; i++) {
          const p = probes[i];
          if (!p) continue;
          hullSurfaceInto(ctx, p, detail, outWasm);
          hullSurfaceIntoTs(ctx, p, detail, outTs);
          expectBitExactSample(outWasm, outTs, `${ringName}[${detail}]#${i}`);
          totalProbes++;
        }
      }
    }

    expect(totalProbes).toBeGreaterThan(3_500);
  });

  it('matches pure-TS 0-ULP on every material/feature class (hatches, aprons, scars, radiators, spill-pipes, patch bays, Option B windows)', () => {
    const outWasm = createHullSurfaceSample();
    const outTs = createHullSurfaceSample();
    const seenMaterials = new Set<string>();
    const seenFeatures = new Set<string>();

    // Verify hatches (center, inner ring glow, lock-ring apron, outside apron) on small & orbital.
    for (const ctx of [SMALL_CTX, ORBITAL_CTX]) {
      for (let sector = 0; sector < 4; sector++) {
        const hatches = hullHatches(ctx, sector);
        for (const h of hatches) {
          for (const offset of [0, 1.5, 2.9, 3.5, 4.2, 5.8, 6.5]) {
            const p: RingPos = {
              ts0: h.pos.ts0,
              s: h.pos.s + offset,
              u: h.pos.u + offset * 0.25,
              h: 0,
            };
            hullSurfaceInto(ctx, p, 'fine', outWasm);
            hullSurfaceIntoTs(ctx, p, 'fine', outTs);
            expectBitExactSample(outWasm, outTs, `hatch(${h.id})@${offset}`);
            seenMaterials.add(outWasm.material);
            if (outWasm.featureKind) seenFeatures.add(outWasm.featureKind);
          }
        }
      }
    }

    // Verify all notable survey features across 6 sectors on SMALL_CTX (center + radial offsets).
    for (let sector = 0; sector < 6; sector++) {
      const feats = hullFeaturesInSector(SMALL_CTX, sector);
      for (const f of feats) {
        for (const dr of [0, 2.5, 11, 35]) {
          const p: RingPos = { ts0: f.pos.ts0, s: f.pos.s + dr, u: f.pos.u + dr * 0.4, h: 0 };
          for (const detail of ['coarse', 'medium', 'fine'] as const) {
            hullSurfaceInto(SMALL_CTX, p, detail, outWasm);
            hullSurfaceIntoTs(SMALL_CTX, p, detail, outTs);
            expectBitExactSample(outWasm, outTs, `feat(${f.kind},${detail})@${dr}`);
            seenMaterials.add(outWasm.material);
            if (outWasm.featureKind) seenFeatures.add(outWasm.featureKind);
          }
        }
      }
    }

    // Verify Option B mullions and recessed glazing across window strip transitions.
    for (let k = 0; k < 48; k++) {
      const ts0 = Math.floor((k / 48) * ONEILL_B_CTX.tilesAround0);
      for (const sOff of [0, 0.5, 1.8, 3.1, 32, 63.75]) {
        const p: RingPos = { ts0, s: sOff, u: (k % 7) * 16 - 48, h: 0 };
        hullSurfaceInto(ONEILL_B_CTX, p, 'fine', outWasm);
        hullSurfaceIntoTs(ONEILL_B_CTX, p, 'fine', outTs);
        expectBitExactSample(outWasm, outTs, `oneill-b@${ts0}+${sOff}`);
        if (isCavePosInOneillWindow(ONEILL_B_CTX.spec, ts0, sOff, 0)) {
          seenMaterials.add(outWasm.material);
        }
      }
    }

    // Verify all 9 hull materials and all 6 notable feature kinds were exercised at 0-ULP.
    expect(seenMaterials.has('plate')).toBe(true);
    expect(seenMaterials.has('rib')).toBe(true);
    expect(seenMaterials.has('patch')).toBe(true);
    expect(seenMaterials.has('scar')).toBe(true);
    expect(seenMaterials.has('radiator')).toBe(true);
    expect(seenMaterials.has('rim-root')).toBe(true);
    expect(seenMaterials.has('spill-pipe')).toBe(true);
    expect(seenMaterials.has('hatch')).toBe(true);
    expect(seenMaterials.has('window-frame')).toBe(true);

    expect(seenFeatures.has('hatch')).toBe(true);
    expect(seenFeatures.has('impact-scar')).toBe(true);
    expect(seenFeatures.has('radiator-field')).toBe(true);
    expect(seenFeatures.has('rim-root')).toBe(true);
    expect(seenFeatures.has('spill-pipe')).toBe(true);
    expect(seenFeatures.has('patch-bay')).toBe(true);
  });

  it('meets @arcward/perfkit CPU budgets on 32x32 (1,024) and 65x65 (4,225) fine hull grids', async () => {
    const ctx = SMALL_CTX;
    const out = createHullSurfaceSample();
    const pos = { ts0: 16, s: 0, u: 0 };

    const grid32 = await measureBudget(
      () => {
        for (let y = 0; y < 32; y++) {
          pos.u = y * 16 + 7;
          for (let x = 0; x < 32; x++) {
            pos.ts0 = 16 + (x >> 2);
            pos.s = (x & 3) * 16 + 7;
            hullSurfaceInto(ctx, pos, 'fine', out);
          }
        }
      },
      { rounds: 8, warmups: 3, pauseMs: 5 },
    );

    const grid65 = await measureBudget(
      () => {
        for (let y = 0; y < 65; y++) {
          pos.u = (y - 32) * 8 + 3.5;
          for (let x = 0; x < 65; x++) {
            pos.ts0 = 20 + (x >> 3);
            pos.s = (x & 7) * 8 + 3.5;
            hullSurfaceInto(ctx, pos, 'fine', out);
          }
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    console.log(
      `[worldgen-hull-wasm] 32x32 (1024 fine): norm=${grid32.normalisedMs.toFixed(3)} ms raw=${grid32.ms.toFixed(3)} ms (budget=1 ms)`,
    );
    console.log(
      `[worldgen-hull-wasm] 65x65 (4225 fine): norm=${grid65.normalisedMs.toFixed(3)} ms raw=${grid65.ms.toFixed(3)} ms (budget=4 ms)`,
    );

    expect(grid32.normalisedMs).toBeLessThan(1 * 10);
    expect(grid65.normalisedMs).toBeLessThan(4 * 10);
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0) and releases/re-instantiates idle instance', () => {
    const wat = readFileSync(join(wasmDir, 'hull-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);

    const outA = createHullSurfaceSample();
    const outB = createHullSurfaceSample();

    vi.useFakeTimers();
    try {
      disposeHullWasmInstance();
      const mod = getHullKernelWasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        hullSurfaceInto(SMALL_CTX, { ts0: 12, s: 19.25, u: 128, h: 0 }, 'fine', outA);
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        hullSurfaceInto(SMALL_CTX, { ts0: 12, s: 19.25, u: 128, h: 0 }, 'fine', outB);
        expect(instCount).toBe(1);
        expectBitExactSample(outB, outA, 'hull-idle-500ms');
        vi.advanceTimersByTime(2000);
        hullSurfaceInto(SMALL_CTX, { ts0: 12, s: 19.25, u: 128, h: 0 }, 'fine', outB);
        expect(instCount).toBe(2);
        expectBitExactSample(outB, outA, 'hull-idle-2000ms');
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeHullWasmInstance();
    }
  });
});
