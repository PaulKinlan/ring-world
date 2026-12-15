// Parity, hygiene, adversarial 3+ overlap, and measureBudget benchmark tests for the
// batch 67x67 tile water-carve WAT/WASM kernels (`tile-gully-lake-kernel.wat` + `tile-seg-kernel.wat`).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUDGETS,
  floorMod,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  WATER_KIND_IDS,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { generateTile } from '../../../terrain/tile.ts';
import { provinceIdAt } from '../../network/province.ts';
import { type ProvinceCarve, provinceCarve, SEG_RIVER } from '../prepare.ts';
import { carveInSet, createCarveSet, emptyWaterInfo } from '../valley.ts';
import {
  carveTileGridWasm,
  disposeTileCarveWasmInstances,
  getTileCarveWasmMemoryBytesForTest,
  getTileGullyLakeKernelWasmBytes,
  getTileSegKernelWasmBytes,
  hasTileCarveWasmRuntime,
  setForceTileCarveTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

function assertTileBitExact(label: string, actual: TileData, expected: TileData): void {
  expect(Object.is(actual.minH, expected.minH), `${label} minH`).toBe(true);
  expect(Object.is(actual.maxH, expected.maxH), `${label} maxH`).toBe(true);

  const ha = new Uint32Array(
    actual.heights.buffer,
    actual.heights.byteOffset,
    actual.heights.length,
  );
  const hb = new Uint32Array(
    expected.heights.buffer,
    expected.heights.byteOffset,
    expected.heights.length,
  );
  for (let i = 0; i < ha.length; i++) {
    if (ha[i] !== hb[i]) {
      throw new Error(
        `${label} height bit mismatch at ${i}: wasm=${actual.heights[i]} vs ref=${expected.heights[i]}`,
      );
    }
  }
  for (let i = 0; i < actual.material.length; i++) {
    if (actual.material[i] !== expected.material[i]) {
      throw new Error(
        `${label} material mismatch at ${i}: wasm=${actual.material[i]} vs ref=${expected.material[i]}`,
      );
    }
  }

  const hasWa = actual.waterKind !== undefined;
  const hasWb = expected.waterKind !== undefined;
  expect(hasWa, `${label} anyWater`).toBe(hasWb);
  if (hasWa && hasWb && actual.waterKind && expected.waterKind) {
    const sa = actual.waterSurface as Float32Array;
    const sb = expected.waterSurface as Float32Array;
    const fa = actual.waterFlow as Int8Array;
    const fb = expected.waterFlow as Int8Array;
    for (let i = 0; i < actual.waterKind.length; i++) {
      if (actual.waterKind[i] !== expected.waterKind[i]) {
        throw new Error(
          `${label} waterKind mismatch at ${i}: wasm=${actual.waterKind[i]} vs ref=${expected.waterKind[i]}`,
        );
      }
      const va = sa[i] as number;
      const vb = sb[i] as number;
      const nanA = Number.isNaN(va);
      const nanB = Number.isNaN(vb);
      if (nanA !== nanB || (!nanA && !Object.is(va, vb))) {
        throw new Error(`${label} waterSurface mismatch at ${i}: wasm=${va} vs ref=${vb}`);
      }
      if (fa[2 * i] !== fb[2 * i] || fa[2 * i + 1] !== fb[2 * i + 1]) {
        throw new Error(
          `${label} waterFlow mismatch at ${i}: wasm=(${fa[2 * i]},${fa[2 * i + 1]}) vs ref=(${fb[2 * i]},${fb[2 * i + 1]})`,
        );
      }
    }
  }
}

describe('worldgen tile water-carve WAT/WASM kernels', () => {
  afterEach(() => {
    setForceTileCarveTsFallback(false);
    vi.useRealTimers();
  });

  it('ships valid <= 4,096 B zero-import wasm binaries matching bytes.ts on disk', () => {
    expect(hasTileCarveWasmRuntime()).toBe(true);
    const pairs = [
      ['tile-gully-lake-kernel.wasm', getTileGullyLakeKernelWasmBytes()],
      ['tile-seg-kernel.wasm', getTileSegKernelWasmBytes()],
    ] as const;
    for (const [filename, embedded] of pairs) {
      const disk = new Uint8Array(readFileSync(join(wasmDir, filename)));
      expect(embedded.byteLength, `${filename} byte budget`).toBeLessThanOrEqual(
        MAX_SYNC_WASM_BYTES,
      );
      expect(Buffer.compare(disk, embedded), `${filename} matches bytes.ts`).toBe(0);
      expect(WebAssembly.validate(embedded), `${filename} validates`).toBe(true);
      const mod = new WebAssembly.Module(embedded);
      expect(WebAssembly.Module.imports(mod), `${filename} zero imports`).toEqual([]);
    }
    const glWat = readFileSync(join(wasmDir, 'tile-gully-lake-kernel.wat'), 'utf8');
    expect(glWat).toContain('(memory (export "mem") 4 4)');
    expect(glWat).toContain('f64x2.');
    expect(glWat).toContain('f32x4.');
    expect(glWat).toContain('i64x2.');
    expect(glWat).toContain('v128.');
    expect(glWat).not.toContain('.relaxed_');
    const segWat = readFileSync(join(wasmDir, 'tile-seg-kernel.wat'), 'utf8');
    expect(segWat).toContain('f64x2.');
    expect(segWat).toContain('v128.');
  });

  it('disposes WASM linear memory on idle and re-instantiates with 0-ULP parity', () => {
    vi.useFakeTimers();
    disposeTileCarveWasmInstances();
    expect(getTileCarveWasmMemoryBytesForTest()).toBe(0);

    expect(hasTileCarveWasmRuntime()).toBe(true);
    // 4 static pages (gully-lake) + 9 static pages (seg) = 13 pages = 851,968 B.
    expect(getTileCarveWasmMemoryBytesForTest()).toBe(13 * 65_536);

    vi.advanceTimersByTime(1000);
    expect(getTileCarveWasmMemoryBytesForTest()).toBe(0);

    const { spec } = ringSpecFromName('tile-carve-idle-small', presets.small);
    const ctx = ringContext(spec);
    const key: TileKey = { level: 0, ts: 0, tu: 0 };
    const wasmTile = generateTile(ctx, key);
    expect(getTileCarveWasmMemoryBytesForTest()).toBe(13 * 65_536);

    setForceTileCarveTsFallback(true);
    const refTile = generateTile(ctx, key);
    setForceTileCarveTsFallback(false);
    assertTileBitExact('idle-rehydrate', wasmTile, refTile);

    vi.advanceTimersByTime(1000);
    expect(getTileCarveWasmMemoryBytesForTest()).toBe(0);
  });

  it('matches JS carveInSet bit-for-bit across all 5 ring classes, rivers, lakes, wraps, rims, and LODs', () => {
    let checked = 0;
    let sawRiver = 0;
    let sawLake = 0;

    for (const presetName of ['small', 'bishop', 'orbital', 'tuned', 'great'] as const) {
      const { spec } = ringSpecFromName(`tile-carve-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const keys: Array<{ label: string; key: TileKey }> = [];

      // Wrap seam, rim wall, and interior across fine, mid, and coarse LODs.
      for (const level of [0, 2, 4, 12] as const) {
        const step = 1 << level;
        const count = Math.floor(ctx.tilesAround0 / step);
        const rimTu = Math.floor(ctx.halfWidthM / (64 * step));
        keys.push({ label: `${presetName} L${level} wrap0`, key: { level, ts: 0, tu: 0 } });
        keys.push({
          label: `${presetName} L${level} wrapEnd`,
          key: { level, ts: count - 1, tu: 0 },
        });
        keys.push({
          label: `${presetName} L${level} rim+`,
          key: { level, ts: Math.floor(count / 3), tu: rimTu },
        });
      }

      // Targeted river & lake tiles from real province networks.
      const provIds = new Set<number>();
      for (let s = 0; s < 2; s++) {
        const ts0 = Math.floor((ctx.tilesAround0 * (s + 0.17)) / 2);
        provIds.add(provinceIdAt(ctx, ts0, 0, (s === 0 ? -1 : 1) * ctx.halfWidthM * 0.2));
      }
      for (const pid of provIds) {
        const p = provinceCarve(ctx, pid);
        if (p.count > 0) {
          for (const frac of [0, 0.5]) {
            const k = Math.min(p.count - 1, Math.floor(p.count * frac));
            const sAbs = floorMod(
              p.originS + ((p.ax[k] as number) + (p.bx[k] as number)) * 0.5,
              ctx.spec.circumferenceM,
            );
            const u = p.originU + ((p.ay[k] as number) + (p.by[k] as number)) * 0.5;
            const ts0 = Math.floor(sAbs / 64);
            const tu0 = Math.floor(u / 64);
            keys.push({
              label: `${presetName} river L0 #${k}`,
              key: { level: 0, ts: ts0, tu: tu0 },
            });
            keys.push({
              label: `${presetName} river L4 #${k}`,
              key: { level: 4, ts: ts0 >> 4, tu: tu0 >> 4 },
            });
          }
        }
        if (p.lakeLevel.length > 0) {
          for (let cell = 0; cell < p.lakeIndex.length; cell++) {
            if (p.lakeIndex[cell] !== 0xffff) {
              const ci = cell % p.nx;
              const cj = Math.floor(cell / p.nx);
              const sAbs = floorMod(p.originS + (ci + 0.5) * p.cellM, ctx.spec.circumferenceM);
              const u = p.originU + (cj + 0.5) * p.cellM;
              const ts0 = Math.floor(sAbs / 64);
              const tu0 = Math.floor(u / 64);
              keys.push({
                label: `${presetName} lake L0 #${cell}`,
                key: { level: 0, ts: ts0, tu: tu0 },
              });
              keys.push({
                label: `${presetName} lake shore L0 #${cell}`,
                key: { level: 0, ts: ts0 + Math.floor(p.cellM / 128), tu: tu0 },
              });
              break;
            }
          }
        }
      }

      for (const { label, key } of keys) {
        setForceTileCarveTsFallback(false);
        const wasmTile = generateTile(ctx, key);
        setForceTileCarveTsFallback(true);
        const refTile = generateTile(ctx, key);
        setForceTileCarveTsFallback(false);
        assertTileBitExact(label, wasmTile, refTile);
        checked++;
        if (wasmTile.waterKind) {
          for (let i = 0; i < wasmTile.waterKind.length; i++) {
            const wk = wasmTile.waterKind[i] as number;
            if (wk === WATER_KIND_IDS.river || wk === WATER_KIND_IDS.stream) {
              sawRiver++;
              break;
            }
          }
          for (let i = 0; i < wasmTile.waterKind.length; i++) {
            if (wasmTile.waterKind[i] === WATER_KIND_IDS.lake) {
              sawLake++;
              break;
            }
          }
        }
      }
    }

    expect(checked).toBeGreaterThanOrEqual(60);
    expect(sawRiver).toBeGreaterThan(0);
    expect(sawLake).toBeGreaterThan(0);
  });

  it('preserves 0-ULP parity on adversarial 3+ overlapping non-trivial bank-damping confluences and guards invalid inputs', () => {
    const { spec } = ringSpecFromName('tile-carve-synth', presets.small);
    const ctx = ringContext(spec);

    // 3 overlapping parallel river segments with hw = 6 m placed so their 3 m damping bands
    // (`0 < damp < 1`) and raised banks (`raise > 0` above base = 10 m) overlap simultaneously,
    // exercising the FLAG_OVERFLOW tie-breaker path in finalizeFull.
    const synth: ProvinceCarve = {
      provinceId: 1,
      originS: 0,
      originU: -64,
      cellM: 512,
      nx: 1,
      ny: 1,
      spanS: 512,
      count: 3,
      ax: new Float64Array([0, 0, 0]),
      ay: new Float64Array([90, 97, 104]),
      bx: new Float64Array([100, 100, 100]),
      by: new Float64Array([90, 97, 104]),
      sa: new Float64Array([15, 16, 17]),
      sb: new Float64Array([14, 15, 16]),
      ha: new Float64Array([6, 6, 6]),
      hb: new Float64Array([6, 6, 6]),
      da: new Float64Array([3, 3, 3]),
      db: new Float64Array([3, 3, 3]),
      va: new Float64Array([1.2, 1.4, 1.6]),
      vb: new Float64Array([1.0, 1.2, 1.4]),
      valley: new Float64Array([60, 60, 60]),
      m1: new Float64Array([0.5, -0.4, 0.3]),
      m2: new Float64Array([0.2, 0.1, -0.2]),
      reach: new Float64Array([80, 80, 80]),
      flags: new Uint8Array([SEG_RIVER, SEG_RIVER, SEG_RIVER]),
      bucketStart: new Int32Array([0, 3]),
      bucketItems: new Int32Array([0, 1, 2]),
      lakeIndex: new Uint16Array([0xffff]),
      lakeLevel: new Float64Array(0),
      lakeDepth: new Float64Array(0),
      lakeDry: new Uint8Array(0),
      lakeNear: new Uint8Array([0]),
      gullyDir: new Uint8Array([255]),
    };

    const set = createCarveSet();
    set.ctx = ctx;
    set.provinces.push(synth);

    const colSAbs = new Float64Array(TILE_HEIGHT_SAMPLES);
    for (let c = 0; c < TILE_HEIGHT_SAMPLES; c++) colSAbs[c] = c;
    const baseH = new Float64Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    baseH.fill(10);

    const wasmHeights = new Float32Array(baseH.length);
    const res = carveTileGridWasm(ctx, set, colSAbs, 0, 1, baseH, false, wasmHeights);
    expect(res).not.toBeNull();
    if (!res) return;

    const refHeights = new Float32Array(baseH.length);
    const refKind = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    const refSurf = new Float32Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    refSurf.fill(Number.NaN);
    const info = emptyWaterInfo();
    let refMin = Number.POSITIVE_INFINITY;
    let refMax = Number.NEGATIVE_INFINITY;
    for (let r = 0; r < TILE_HEIGHT_SAMPLES; r++) {
      const u = r - 1;
      const intRow = r >= 1 && r <= TILE_MATERIAL_SAMPLES;
      for (let c = 0; c < TILE_HEIGHT_SAMPLES; c++) {
        const idx = r * TILE_HEIGHT_SAMPLES + c;
        const interior = intRow && c >= 1 && c <= TILE_MATERIAL_SAMPLES;
        const h = carveInSet(
          set,
          colSAbs[c] as number,
          u,
          baseH[idx] as number,
          false,
          interior ? info : null,
        );
        const hf = Math.fround(h);
        refHeights[idx] = hf;
        if (hf < refMin) refMin = hf;
        if (hf > refMax) refMax = hf;
        if (interior && info.kind !== WATER_KIND_IDS.none) {
          const m = (r - 1) * TILE_MATERIAL_SAMPLES + (c - 1);
          refKind[m] = info.kind;
          refSurf[m] = info.surfaceM;
        }
      }
    }

    expect(Object.is(res.minH, refMin)).toBe(true);
    expect(Object.is(res.maxH, refMax)).toBe(true);
    const ha = new Uint32Array(wasmHeights.buffer);
    const hb = new Uint32Array(refHeights.buffer);
    for (let i = 0; i < ha.length; i++) {
      expect(ha[i], `overlap height idx=${i}`).toBe(hb[i]);
    }
    expect(res.anyWater).toBe(true);
    expect(res.waterKind).toEqual(refKind);

    // Invalid inputs return null cleanly without throwing.
    expect(
      carveTileGridWasm(ctx, createCarveSet(), colSAbs, 0, 1, baseH, false, wasmHeights),
    ).toBeNull();
    expect(carveTileGridWasm(ctx, set, colSAbs, 0, 0, baseH, false, wasmHeights)).toBeNull();
    expect(
      carveTileGridWasm(ctx, set, colSAbs, 0, Number.NaN, baseH, false, wasmHeights),
    ).toBeNull();

    // Boundary odd-tail test: single-column segment right at c0 = c1 = 66, r0 = r1 = 66 (idx = 4488).
    const tailProv: ProvinceCarve = {
      ...synth,
      count: 1,
      ax: new Float64Array([66]),
      ay: new Float64Array([129]),
      bx: new Float64Array([66]),
      by: new Float64Array([130]),
      sa: new Float64Array([2]),
      sb: new Float64Array([2]),
      ha: new Float64Array([6]),
      hb: new Float64Array([6]),
      da: new Float64Array([4]),
      db: new Float64Array([4]),
      va: new Float64Array([2]),
      vb: new Float64Array([2]),
      valley: new Float64Array([16]),
      m1: new Float64Array([0]),
      m2: new Float64Array([0]),
      reach: new Float64Array([0.5]),
      flags: new Uint8Array([SEG_RIVER]),
      bucketStart: new Int32Array([0, 1]),
      bucketItems: new Int32Array([0]),
    };
    const tailSet = createCarveSet();
    tailSet.ctx = ctx;
    tailSet.provinces.push(tailProv);
    baseH.fill(20);
    const tailRes = carveTileGridWasm(ctx, tailSet, colSAbs, 0, 1, baseH, false, wasmHeights);
    expect(tailRes).not.toBeNull();
    const tailInfo = emptyWaterInfo();
    const tailRef = carveInSet(tailSet, colSAbs[66] as number, 65, 20, false, tailInfo);
    expect(wasmHeights[4488]).toBe(Math.fround(tailRef));
  });

  it('accelerates generateTile across small and great rings well within Rule-9 budget via measureBudget', async () => {
    for (const presetName of ['small', 'great'] as const) {
      const { spec } = ringSpecFromName(`bench-carve-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const tsMid = Math.floor(ctx.tilesAround0 / 3);
      const pid = provinceIdAt(ctx, tsMid, 0, ctx.halfWidthM * 0.15);
      const p = provinceCarve(ctx, pid);
      const sAbs =
        p.count > 0
          ? floorMod(
              p.originS + ((p.ax[0] as number) + (p.bx[0] as number)) * 0.5,
              ctx.spec.circumferenceM,
            )
          : tsMid * 64;
      const u =
        p.count > 0
          ? p.originU + ((p.ay[0] as number) + (p.by[0] as number)) * 0.5
          : ctx.halfWidthM * 0.15;
      const riverL0: TileKey = { level: 0, ts: Math.floor(sAbs / 64), tu: Math.floor(u / 64) };
      const l12Key: TileKey = { level: 12, ts: Math.floor(tsMid / 4096), tu: 0 };

      let sink = 0;
      // Warm province / sublattice caches before timing.
      sink += generateTile(ctx, riverL0).minH;
      sink += generateTile(ctx, l12Key).minH;

      setForceTileCarveTsFallback(false);
      const wasmL0 = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) sink += generateTile(ctx, riverL0).maxH;
        },
        { rounds: 5, warmups: 1 },
      );
      setForceTileCarveTsFallback(true);
      const priorL0 = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) sink += generateTile(ctx, riverL0).maxH;
        },
        { rounds: 5, warmups: 1 },
      );
      setForceTileCarveTsFallback(false);

      const wasmL12 = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) sink += generateTile(ctx, l12Key).maxH;
        },
        { rounds: 5, warmups: 1 },
      );
      setForceTileCarveTsFallback(true);
      const priorL12 = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) sink += generateTile(ctx, l12Key).maxH;
        },
        { rounds: 5, warmups: 1 },
      );
      setForceTileCarveTsFallback(false);

      const w0 = wasmL0.ms / 6;
      const p0 = priorL0.ms / 6;
      const w12 = wasmL12.ms / 6;
      const p12 = priorL12.ms / 6;
      console.log(
        `[worldgen-tile-carve-wasm] ${presetName}: L0 river=${w0.toFixed(3)}ms vs prior=${p0.toFixed(3)}ms (${(p0 / w0).toFixed(2)}x, norm=${(wasmL0.normalisedMs / 6).toFixed(3)}ms) | L12=${w12.toFixed(3)}ms vs prior=${p12.toFixed(3)}ms (${(p12 / w12).toFixed(2)}x, factor=${wasmL0.runnerFactor.toFixed(2)})`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      expect(wasmL0.normalisedMs / 6).toBeLessThan(BUDGETS.tileGenMs * 10);
      expect(wasmL12.normalisedMs / 6).toBeLessThan(BUDGETS.tileGenMs * 10);
    }
  });
});
