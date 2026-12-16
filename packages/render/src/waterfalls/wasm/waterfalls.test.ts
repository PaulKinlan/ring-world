import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skyPresetById } from '../../sky/presets.ts';
import {
  cameraStateFromAbsS,
  cullWaterfallsInto,
  cullWaterfallsIntoTs,
  evaluateWaterfallVisibility,
  type VisibleWaterfall,
} from '../cull.ts';
import { buildWaterfallPreset, type WaterfallFeature, wrapFeaturePosition } from '../features.ts';
import { buildRibbonMesh, buildRibbonMeshTs } from '../ribbon.ts';
import { WATERFALLS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getWaterfallsWasmBytes,
  resetWaterfallsWasmCacheForTests,
  tryBuildRibbonMeshWasm,
  tryCullFeaturesWasm,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function hasWat2Wasm(): boolean {
  for (const bin of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      // Check next candidate binary.
    }
  }
  return false;
}

function assertCloseF64(actual: number, expected: number, label: string): void {
  const tol = Math.max(1e-10, Math.abs(expected) * 1e-9);
  expect(Math.abs(actual - expected), `${label}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
    tol,
  );
}

describe('waterfalls culling & ribbon WASM kernel', () => {
  const tuned = skyPresetById('tuned').spec;
  const small = skyPresetById('small').spec;
  const great = skyPresetById('great').spec;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetWaterfallsWasmCacheForTests();
  });

  it('stays <= 4,096 B, has zero imports, matches .wasm on disk, and decodes without atob', () => {
    const bytes = getWaterfallsWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(WebAssembly.validate(bytes as BufferSource)).toBe(true);

    const mod = new WebAssembly.Module(bytes as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('cullWaterfalls');
    expect(exportNames).toContain('buildRibbonMeshChunk');

    const onDisk = readFileSync(join(wasmDir, 'waterfalls-kernel.wasm'));
    const b64Bytes = Buffer.from(WATERFALLS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(b64Bytes, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);

    vi.stubGlobal('atob', undefined);
    const noAtobBytes = getWaterfallsWasmBytes();
    expect(Buffer.compare(Buffer.from(noAtobBytes), onDisk)).toBe(0);

    if (hasWat2Wasm()) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('matches TS buildRibbonMesh across default, multi-chunk uint16 boundary, and wide-row fallback', () => {
    for (const [uSeg, lipSeg, dropSeg] of [
      [1, 1, 1],
      [10, 4, 24],
      [64, 16, 128],
      [300, 10, 200], // 63,511 vertices across >20 chunks
      [4000, 1, 1], // cols > MAX_CHUNK_VERTS triggers clean TS fallback
    ] as const) {
      const wasmMesh = buildRibbonMesh(uSeg, lipSeg, dropSeg);
      const tsMesh = buildRibbonMeshTs(uSeg, lipSeg, dropSeg);
      expect(wasmMesh.vertexCount).toBe(tsMesh.vertexCount);
      expect(wasmMesh.indexCount).toBe(tsMesh.indexCount);
      expect(wasmMesh.indices).toEqual(tsMesh.indices);
      for (let i = 0; i < tsMesh.vertices.length; i++) {
        const a = wasmMesh.vertices[i] ?? 0;
        const e = tsMesh.vertices[i] ?? 0;
        expect(Math.abs(a - e), `vert[${i}] (${uSeg},${lipSeg},${dropSeg})`).toBeLessThanOrEqual(
          1e-6,
        );
      }
    }
  });

  it('matches TS cullWaterfallsInto across >256 features, great rings, volume caps, and extreme/invalid guards', () => {
    const baseCat = buildWaterfallPreset('cataract-300m', tuned).features[0];
    const baseRim = buildWaterfallPreset('rim-cascade-5km', tuned).features[0];
    if (!baseCat || !baseRim) throw new Error('missing presets');

    const features: WaterfallFeature[] = [];
    for (let i = 0; i < 600; i++) {
      const p = wrapFeaturePosition(80 + i * 160, ((i % 15) - 7) * 80, tuned.circumferenceM);
      features.push({
        ...(i % 9 === 0 ? baseRim : baseCat),
        id: `wf-${i}`,
        kind:
          i % 17 === 0
            ? 'rapids'
            : i % 13 === 0
              ? 'dryCascade'
              : i % 9 === 0
                ? 'rimCascade'
                : 'waterfall',
        ts0: p.ts0,
        s: p.s,
        u: p.u,
        dropM: 35 + (i % 8) * 45,
        dischargeM3s: i % 11 === 0 ? 0 : 25 + (i % 6) * 30,
      });
    }
    // Inject non-finite, invalid domain, zero-flow, and unwrapped giant-ts0 edge cases.
    features.push(
      { ...baseCat, id: 'bad-nan', lipH: Number.NaN },
      { ...baseCat, id: 'bad-inf', s: Number.POSITIVE_INFINITY },
      { ...baseCat, id: 'bad-drop', dropM: 0 },
      { ...baseCat, id: 'bad-width', widthM: -2 },
      { ...baseCat, id: 'bad-chute', chuteRunM: -1 },
      { ...baseCat, id: 'bad-flow', flowDirS: 0, flowDirU: 0 },
      { ...baseCat, id: 'bad-discharge', dischargeM3s: -5 },
      { ...baseCat, id: 'unwrapped-giant', ts0: 1e12, s: 12 },
      { ...baseCat, id: 'unwrapped-extreme', ts0: 1e307, s: 12 },
    );

    for (const [ring, isHero, cap] of [
      [small, false, 64],
      [tuned, true, 128],
      [great, true, 128],
    ] as const) {
      const cam = cameraStateFromAbsS(
        100,
        -20,
        90,
        0.15,
        -0.04,
        Math.PI / 3,
        16 / 9,
        1080,
        ring.circumferenceM,
      );
      const poolW: VisibleWaterfall[] = [];
      const visW: VisibleWaterfall[] = [];
      const poolT: VisibleWaterfall[] = [];
      const visT: VisibleWaterfall[] = [];

      const countW = cullWaterfallsInto(
        features,
        cam,
        ring.circumferenceM,
        ring.radiusM,
        isHero,
        cap,
        poolW,
        visW,
      );
      const countT = cullWaterfallsIntoTs(
        features,
        cam,
        ring.circumferenceM,
        ring.radiusM,
        isHero,
        cap,
        poolT,
        visT,
      );
      expect(countW).toBe(countT);
      for (let i = 0; i < countT; i++) {
        const w = visW[i];
        const t = visT[i];
        if (!w || !t) throw new Error('missing visible slot');
        expect(w.feature).toBe(t.feature);
        expect(w.mistMode).toBe(t.mistMode);
        assertCloseF64(w.lipMinusCamS, t.lipMinusCamS, `[${i}].lipMinusCamS`);
        assertCloseF64(w.lipMinusCamU, t.lipMinusCamU, `[${i}].lipMinusCamU`);
        assertCloseF64(w.distanceM, t.distanceM, `[${i}].distanceM`);
        assertCloseF64(w.projectedHeightPx, t.projectedHeightPx, `[${i}].projectedHeightPx`);
        assertCloseF64(w.projectedWidthPx, t.projectedWidthPx, `[${i}].projectedWidthPx`);
        assertCloseF64(w.opacityScale, t.opacityScale, `[${i}].opacityScale`);
        assertCloseF64(w.volumeWeight, t.volumeWeight, `[${i}].volumeWeight`);
      }

      // Invalid camera/ring parameters cull cleanly to 0 without calling TS fallback.
      expect(
        cullWaterfallsInto(
          features,
          { ...cam, yaw: Number.NaN },
          ring.circumferenceM,
          ring.radiusM,
          isHero,
          cap,
          poolW,
          visW,
        ),
      ).toBe(0);
      expect(cullWaterfallsInto(features, cam, 0, ring.radiusM, isHero, cap, poolW, visW)).toBe(0);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module throws', () => {
    const baseCat = buildWaterfallPreset('cataract-300m', tuned).features[0];
    if (!baseCat) throw new Error('missing cataract-300m');
    const cam = cameraStateFromAbsS(
      0,
      0,
      80,
      0,
      0,
      Math.PI / 3,
      16 / 9,
      1080,
      tuned.circumferenceM,
    );
    const poolA: VisibleWaterfall[] = [];
    const visA: VisibleWaterfall[] = [];
    const poolB: VisibleWaterfall[] = [];
    const visB: VisibleWaterfall[] = [];

    vi.stubGlobal('WebAssembly', undefined);
    resetWaterfallsWasmCacheForTests();

    expect(tryBuildRibbonMeshWasm(10, 4, 24)).toBeNull();
    expect(
      tryCullFeaturesWasm(
        [baseCat],
        cam,
        tuned.circumferenceM,
        tuned.radiusM,
        true,
        poolA,
        visA,
        evaluateWaterfallVisibility,
      ),
    ).toBe(false);

    const meshFallback = buildRibbonMesh(10, 4, 24);
    const meshTs = buildRibbonMeshTs(10, 4, 24);
    expect(meshFallback.vertices).toEqual(meshTs.vertices);
    expect(meshFallback.indices).toEqual(meshTs.indices);

    const nA = cullWaterfallsInto(
      [baseCat],
      cam,
      tuned.circumferenceM,
      tuned.radiusM,
      true,
      32,
      poolA,
      visA,
    );
    const nB = cullWaterfallsIntoTs(
      [baseCat],
      cam,
      tuned.circumferenceM,
      tuned.radiusM,
      true,
      32,
      poolB,
      visB,
    );
    expect(nA).toBe(nB);
    expect(visA[0]?.distanceM).toBe(visB[0]?.distanceM);

    vi.unstubAllGlobals();
    const spy = vi.spyOn(WebAssembly, 'Module').mockImplementation(
      class {
        constructor() {
          throw new Error('CompileError: sync compilation disallowed');
        }
      } as unknown as typeof WebAssembly.Module,
    );
    resetWaterfallsWasmCacheForTests();
    expect(tryBuildRibbonMeshWasm(10, 4, 24)).toBeNull();
    spy.mockRestore();
  });

  it('bounds linear memory statically at 2 pages and rejects growth (#5830)', () => {
    const bytes = getWaterfallsWasmBytes();
    expect(bytes).not.toBeNull();
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(2 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('meets Rule-9 normalised CPU budgets for batch culling and ribbon mesh generation', async () => {
    const baseCat = buildWaterfallPreset('cataract-300m', tuned).features[0];
    if (!baseCat) throw new Error('missing cataract-300m');
    const features: WaterfallFeature[] = Array.from({ length: 512 }, (_, i) => {
      const p = wrapFeaturePosition(100 + i * 95, ((i % 21) - 10) * 140, tuned.circumferenceM);
      return {
        ...baseCat,
        id: `b-${i}`,
        kind: i % 8 === 0 ? 'rimCascade' : 'waterfall',
        ts0: p.ts0,
        s: p.s,
        u: p.u,
      };
    });
    const cam = cameraStateFromAbsS(
      100,
      0,
      80,
      0,
      0.05,
      Math.PI / 3,
      16 / 9,
      1440,
      tuned.circumferenceM,
    );
    const pool: VisibleWaterfall[] = [];
    const vis: VisibleWaterfall[] = [];

    // Real budget <= 0.5 ms; 10x shared-CI ceiling = 5.0 ms (AGENTS.md rule 9).
    const cullM = await measureBudget(() =>
      cullWaterfallsInto(features, cam, tuned.circumferenceM, tuned.radiusM, true, 128, pool, vis),
    );
    expect(cullM.normalisedMs).toBeLessThan(5.0);

    // Real budget <= 0.5 ms; 10x shared-CI ceiling = 5.0 ms (AGENTS.md rule 9).
    const meshM = await measureBudget(() => buildRibbonMesh(64, 16, 128));
    expect(meshM.normalisedMs).toBeLessThan(5.0);
  });

  it('uses fixed-width WASM SIMD without relaxed opcodes, imports, or memory.grow', () => {
    const stripped = readFileSync(join(wasmDir, 'waterfalls-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(stripped).toMatch(/\bv128\b/);
    expect(stripped).not.toMatch(/\brelaxed_/);
    expect(stripped).not.toMatch(/\bmemory\.grow\b/);
    expect(stripped).not.toMatch(/\(\s*import\b/);
    try {
      const dis = execFileSync('wasm-objdump', ['-d', join(wasmDir, 'waterfalls-kernel.wasm')], {
        encoding: 'utf8',
      });
      expect(dis).toMatch(/\b(?:v128|i32x4|i16x8|i64x2|f64x2|f32x4|i8x16)\b/);
      expect(dis).not.toMatch(/relaxed/);
      expect(dis).not.toMatch(/memory\.grow/);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  });
});
