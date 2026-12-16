import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUALITY_TIERS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CascadeInput,
  computeCascades,
  computeCascadesTs,
  createCascadeFrame,
  createCascadeInput,
  SHADOW_DISTANCE_M,
} from '../cascades.ts';
import {
  cullShadowCasterAabbs,
  cullShadowCasterAabbsTs,
  cullShadowCasterSpheres,
  cullShadowCasterSpheresTs,
} from '../casters.ts';
import { MAX_CASCADES, SHADOW_UNIFORM_FLOATS, SHADOW_UNIFORM_OFFSETS } from '../layout.ts';
import { CASCADES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeShadowCascadesWasmInstance,
  getShadowCascadesWasmRuntime,
  hasShadowCascadesWasmRuntime,
  isShadowCascadesWasmInstantiatedForTest,
  resetShadowCascadesWasmForTest,
  SHADOW_WASM_BATCH_MAX,
  setShadowCascadesWasmFallbackForTest,
} from './runtime.ts';

const O = SHADOW_UNIFORM_OFFSETS;
const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'build.ts');
const wasmFilePath = join(wasmDir, 'cascades-kernel.wasm');

afterEach(() => {
  setShadowCascadesWasmFallbackForTest(false);
  resetShadowCascadesWasmForTest();
  vi.unstubAllGlobals();
});

function makeInput(over: Partial<CascadeInput> = {}): CascadeInput {
  return {
    ...createCascadeInput(),
    cascades: QUALITY_TIERS.hero.shadowCascades,
    mapSize: QUALITY_TIERS.hero.shadowMapSize,
    distanceM: SHADOW_DISTANCE_M.hero,
    ...over,
  };
}

function detRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function resolveWat2Wasm(): string | null {
  const candidates = [
    process.env.WAT2WASM,
    'wat2wasm',
    '/opt/homebrew/bin/wat2wasm',
    '/usr/local/bin/wat2wasm',
  ].filter((c): c is string => typeof c === 'string' && c.length > 0);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate; CI runners without wabt skip only the rebuild check.
    }
  }
  return null;
}

describe('render/shadows WAT/WASM SIMD cascades & culling kernel (#736)', () => {
  it('verifies <= 4,096 B zero-import static-memory .wasm matches bytes.ts and build.ts --check', () => {
    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
    const committed = new Uint8Array(readFileSync(wasmFilePath));
    const decoded = Uint8Array.from(Buffer.from(CASCADES_KERNEL_WASM_B64, 'base64'));
    expect(committed.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(committed, decoded)).toBe(0);
    expect(WebAssembly.validate(committed)).toBe(true);

    const mod = new WebAssembly.Module(committed);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getShadowCascadesWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(2 * 65536);
  });

  it('falls back cleanly to pure TS when WebAssembly is missing or compilation throws', () => {
    setShadowCascadesWasmFallbackForTest(true);
    expect(hasShadowCascadesWasmRuntime()).toBe(false);
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const f = createCascadeFrame();
    expect(computeCascades(makeInput(), u, f)).toBe(4);

    setShadowCascadesWasmFallbackForTest(false);
    resetShadowCascadesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(hasShadowCascadesWasmRuntime()).toBe(false);
    expect(computeCascades(makeInput(), u, f)).toBe(4);

    resetShadowCascadesWasmForTest();
    vi.stubGlobal('WebAssembly', {
      Module() {
        throw new Error('CSP disallowed');
      },
      Instance: () => ({}),
    });
    expect(hasShadowCascadesWasmRuntime()).toBe(false);
    expect(computeCascades(makeInput(), u, f)).toBe(4);
  });

  it('matches computeCascadesTs across tiers, sun angles, wrap seams, and NaN/-0 inputs', () => {
    expect(hasShadowCascadesWasmRuntime()).toBe(true);
    const suns: Array<[number, number, number]> = [
      [0, 0, 1],
      [0.5, -0.3, 0.6],
      [1, 0.1, 0.08],
      [-0.05, -1, 0.05],
      [-1, 1, 1e-4],
      [1e12, -1e12, 1e11],
      [0.3, 0.2, -0.5],
      [0, 0, 0],
      [Number.NaN, 0, 1],
      [0, 0, Number.POSITIVE_INFINITY],
    ];
    const poses: Array<[number, number, number, number, number]> = [
      [0, 0, 0, 0, 0],
      [12345.67, -4000, 120, 1.1, -0.3],
      [1e12, 32000, 1500, 3.9, 0.7],
      [-1e12, -32000, 50, 2.2, Math.PI / 2],
      [0, 0, -0, 5.5, -Math.PI / 2],
      [Number.NaN, 0, 0, 0, 0],
      [0, Number.POSITIVE_INFINITY, 0, 0, 0],
      [0, 0, 0, Number.NaN, 0],
    ];
    const configs: Array<Partial<CascadeInput>> = [
      { cascades: 2, mapSize: 1024, distanceM: 400, fovRad: 1.2, aspect: 16 / 9 },
      { cascades: 4, mapSize: 2048, distanceM: 1200, fovRad: 0.4, aspect: 1 },
      { cascades: 4, mapSize: 2048, distanceM: 1200, fovRad: 2.6, aspect: 3.2 },
      { cascades: 1, mapSize: 512, distanceM: 1, fovRad: Number.NaN, aspect: -1 },
      { cascades: 9, mapSize: 2048, distanceM: 1200 },
      { cascades: 0, mapSize: 2048, distanceM: 1200 },
      { cascades: 4, mapSize: 8, distanceM: 1200 },
      { cascades: 4, mapSize: 2048, distanceM: 0 },
    ];

    const uWasm = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const uTs = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const fWasm = createCascadeFrame();
    const fTs = createCascadeFrame();

    for (const cfg of configs) {
      for (const [sunX, sunY, sunZ] of suns) {
        for (const [camS, camU, camH, yaw, pitch] of poses) {
          uWasm.fill(-7);
          uTs.fill(-7);
          const c = makeInput({ ...cfg, sunX, sunY, sunZ, camS, camU, camH, yaw, pitch });
          const cw = computeCascades(c, uWasm, fWasm);
          const ct = computeCascadesTs(c, uTs, fTs);
          expect(cw).toBe(ct);
          expect(fWasm.count).toBe(fTs.count);
          expect(fWasm.mapSize).toBe(fTs.mapSize);

          const uTol = Math.abs(camS) >= 1e9 ? 1e-3 : 1e-5;
          for (let i = 0; i < SHADOW_UNIFORM_FLOATS; i++) {
            const diff = Math.abs((uWasm[i] ?? 0) - (uTs[i] ?? 0));
            expect(
              diff,
              `uniform[${i}] cw=${cw} sun=${sunX},${sunY},${sunZ} pose=${camS},${camU},${camH},${yaw},${pitch} w=${uWasm[i]} t=${uTs[i]}`,
            ).toBeLessThanOrEqual(uTol);
          }
          for (let i = 0; i < cw; i++) {
            expect(Math.abs((fWasm.farM[i] ?? 0) - (fTs.farM[i] ?? 0))).toBeLessThanOrEqual(1e-9);
            expect(Math.abs((fWasm.texelM[i] ?? 0) - (fTs.texelM[i] ?? 0))).toBeLessThanOrEqual(
              1e-9,
            );
            expect(
              Math.abs((fWasm.depthRangeM[i] ?? 0) - (fTs.depthRangeM[i] ?? 0)),
            ).toBeLessThanOrEqual(1e-9);
            const sphereTol = Math.abs(camS) >= 1e9 ? 1e-3 : 1e-6;
            for (let j = 0; j < 4; j++) {
              // At camS = 1e12 m, 1 f64 ULP in sun normalization (~2e-16 * 1e12) is ~2e-4 m (<< 1 texel).
              expect(
                Math.abs((fWasm.sphere[i * 4 + j] ?? 0) - (fTs.sphere[i * 4 + j] ?? 0)),
              ).toBeLessThanOrEqual(sphereTol);
            }
          }
          for (let j = cw * 16; j < MAX_CASCADES * 16; j++) {
            expect(uWasm[O.cascadeViewProj + j]).toBe(-7);
          }
        }
      }
    }

    // Regression: exact cross-platform (arm64 & x86-64) texel-snap parity at camS = 1e12 m,
    // distanceM = 1 m, mapSize = 512 where glibc 2**(-0.5) 1-ULP pow drift & naive fmod
    // previously flipped uniform[13] by 1 full texel (~0.00369 NDC).
    const ciRepro = makeInput({
      cascades: 1,
      mapSize: 512,
      distanceM: 1,
      fovRad: Number.NaN,
      aspect: -1,
      sunX: 0,
      sunY: 0,
      sunZ: 1,
      camS: 1e12,
      camU: 32000,
      camH: 1500,
      yaw: 3.9,
      pitch: 0.7,
    });
    uWasm.fill(-7);
    uTs.fill(-7);
    expect(computeCascades(ciRepro, uWasm, fWasm)).toBe(1);
    expect(computeCascadesTs(ciRepro, uTs, fTs)).toBe(1);
    expect(uWasm).toEqual(uTs);
    for (let j = 0; j < 4; j++) {
      expect(Math.abs((fWasm.sphere[j] ?? 0) - (fTs.sphere[j] ?? 0))).toBeLessThanOrEqual(1e-12);
    }
  });

  it('cullShadowCasterSpheres and cullShadowCasterAabbs match TS bit-for-bit across batches >2048 and edge cases', () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const frame = createCascadeFrame();
    computeCascades(
      makeInput({ sunX: 0.45, sunY: -0.25, sunZ: 0.72, yaw: 0.8, pitch: -0.15 }),
      u,
      frame,
    );

    // Total > SHADOW_WASM_BATCH_MAX (2048) to exercise static 2-page chunked batching.
    const count = SHADOW_WASM_BATCH_MAX + 512;
    const rng = detRand(0x5eed1234);
    const spheresF64 = new Float64Array(count * 4);
    const spheresF32 = new Float32Array(count * 4);
    const aabbsF64 = new Float64Array(count * 6);
    const aabbsF32 = new Float32Array(count * 6);

    for (let i = 0; i < count; i++) {
      const cx = (rng() - 0.5) * 3200;
      const cy = (rng() - 0.5) * 3200;
      const cz = (rng() - 0.5) * 800;
      const r = 1 + rng() * 60;
      spheresF64[i * 4] = cx;
      spheresF64[i * 4 + 1] = cy;
      spheresF64[i * 4 + 2] = cz;
      spheresF64[i * 4 + 3] = r;
      spheresF32[i * 4] = Math.fround(cx);
      spheresF32[i * 4 + 1] = Math.fround(cy);
      spheresF32[i * 4 + 2] = Math.fround(cz);
      spheresF32[i * 4 + 3] = Math.fround(r);

      const hx = 0.5 + rng() * 35;
      const hy = 0.5 + rng() * 35;
      const hz = 0.5 + rng() * 45;
      aabbsF64[i * 6] = cx - hx;
      aabbsF64[i * 6 + 1] = cy - hy;
      aabbsF64[i * 6 + 2] = cz - hz;
      aabbsF64[i * 6 + 3] = cx + hx;
      aabbsF64[i * 6 + 4] = cy + hy;
      aabbsF64[i * 6 + 5] = cz + hz;
      for (let j = 0; j < 6; j++) aabbsF32[i * 6 + j] = Math.fround(aabbsF64[i * 6 + j] ?? 0);
    }

    // Inject NaN, +/-Inf, -0, negative radius, inverted AABB edges into batch
    spheresF64[0] = Number.NaN;
    spheresF64[4 + 3] = -1;
    spheresF64[8 + 1] = Number.POSITIVE_INFINITY;
    spheresF64[12 + 2] = -0;
    aabbsF64[0] = Number.NaN;
    aabbsF64[6 + 3] = (aabbsF64[6] ?? 0) - 5; // inverted minX > maxX
    aabbsF64[12 + 4] = Number.POSITIVE_INFINITY;

    const wMaskU32 = new Uint32Array(count);
    const tMaskU32 = new Uint32Array(count);
    const wMaskU8 = new Uint8Array(count);

    for (const reach of [240, 1000, Number.POSITIVE_INFINITY, 0, Number.NaN]) {
      expect(cullShadowCasterSpheres(frame, spheresF64, count, wMaskU32, reach)).toBe(
        cullShadowCasterSpheresTs(frame, spheresF64, count, tMaskU32, reach),
      );
      expect(wMaskU32).toEqual(tMaskU32);

      expect(cullShadowCasterSpheres(frame, spheresF32, count, wMaskU8, reach)).toBe(
        cullShadowCasterSpheresTs(frame, spheresF32, count, tMaskU32, reach),
      );
      for (let i = 0; i < count; i++) expect(wMaskU8[i]).toBe(tMaskU32[i]);

      expect(cullShadowCasterAabbs(frame, aabbsF64, count, wMaskU32, reach)).toBe(
        cullShadowCasterAabbsTs(frame, aabbsF64, count, tMaskU32, reach),
      );
      expect(wMaskU32).toEqual(tMaskU32);

      expect(cullShadowCasterAabbs(frame, aabbsF32, count, wMaskU8, reach)).toBe(
        cullShadowCasterAabbsTs(frame, aabbsF32, count, tMaskU32, reach),
      );
      for (let i = 0; i < count; i++) expect(wMaskU8[i]).toBe(tMaskU32[i]);
    }

    // Zero cascades zeroes output masks and returns 0 cleanly
    const emptyFrame = createCascadeFrame();
    wMaskU32.fill(15);
    expect(cullShadowCasterSpheres(emptyFrame, spheresF64, 16, wMaskU32)).toBe(0);
    expect([...wMaskU32.subarray(0, 16)]).toEqual(new Array(16).fill(0));
    wMaskU32.fill(15);
    expect(cullShadowCasterAabbs(emptyFrame, aabbsF64, 16, wMaskU32)).toBe(0);
    expect([...wMaskU32.subarray(0, 16)]).toEqual(new Array(16).fill(0));
  });

  it('meets Rule-9 CPU budgets for computeCascades and 1,024-caster sphere/AABB culling via measureBudget', async () => {
    const u = new Float32Array(SHADOW_UNIFORM_FLOATS);
    const frame = createCascadeFrame();
    const input = makeInput({ sunX: 0.5, sunY: -0.3, sunZ: 0.6 });
    const casN = 2000;
    let k = 0;

    setShadowCascadesWasmFallbackForTest(false);
    const casWasm = await measureBudget(
      () => {
        for (let i = 0; i < casN; i++) {
          k++;
          input.yaw = k * 1e-4;
          input.camS = k * 0.01;
          computeCascades(input, u, frame);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );

    const casTs = await measureBudget(
      () => {
        for (let i = 0; i < casN; i++) {
          k++;
          input.yaw = k * 1e-4;
          input.camS = k * 0.01;
          computeCascadesTs(input, u, frame);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );

    const batchCount = 1024;
    const spheres = new Float32Array(batchCount * 4);
    const aabbs = new Float32Array(batchCount * 6);
    const masks = new Uint32Array(batchCount);
    const rng = detRand(0x42);
    for (let i = 0; i < batchCount; i++) {
      const cx = (rng() - 0.5) * 2400;
      const cy = (rng() - 0.5) * 2400;
      const cz = (rng() - 0.5) * 400;
      const r = 4 + rng() * 20;
      spheres[i * 4] = cx;
      spheres[i * 4 + 1] = cy;
      spheres[i * 4 + 2] = cz;
      spheres[i * 4 + 3] = r;
      aabbs[i * 6] = cx - r;
      aabbs[i * 6 + 1] = cy - r;
      aabbs[i * 6 + 2] = cz - r;
      aabbs[i * 6 + 3] = cx + r;
      aabbs[i * 6 + 4] = cy + r;
      aabbs[i * 6 + 5] = cz + r;
    }

    const cullN = 200;
    const sphWasm = await measureBudget(
      () => {
        for (let i = 0; i < cullN; i++) {
          cullShadowCasterSpheres(frame, spheres, batchCount, masks);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );
    const sphTs = await measureBudget(
      () => {
        for (let i = 0; i < cullN; i++) {
          cullShadowCasterSpheresTs(frame, spheres, batchCount, masks);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );

    const aabbWasm = await measureBudget(
      () => {
        for (let i = 0; i < cullN; i++) {
          cullShadowCasterAabbs(frame, aabbs, batchCount, masks);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );
    const aabbTs = await measureBudget(
      () => {
        for (let i = 0; i < cullN; i++) {
          cullShadowCasterAabbsTs(frame, aabbs, batchCount, masks);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );

    const casWasmUs = (casWasm.normalisedMs / casN) * 1000;
    const casTsUs = (casTs.normalisedMs / casN) * 1000;
    const sphWasmUs = (sphWasm.normalisedMs / cullN) * 1000;
    const sphTsUs = (sphTs.normalisedMs / cullN) * 1000;
    const aabbWasmUs = (aabbWasm.normalisedMs / cullN) * 1000;
    const aabbTsUs = (aabbTs.normalisedMs / cullN) * 1000;

    console.log(
      `[shadows-wasm] cascades=${casWasmUs.toFixed(3)}us vs ts=${casTsUs.toFixed(3)}us (${(casTsUs / casWasmUs).toFixed(2)}x); spheres1k=${sphWasmUs.toFixed(2)}us vs ts=${sphTsUs.toFixed(2)}us (${(sphTsUs / sphWasmUs).toFixed(2)}x); aabbs1k=${aabbWasmUs.toFixed(2)}us vs ts=${aabbTsUs.toFixed(2)}us (${(aabbTsUs / aabbWasmUs).toFixed(2)}x)`,
    );

    // Real budgets: computeCascades < 0.02 ms (20 us), 1024-caster cull < 0.05 ms (50 us);
    // Rule-9 10x CI caps: < 0.20 ms (200 us) and < 0.50 ms (500 us).
    expect(casWasm.normalisedMs / casN).toBeLessThan(0.2);
    expect(sphWasm.normalisedMs / cullN).toBeLessThan(0.5);
    expect(aabbWasm.normalisedMs / cullN).toBeLessThan(0.5);
  });

  it('disposes live instance after 1000ms idle while retaining Module and preserves 0-ULP parity (#6833)', () => {
    resetShadowCascadesWasmForTest();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');
    try {
      const input = makeInput({ yaw: 0.42, pitch: -0.18, camS: 123.4 });
      const u1 = new Float32Array(SHADOW_UNIFORM_FLOATS);
      const u2 = new Float32Array(SHADOW_UNIFORM_FLOATS);
      const u3 = new Float32Array(SHADOW_UNIFORM_FLOATS);
      const f1 = createCascadeFrame();
      const f2 = createCascadeFrame();
      const f3 = createCascadeFrame();

      expect(isShadowCascadesWasmInstantiatedForTest()).toBe(false);
      expect(computeCascades(input, u1, f1)).toBe(4);
      expect(isShadowCascadesWasmInstantiatedForTest()).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(instSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(999);
      expect(isShadowCascadesWasmInstantiatedForTest()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(isShadowCascadesWasmInstantiatedForTest()).toBe(false);

      // Re-instantiates from cached Module without recompiling bytecode.
      expect(computeCascades(input, u2, f2)).toBe(4);
      expect(isShadowCascadesWasmInstantiatedForTest()).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(instSpy).toHaveBeenCalledTimes(2);
      expect(u2).toEqual(u1);
      expect(f2.viewProj).toEqual(f1.viewProj);

      // Manual disposal cancels pending timer and preserves 0-ULP parity on wake.
      disposeShadowCascadesWasmInstance();
      expect(isShadowCascadesWasmInstantiatedForTest()).toBe(false);
      expect(computeCascades(input, u3, f3)).toBe(4);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(instSpy).toHaveBeenCalledTimes(3);
      expect(u3).toEqual(u1);
      expect(f3.viewProj).toEqual(f1.viewProj);
    } finally {
      modSpy.mockRestore();
      instSpy.mockRestore();
      resetShadowCascadesWasmForTest();
      vi.useRealTimers();
    }
  });
});
