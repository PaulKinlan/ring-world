// Verification suite for versioned organic smooth-terrain v2 (Wave 45-A, #5876):
// - 0-ULP WASM v128 SIMD vs pure-TS reference parity across presets, levels, wrap seams, & terracing
// - Exact 0.0 (Object.is) seam parity on all 4 tile borders (d = 0, 1, 2) + materials + wrap seam
// - Bit-exact preservation of v1 when terrainVersion !== 2
// - Bounded WASM module size (<= 4,096 B) and bounded linear memory (maxPages = 4)
// - Organic smoothness metrics & incremental tile cost vs v1
import {
  childKeys,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tilesAround,
  WATER_KIND_IDS,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { evalBuilderRowTerms, ringContext } from '../context/ring-context.ts';
import { baseHeightAt, heightAt, materialAt, omittedOctaveBound } from './layers.ts';
import { generateRingV1Tile, generateTile, generateTileTs } from './tile.ts';
import { prepareTileAxesV2Ts } from './tile-base-v2-talus-ts.ts';
import { fillTileBaseHeightsV2Ts } from './tile-base-v2-ts.ts';
import {
  evalV2OctaveEnvelope,
  resolveTerrainVersion,
  SMOOTH_RIDGE_K,
  V2_GRID_SAMPLES,
  V2_TALUS_SLOPE,
  V2_WARP_STRENGTH,
} from './v2.ts';
import {
  fillTileBaseHeightsV2Wasm,
  getTerrainV2KernelWasmBytes,
  isTerrainV2WasmAvailable,
} from './wasm/v2-runtime.ts';

function hIndex(col: number, row: number): number {
  return row * TILE_HEIGHT_SAMPLES + col;
}

function mIndex(col: number, row: number): number {
  return row * TILE_MATERIAL_SAMPLES + col;
}

function readWasmMemoryLimits(bytes: Uint8Array): { minPages: number; maxPages: number | null } {
  const readUleb = (posRef: { p: number }): number => {
    let val = 0;
    let shift = 0;
    while (posRef.p < bytes.length) {
      const b = bytes[posRef.p++] ?? 0;
      val |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return val >>> 0;
      shift += 7;
    }
    return val >>> 0;
  };
  const pos = { p: 8 };
  while (pos.p < bytes.length) {
    const id = bytes[pos.p++] ?? 0;
    const len = readUleb(pos);
    const end = pos.p + len;
    if (id === 5) {
      const count = readUleb(pos);
      if (count < 1) break;
      const flags = bytes[pos.p++] ?? 0;
      const minPages = readUleb(pos);
      const maxPages = (flags & 1) === 1 ? readUleb(pos) : null;
      return { minPages, maxPages };
    }
    pos.p = end;
  }
  throw new Error('WASM memory section missing');
}

function assertTilesBitExact(a: TileData, b: TileData, label: string): void {
  expect(a.ringKey, `${label}: ringKey`).toBe(b.ringKey);
  expect(Object.is(a.minH, b.minH), `${label}: minH ${a.minH} vs ${b.minH}`).toBe(true);
  expect(Object.is(a.maxH, b.maxH), `${label}: maxH ${a.maxH} vs ${b.maxH}`).toBe(true);

  const aBits = new Int32Array(a.heights.buffer, a.heights.byteOffset, a.heights.length);
  const bBits = new Int32Array(b.heights.buffer, b.heights.byteOffset, b.heights.length);
  for (let i = 0; i < aBits.length; i++) {
    if (aBits[i] !== bBits[i]) {
      expect(
        aBits[i],
        `${label}: heights[${i}] ${a.heights[i]} (0x${((aBits[i] ?? 0) >>> 0).toString(16)}) vs ${b.heights[i]} (0x${((bBits[i] ?? 0) >>> 0).toString(16)})`,
      ).toBe(bBits[i]);
    }
  }
  expect(a.material, `${label}: material`).toEqual(b.material);
  expect(a.waterKind, `${label}: waterKind`).toEqual(b.waterKind);
  expect(a.waterFlow, `${label}: waterFlow`).toEqual(b.waterFlow);
  if (a.waterSurface || b.waterSurface) {
    expect(a.waterSurface?.length).toBe(b.waterSurface?.length);
    const aw = a.waterSurface ?? [];
    const bw = b.waterSurface ?? [];
    for (let i = 0; i < aw.length; i++) {
      expect(Object.is(aw[i], bw[i]), `${label}: waterSurface[${i}]`).toBe(true);
    }
  }
}

function assertEastWestSeamExact(west: TileData, east: TileData, label: string): void {
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    for (let d = 0; d < 3; d++) {
      const a = west.heights[hIndex(TILE_QUADS + d, row)] as number;
      const b = east.heights[hIndex(d, row)] as number;
      expect(Object.is(a, b), `${label} E/W row=${row} d=${d}: ${a} vs ${b}`).toBe(true);
    }
  }
  for (let row = 0; row < TILE_MATERIAL_SAMPLES; row++) {
    expect(west.material[mIndex(TILE_QUADS, row)], `${label} E/W material row=${row}`).toBe(
      east.material[mIndex(0, row)],
    );
  }
}

function assertSouthNorthSeamExact(south: TileData, north: TileData, label: string): void {
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    for (let d = 0; d < 3; d++) {
      const a = south.heights[hIndex(col, TILE_QUADS + d)] as number;
      const b = north.heights[hIndex(col, d)] as number;
      expect(Object.is(a, b), `${label} S/N col=${col} d=${d}: ${a} vs ${b}`).toBe(true);
    }
  }
  for (let col = 0; col < TILE_MATERIAL_SAMPLES; col++) {
    expect(south.material[mIndex(col, TILE_QUADS)], `${label} S/N material col=${col}`).toBe(
      north.material[mIndex(col, 0)],
    );
  }
}

function makeV2Ctx(name: string, presetKey: 'great' | 'small' | 'tuned' | 'orbital') {
  const { spec } = ringSpecFromName(name, presets[presetKey]);
  return ringContext({ ...spec, terrainVersion: 2 });
}

describe('terrain v2 organic smooth generator (#5876)', () => {
  it('bounds WASM binary <= 4,096 B and declares bounded maxPages = 4 (#6678)', () => {
    expect(isTerrainV2WasmAvailable()).toBe(true);
    const bytes = getTerrainV2KernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    const limits = readWasmMemoryLimits(bytes);
    expect(limits.minPages).toBe(4);
    expect(limits.maxPages).toBe(4);
    const greatCtx = ringContext({
      ...ringSpecFromName('v2-great-wasm', presets.great).spec,
      terrainVersion: 2,
    });
    const midTs0 = Math.floor(greatCtx.tilesAround0 * 0.25);
    expect(fillTileBaseHeightsV2Wasm(greatCtx, midTs0, 4 * 64, 1, 8)).not.toBeNull();
  });

  it('resolves version 1 for legacy/omitted specs and version 2 for terrainVersion:2 or ring-v2', () => {
    const { spec } = ringSpecFromName('v2-resolve', presets.small);
    expect(resolveTerrainVersion(ringContext(spec))).toBe(1);
    expect(resolveTerrainVersion(ringContext({ ...spec, terrainVersion: 1 }))).toBe(1);
    expect(resolveTerrainVersion(ringContext({ ...spec, terrainVersion: 2 }))).toBe(2);
    expect(resolveTerrainVersion(ringContext({ ...spec, generator: 'ring-v2' }))).toBe(2);
    expect(SMOOTH_RIDGE_K).toBeGreaterThan(0);
    expect(V2_WARP_STRENGTH).toBeGreaterThan(0);
    expect(V2_TALUS_SLOPE).toBeGreaterThan(0);
    expect(evalV2OctaveEnvelope(-1)).toBeCloseTo(0.25, 12);
    expect(evalV2OctaveEnvelope(1)).toBeCloseTo(1.15, 12);
  });

  it('preserves v1 generateTile bit-for-bit identically when terrainVersion !== 2', () => {
    const { spec } = ringSpecFromName('v1-preserve', presets.small);
    const ctxDefault = ringContext(spec);
    const ctxExplicitV1 = ringContext({ ...spec, terrainVersion: 1 });
    const count0 = tilesAround(0, spec.circumferenceM);
    for (const key of [
      { level: 0, ts: 0, tu: 0 },
      { level: 0, ts: count0 - 1, tu: 4 },
      { level: 4, ts: 3, tu: -1 },
      { level: 12, ts: 0, tu: 0 },
    ] satisfies TileKey[]) {
      assertTilesBitExact(
        generateTile(ctxDefault, key),
        generateRingV1Tile(ctxDefault, key),
        `default-v1 L${key.level}`,
      );
      assertTilesBitExact(
        generateTile(ctxExplicitV1, key),
        generateRingV1Tile(ctxExplicitV1, key),
        `explicit-v1 L${key.level}`,
      );
    }
  });

  it('matches WASM v128 SIMD and pure-TS reference 0-ULP bit-for-bit across presets & levels', () => {
    for (const preset of ['great', 'small', 'tuned', 'orbital'] as const) {
      const ctx = makeV2Ctx(`v2-parity-${preset}`, preset);
      const count0 = tilesAround(0, ctx.spec.circumferenceM);
      const count6 = tilesAround(6, ctx.spec.circumferenceM);
      const keys: TileKey[] = [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: count0 - 1, tu: 0 },
        { level: 0, ts: Math.floor(count0 / 3), tu: -8 },
        { level: 0, ts: Math.floor(count0 / 2), tu: Math.floor(ctx.halfWidthM / 64) - 2 },
        { level: 2, ts: 5, tu: 1 },
        { level: 6, ts: count6 - 1, tu: 0 },
        { level: 9, ts: 1, tu: 0 },
        { level: TILE_LEVELS - 1, ts: 0, tu: 0 },
      ];
      for (const key of keys) {
        const wasmTile = generateTile(ctx, key);
        const tsTile = generateTileTs(ctx, key);
        assertTilesBitExact(wasmTile, tsTile, `${preset} L${key.level} (${key.ts},${key.tu})`);
      }
    }
  });

  it('produces exact 0.0 (Object.is) seam overlap across all 4 borders including wrap seam', () => {
    for (const preset of ['small', 'tuned', 'great'] as const) {
      const ctx = makeV2Ctx(`v2-seams-${preset}`, preset);
      for (const level of [0, 3, 6, 10]) {
        const count = tilesAround(level, ctx.spec.circumferenceM);
        const tsMid = Math.floor(count / 5);
        const c = generateTile(ctx, { level, ts: tsMid, tu: 1 });
        const e = generateTile(ctx, { level, ts: tsMid + 1, tu: 1 });
        const n = generateTile(ctx, { level, ts: tsMid, tu: 2 });
        const wrapWest = generateTile(ctx, { level, ts: count - 1, tu: -1 });
        const wrapEast = generateTile(ctx, { level, ts: 0, tu: -1 });

        assertEastWestSeamExact(c, e, `${preset} L${level} mid`);
        assertSouthNorthSeamExact(c, n, `${preset} L${level} S/N`);
        assertEastWestSeamExact(wrapWest, wrapEast, `${preset} L${level} wrap`);
      }
    }
  });

  it('maintains pointwise query consistency and omittedOctaveBound for v2', () => {
    const ctx = makeV2Ctx('v2-pointwise', 'small');
    const ts0 = 123;
    const h = heightAt(ctx, ts0, 17.5, 420);
    const bh = baseHeightAt(ctx, ts0, 17.5, 420);
    const mat = materialAt(ctx, ts0, 17.5, 420);
    expect(Number.isFinite(h)).toBe(true);
    expect(Number.isFinite(bh)).toBe(true);
    expect(mat).toBeGreaterThanOrEqual(0);
    expect(omittedOctaveBound(ctx, 4, 0)).toBeGreaterThan(0);
  });

  it('reduces crest curvature spikes vs v1 and talus-softens steep slopes vs raw v2', () => {
    const { spec } = ringSpecFromName('v2-smoothness', presets.tuned);
    const ctxV1 = ringContext({ ...spec, terrainVersion: 1 });
    const ctxV2 = ringContext({ ...spec, terrainVersion: 2 });

    let maxLapV1 = 0;
    let maxLapV2 = 0;
    let maxSlopeRawV2 = 0;
    let maxSlopeV2 = 0;
    const rawGrid = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);

    for (let ts = 0; ts < 16; ts++) {
      const tileTs = ts * 7;
      const t1 = generateTile(ctxV1, { level: 0, ts: tileTs, tu: 2 });
      const t2 = generateTile(ctxV2, { level: 0, ts: tileTs, tu: 2 });
      for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
        const u = 2 * TILE_QUADS + (row - 1);
        for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
          rawGrid[row * TILE_HEIGHT_SAMPLES + col] = Math.fround(
            baseHeightAt(ctxV2, tileTs, col - 1, u),
          );
        }
      }
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        for (let col = 1; col < TILE_HEIGHT_SAMPLES - 1; col++) {
          const i = hIndex(col, row);
          const at = (arr: Float32Array, idx: number): number => arr[idx] ?? 0;
          const sRaw = Math.hypot(
            Math.abs((at(rawGrid, i + 1) - at(rawGrid, i - 1)) * 0.5),
            Math.abs(
              (at(rawGrid, i + TILE_HEIGHT_SAMPLES) - at(rawGrid, i - TILE_HEIGHT_SAMPLES)) * 0.5,
            ),
          );
          if (sRaw > maxSlopeRawV2) maxSlopeRawV2 = sRaw;

          const s2 = Math.hypot(
            Math.abs((at(t2.heights, i + 1) - at(t2.heights, i - 1)) * 0.5),
            Math.abs(
              (at(t2.heights, i + TILE_HEIGHT_SAMPLES) - at(t2.heights, i - TILE_HEIGHT_SAMPLES)) *
                0.5,
            ),
          );
          if (s2 > maxSlopeV2) maxSlopeV2 = s2;

          const lap1 = Math.abs(
            (at(t1.heights, i - 1) +
              at(t1.heights, i + 1) +
              at(t1.heights, i - TILE_HEIGHT_SAMPLES) +
              at(t1.heights, i + TILE_HEIGHT_SAMPLES)) *
              0.25 -
              at(t1.heights, i),
          );
          const lap2 = Math.abs(
            (at(t2.heights, i - 1) +
              at(t2.heights, i + 1) +
              at(t2.heights, i - TILE_HEIGHT_SAMPLES) +
              at(t2.heights, i + TILE_HEIGHT_SAMPLES)) *
              0.25 -
              at(t2.heights, i),
          );
          if (lap1 > maxLapV1) maxLapV1 = lap1;
          if (lap2 > maxLapV2) maxLapV2 = lap2;
        }
      }
    }

    expect(maxLapV2).toBeLessThan(maxLapV1);
    expect(maxSlopeV2).toBeLessThan(maxSlopeRawV2);
  });

  it('stays within 10x of the 0.15 ms incremental L0 tile cost budget over v1 (measureBudget, Rule 9)', async () => {
    const { spec } = ringSpecFromName('v2-perf', presets.small);
    const ctxV1 = ringContext({ ...spec, terrainVersion: 1 });
    const ctxV2 = ringContext({ ...spec, terrainVersion: 2 });
    let sink = 0;

    for (let i = 0; i < 64; i++) {
      sink += generateTile(ctxV1, { level: 0, ts: i, tu: 0 }).minH;
      sink += generateTile(ctxV2, { level: 0, ts: i, tu: 0 }).minH;
    }

    const batch = 200;
    const m1 = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          sink += generateTile(ctxV1, { level: 0, ts: (i * 13) % 4096, tu: (i % 5) - 2 }).maxH;
        }
      },
      { rounds: 9, warmups: 2, pauseMs: 0 },
    );
    const m2 = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          sink += generateTile(ctxV2, { level: 0, ts: (i * 13) % 4096, tu: (i % 5) - 2 }).maxH;
        }
      },
      { rounds: 9, warmups: 2, pauseMs: 0 },
    );

    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: 0.15 ms incremental L0 tile cost over v1 (held in `pnpm bench`).
    // AGENTS.md Rule 9: wall-clock unit tests assert at 10x the real budget to avoid false failures under load.
    const realBudgetMs = 0.15;
    const rule9CeilingMs = realBudgetMs * 10;
    const sharedFactor = (m1.runnerFactor + m2.runnerFactor) * 0.5;
    const deltaRawMs = (m2.ms - m1.ms) / batch;
    const deltaNormMs = deltaRawMs / sharedFactor;
    const measured = `delta norm=${deltaNormMs.toFixed(4)}ms (raw=${deltaRawMs.toFixed(4)}ms, factor=${sharedFactor.toFixed(2)}, v1=${(m1.ms / batch).toFixed(4)}ms, v2=${(m2.ms / batch).toFixed(4)}ms, realBudget=${realBudgetMs}ms, rule9Ceiling=${rule9CeilingMs}ms)`;
    console.info(`[terrain-v2] ${measured}`);
    expect(deltaNormMs, measured).toBeLessThan(rule9CeilingMs);
  });

  it('skips sub-texel gatherRegion on v2 L12 while preserving sea water, seams, L0..L11 carving, and v1 L12 parity (#6561)', () => {
    const l12 = TILE_LEVELS - 1;
    const step12 = 1 << l12;
    for (const preset of ['small', 'bishop', 'orbital', 'tuned', 'great'] as const) {
      const ctxV2 = ringContext({
        ...ringSpecFromName('amber-hollow', presets[preset]).spec,
        terrainVersion: 2,
      });
      const count12 = tilesAround(l12, ctxV2.spec.circumferenceM);
      const key: TileKey = { level: l12, ts: 0, tu: 0 };
      const tile = generateTile(ctxV2, key);
      const tsTile = generateTileTs(ctxV2, key);
      assertTilesBitExact(tile, tsTile, `${preset} v2 L12 wasm vs ts`);

      // Heights match uncarved v2 base heights (no province/fine gatherRegion ran) and sea water stays exact.
      const baseH = fillTileBaseHeightsV2Wasm(ctxV2, 0, 0, step12, 0);
      expect(baseH).not.toBeNull();
      if (baseH) {
        let seaCount = 0;
        for (let i = 0; i < tile.heights.length; i++) {
          expect(Object.is(tile.heights[i], Math.fround(baseH[i] as number))).toBe(true);
        }
        for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
          for (let vx = 0; vx < TILE_MATERIAL_SAMPLES; vx++) {
            const b = baseH[hIndex(vx + 1, vy + 1)] as number;
            const m = mIndex(vx, vy);
            const wk = tile.waterKind?.[m] ?? WATER_KIND_IDS.none;
            if (b < ctxV2.waterLevelM) {
              seaCount++;
              expect(wk).toBe(WATER_KIND_IDS.sea);
              expect(tile.waterSurface?.[m]).toBe(ctxV2.waterLevelM);
            } else {
              expect(wk).toBe(WATER_KIND_IDS.none);
            }
          }
        }
        if (seaCount === 0) expect(tile.waterKind).toBeUndefined();
      }

      // Same-level E/W, S/N, and ts=0 wrap seams remain exact Object.is.
      const east = generateTile(ctxV2, { level: l12, ts: 1 % count12, tu: 0 });
      const north = generateTile(ctxV2, { level: l12, ts: 0, tu: 1 });
      const wrapWest = generateTile(ctxV2, { level: l12, ts: count12 - 1, tu: 0 });
      assertEastWestSeamExact(tile, east, `${preset} v2 L12 E/W`);
      assertSouthNorthSeamExact(tile, north, `${preset} v2 L12 S/N`);
      assertEastWestSeamExact(wrapWest, tile, `${preset} v2 L12 wrap`);

      // Coincident vertices stay within omittedOctaveBound(L12 -> L11).
      const bound = omittedOctaveBound(ctxV2, l12, l12 - 1);
      const children = childKeys(key).map((ck) => generateTile(ctxV2, ck));
      for (let vy = 0; vy <= TILE_QUADS; vy++) {
        const cr = vy < TILE_QUADS / 2 ? 0 : 1;
        const cy = vy < TILE_QUADS / 2 ? vy * 2 : (vy - TILE_QUADS / 2) * 2;
        for (let vx = 0; vx <= TILE_QUADS; vx++) {
          const cc = vx < TILE_QUADS / 2 ? 0 : 1;
          const cx = vx < TILE_QUADS / 2 ? vx * 2 : (vx - TILE_QUADS / 2) * 2;
          const child = children[cr * 2 + cc] as TileData;
          const diff = Math.abs(
            (child.heights[hIndex(cx + 1, cy + 1)] as number) -
              (tile.heights[hIndex(vx + 1, vy + 1)] as number),
          );
          expect(diff, `${preset} v2 L12->L11 (${vx},${vy})`).toBeLessThanOrEqual(bound + 2e-3);
        }
      }
    }

    // L11 on v2 and L12 on v1 still perform full water carving (unchanged).
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const smallV2 = ringContext({ ...smallSpec, terrainVersion: 2 });
    const l11V2 = generateTile(smallV2, { level: 11, ts: 0, tu: 0 });
    const l11HasInland =
      l11V2.waterKind?.some(
        (k) =>
          k === WATER_KIND_IDS.lake || k === WATER_KIND_IDS.river || k === WATER_KIND_IDS.stream,
      ) ?? false;
    expect(l11HasInland).toBe(true);

    const smallV1 = ringContext(smallSpec);
    const l12V1 = generateTile(smallV1, { level: l12, ts: 0, tu: 0 });
    assertTilesBitExact(l12V1, generateRingV1Tile(smallV1, { level: l12, ts: 0, tu: 0 }), 'v1 L12');
    const l12V1HasInland =
      l12V1.waterKind?.some((k) => k === WATER_KIND_IDS.lake || k === WATER_KIND_IDS.river) ??
      false;
    expect(l12V1HasInland).toBe(true);
  });

  it('matches 0-ULP across quad-junction blends, terraced boundaries, octaveEnd=1..12, and batched builder axes (#6678)', () => {
    const greatCtx = ringContext({
      ...ringSpecFromSeed(0x2026_5637n, 'great', presets.great).spec,
      terrainVersion: 2,
    });
    const smallCtx = ringContext({
      ...ringSpecFromSeed(0x2026_5638n, 'small', presets.small).spec,
      terrainVersion: 2,
    });
    const tunedCtx = ringContext({
      ...ringSpecFromName('amber-hollow', presets.tuned).spec,
      terrainVersion: 2,
    });

    // Bench quad-junction (small L4 ts=12, tu=0) & uniform terraced (great L0 midTs0, tu=4) across octaveEnd 0, 1, 2, 8, 12.
    const midTs0 = Math.floor(greatCtx.tilesAround0 * 0.25);
    for (const [label, ctx, baseTs0, baseTuVert, step] of [
      ['great-uniform-terraced', greatCtx, midTs0, 4 * TILE_QUADS, 1],
      ['small-quad-junction', smallCtx, 12 * 16, 0, 16],
      ['tuned-multi-cell-wrap', tunedCtx, tunedCtx.tilesAround0 - 512, -TILE_QUADS, 1024],
    ] as const) {
      for (const oct of [0, 1, 2, 8, 12]) {
        const w = fillTileBaseHeightsV2Wasm(ctx, baseTs0, baseTuVert, step, oct);
        const t = fillTileBaseHeightsV2Ts(ctx, baseTs0, baseTuVert, step, oct);
        expect(w, `${label} oct=${oct} wasm`).not.toBeNull();
        expect(t, `${label} oct=${oct} ts`).not.toBeNull();
        if (w && t) {
          for (let i = 0; i < w.length; i++) {
            expect(Object.is(w[i], t[i]), `${label} oct=${oct} idx=${i}`).toBe(true);
          }
        }
      }
    }

    // Diverse ring sweep (hits terraced blends, ridged/non-ridged, and rim boundaries).
    const c0T = tilesAround(0, tunedCtx.spec.circumferenceM);
    for (let k = 0; k < 20; k++) {
      const key: TileKey = { level: 0, ts: Math.floor((c0T / 20) * k), tu: (k % 5) - 2 };
      assertTilesBitExact(
        generateTile(tunedCtx, key),
        generateTileTs(tunedCtx, key),
        `tuned-sweep-${k}`,
      );
    }

    // Batched dcosBatch builder axes match scalar evalBuilderRowTerms bit-for-bit including non-finite params.
    const g = V2_GRID_SAMPLES;
    const colSN = new Float64Array(g);
    const colXB = new Float64Array(g);
    const colXL = new Float64Array(g);
    const rowYB = new Float64Array(g);
    const rowBands = new Float64Array(g);
    const rowRim = new Float64Array(g);
    const rowYL = new Float64Array(g);
    const rowYP = new Float64Array(g);
    const refOut = { yB: 0, bands: 0 };
    expect(
      prepareTileAxesV2Ts(
        greatCtx,
        midTs0,
        4 * TILE_QUADS,
        1,
        colSN,
        colXB,
        colXL,
        rowYB,
        rowBands,
        rowRim,
        rowYL,
        rowYP,
      ),
    ).toBe(true);
    for (let r = 0; r < g; r++) {
      const uNorm = (4 * TILE_QUADS + (r - 3)) * greatCtx.invHalfWidthM;
      evalBuilderRowTerms(
        greatCtx.builderSkew,
        greatCtx.builderBandPhase,
        greatCtx.builderBandAmp,
        uNorm,
        refOut,
      );
      expect(Object.is(rowYB[r], refOut.yB), `rowYB[${r}]`).toBe(true);
      expect(Object.is(rowBands[r], refOut.bands), `rowBands[${r}]`).toBe(true);
    }

    // Non-finite builder params fall back cleanly to 0 without NaN contamination.
    const nanBuilderCtx = { ...smallCtx, builderBandPhase: Number.NaN };
    expect(
      prepareTileAxesV2Ts(
        nanBuilderCtx,
        0,
        0,
        1,
        colSN,
        colXB,
        colXL,
        rowYB,
        rowBands,
        rowRim,
        rowYL,
        rowYP,
      ),
    ).toBe(true);
    for (let r = 0; r < g; r++) {
      expect(rowYB[r]).toBe(0);
      expect(rowBands[r]).toBe(0);
    }

    // Invalid inputs rejected cleanly by both WASM and TS paths.
    for (const [ts0, tuV, step, oct] of [
      [0, 0, 1, -1],
      [0, 0, 1, 13],
      [0, 0, 0, 8],
      [Number.NaN, 0, 1, 8],
      [0, 1e9, 1, 8],
    ] as const) {
      expect(fillTileBaseHeightsV2Wasm(smallCtx, ts0, tuV, step, oct)).toBeNull();
      expect(fillTileBaseHeightsV2Ts(smallCtx, ts0, tuV, step, oct)).toBeNull();
    }
  });
});
