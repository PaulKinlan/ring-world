// Pure-Node contract, differential parity, edge-case & Rule-9 budget tests for
// `packages/render/src/terrain/wasm.ts` and `select-kernel.wat` (`#1903`).
// Zero raw `performance.now()` calls and zero `wat2wasm` subprocess invocations.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { skyPresetById } from '../sky/presets.ts';
import {
  createSelectScratch,
  type SelectedTile,
  type SelectParams,
  selectTilesInto,
} from './select.ts';
import { TERRAIN_SELECT_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeTerrainSelectWasmBase64,
  getTerrainSelectWasmKernel,
  setTerrainSelectWasmFallbackForTesting,
  TERRAIN_SELECT_WASM_MAX_TILES,
  TERRAIN_SELECT_WASM_MEMORY_PAGES,
} from './wasm.ts';

const WASM_PATH = resolve(import.meta.dirname, './wasm/select-kernel.wasm');

function snapshotTiles(params: SelectParams, useFallback: boolean): SelectedTile[] {
  setTerrainSelectWasmFallbackForTesting(useFallback);
  const scratch = createSelectScratch(512);
  const count = selectTilesInto(params, scratch);
  const out: SelectedTile[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const s = scratch.tiles[i] as SelectedTile;
    out[i] = {
      key: { level: s.key.level, ts: s.key.ts, tu: s.key.tu },
      morph: s.morph,
      morphStart: s.morphStart,
      morphEnd: s.morphEnd,
      distanceM: s.distanceM,
      screenPx: s.screenPx,
      viewDot: s.viewDot ?? 1,
    };
  }
  return out;
}

function assertTilesMatch(wasmTiles: readonly SelectedTile[], tsTiles: readonly SelectedTile[]) {
  expect(wasmTiles.length).toBe(tsTiles.length);
  for (let i = 0; i < tsTiles.length; i++) {
    const w = wasmTiles[i] as SelectedTile;
    const t = tsTiles[i] as SelectedTile;
    expect(w.key).toEqual(t.key);
    expect(Math.abs(w.morph - t.morph)).toBeLessThanOrEqual(1e-10);
    expect(Math.abs(w.morphStart - t.morphStart)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(w.morphEnd - t.morphEnd)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(w.distanceM - t.distanceM)).toBeLessThanOrEqual(1e-8);
    expect(Math.abs(w.screenPx - t.screenPx)).toBeLessThanOrEqual(1e-8);
    expect(Math.abs((w.viewDot ?? 1) - (t.viewDot ?? 1))).toBeLessThanOrEqual(1e-10);
  }
}

describe('terrain CDLOD WAT/WASM selector kernel (#1903)', () => {
  beforeEach(() => {
    setTerrainSelectWasmFallbackForTesting(false);
  });

  afterEach(() => {
    setTerrainSelectWasmFallbackForTesting(false);
  });

  it('keeps committed .wasm <= 4,096 B, zero imports, and bit-identical to bytes.ts', () => {
    const diskBytes = new Uint8Array(readFileSync(WASM_PATH));
    const embeddedBytes = decodeTerrainSelectWasmBase64(TERRAIN_SELECT_WASM_B64);
    expect(Buffer.compare(diskBytes, embeddedBytes)).toBe(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(diskBytes.byteLength).toBeGreaterThan(256);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('memory');
    expect(exportNames).toContain('select_begin');
    expect(exportNames).toContain('select_resume');

    const kernel = getTerrainSelectWasmKernel();
    expect(kernel).not.toBeNull();
    expect(TERRAIN_SELECT_WASM_MEMORY_PAGES).toBe(3);
    expect(TERRAIN_SELECT_WASM_MAX_TILES).toBe(2048);
    if (kernel) {
      expect(kernel.memory.buffer.byteLength).toBe(TERRAIN_SELECT_WASM_MEMORY_PAGES * 65_536);
      expect(() => kernel.memory.grow(1)).toThrow(RangeError);
    }
  });

  it('matches TS fallback across rings, seam wrap, pitches, frustum modes & cap searches', () => {
    const greatRing = skyPresetById('tuned').spec;
    const smallRing = debugRing();
    const scratchBounds: [number, number] = [0, 0];

    const scenarios: SelectParams[] = [
      // Great ring high quality with LOD binary search cap
      {
        ring: greatRing,
        cam: { ts0: 1200, s: 14.2, u: 120, h: 180 },
        yaw: 0.32,
        pitch: -0.08,
        fovRad: 1.15,
        aspect: 16 / 9,
        viewportHeight: 1440,
        quality: 'high',
        refH: 20,
        frustumCull: true,
        maxTiles: 256,
      },
      // Tight cap falling through to DIST binary search + closest-tile sort
      {
        ring: greatRing,
        cam: { ts0: 1200, s: 14.2, u: 120, h: 8 },
        yaw: -0.5,
        pitch: -0.02,
        fovRad: 1.15,
        aspect: 16 / 9,
        viewportHeight: 1080,
        quality: 'high',
        refH: 0,
        frustumCull: true,
        maxTiles: 64,
      },
      // Seam wrap at C boundary + wide ring width clamp
      {
        ring: smallRing,
        cam: { ts0: Math.floor(smallRing.circumferenceM / 64) - 1, s: 63.5, u: -400, h: 90 },
        yaw: -2.4,
        pitch: -0.15,
        fovRad: 1.25,
        aspect: 16 / 10,
        viewportHeight: 1200,
        quality: 'low',
        refH: 0,
        frustumCull: true,
      },
      // Steep upward look (disables wedge planes when denom <= 1e-4) + per-tile height bounds
      {
        ring: smallRing,
        cam: { ts0: 100, s: 0, u: 0, h: 20 },
        yaw: 0,
        pitch: 0.85,
        fovRad: 1.2,
        aspect: 16 / 9,
        viewportHeight: 1080,
        quality: 'low',
        refH: 0,
        frustumCull: true,
        tileHeightBounds: (level, ts, tu) => {
          const tileTs0 = ts * (1 << level);
          if ((tileTs0 + tu) % 3 === 0) return null;
          scratchBounds[0] = -40;
          scratchBounds[1] = tileTs0 >= 100 ? 6000 : 200;
          return scratchBounds;
        },
      },
      // Explicit constant heightBoundsM + steep downward look
      {
        ring: greatRing,
        cam: { ts0: 500, s: 10, u: 250, h: 4500 },
        yaw: 1.9,
        pitch: -0.78,
        fovRad: 1.0,
        aspect: 16 / 9,
        viewportHeight: 1080,
        quality: 'high',
        refH: 0,
        frustumCull: true,
        heightBoundsM: [-250, 2200],
        maxTiles: 180,
      },
      // High-altitude small-cap unculled retention
      {
        ring: smallRing,
        cam: { ts0: 12, s: 24, u: 32, h: 12000 },
        yaw: 0.28,
        pitch: 0.04,
        fovRad: 1.15,
        aspect: 16 / 9,
        viewportHeight: 1080,
        quality: 'high',
        refH: 0,
        frustumCull: false,
        maxTiles: 16,
      },
      // Callback + maxTiles cap exercising bounds cache across binary search iterations
      {
        ring: greatRing,
        cam: { ts0: 2500, s: 31, u: -150, h: 35 },
        yaw: 0.45,
        pitch: -0.05,
        fovRad: 1.15,
        aspect: 16 / 9,
        viewportHeight: 1440,
        quality: 'high',
        refH: 5,
        frustumCull: true,
        maxTiles: 256,
        tileHeightBounds: (level, ts, tu) => {
          scratchBounds[0] = 0;
          scratchBounds[1] = ((ts * 31 + tu * 17 + level) & 1) === 0 ? 1500 : 250;
          return scratchBounds;
        },
      },
    ];

    for (const params of scenarios) {
      const wasmTiles = snapshotTiles(params, false);
      const tsTiles = snapshotTiles(params, true);
      expect(wasmTiles.length).toBeGreaterThan(0);
      assertTilesMatch(wasmTiles, tsTiles);
    }

    // Zero cap & non-finite guard checks
    const first = scenarios[0];
    expect(first).toBeDefined();
    if (first) {
      expect(snapshotTiles({ ...first, maxTiles: 0 }, false)).toEqual([]);
      assertTilesMatch(
        snapshotTiles(
          {
            ...first,
            fovRad: Number.NaN,
            viewportHeight: Number.NaN,
            refH: Number.NaN,
            maxDrawDistM: Number.POSITIVE_INFINITY,
          },
          false,
        ),
        snapshotTiles(
          {
            ...first,
            fovRad: Number.NaN,
            viewportHeight: Number.NaN,
            refH: Number.NaN,
            maxDrawDistM: Number.POSITIVE_INFINITY,
          },
          true,
        ),
      );
      expect(snapshotTiles({ ...first, yaw: Number.NaN }, false)).toEqual([]);
      expect(
        snapshotTiles({ ...first, cam: { ts0: 0, s: Number.NaN, u: 0, h: 100 } }, false),
      ).toEqual([]);
    }

    // `workerd` CSP fallback seam check
    setTerrainSelectWasmFallbackForTesting(true);
    expect(getTerrainSelectWasmKernel()).toBeNull();

    // Overflow (> 2048 tiles) triggers clean WASM status=2 fallback to TS without truncation
    const overflowParams: SelectParams = {
      ring: greatRing,
      cam: { ts0: 1200, s: 14.2, u: 120, h: 180 },
      yaw: 0.32,
      pitch: -0.08,
      fovRad: 1.15,
      aspect: 16 / 9,
      viewportHeight: 1440,
      quality: 'ultra',
      refH: 20,
      frustumCull: false,
      maxDrawDistM: 6_000_000,
      maxTiles: 4096,
    };
    const overflowWasm = snapshotTiles(overflowParams, false);
    const overflowTs = snapshotTiles(overflowParams, true);
    expect(overflowWasm.length).toBeGreaterThan(TERRAIN_SELECT_WASM_MAX_TILES);
    assertTilesMatch(overflowWasm, overflowTs);
  });

  it('stays comfortably within Rule-9 10x selectTilesInto budget for 1440p high great-ring view', async () => {
    const greatRing = skyPresetById('tuned').spec;
    const scratch = createSelectScratch(512);
    const params: SelectParams = {
      ring: greatRing,
      cam: { ts0: 1200, s: 14.2, u: 120, h: 180 },
      yaw: 0.32,
      pitch: -0.08,
      fovRad: 1.15,
      aspect: 16 / 9,
      viewportHeight: 1440,
      quality: 'high',
      refH: 20,
      frustumCull: true,
      maxTiles: 256,
    };

    // Real budget: <= 0.60 ms per frame for full capped CDLOD traversal; Rule-9 10x CI limit: 6.0 ms.
    const budgetMs = 0.6;
    const { normalisedMs, runnerFactor } = await measureBudget(
      () => {
        selectTilesInto(params, scratch);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    console.info(
      `[render-terrain-select-wasm] 1440p high max256 norm=${normalisedMs.toFixed(4)}ms (runnerFactor=${runnerFactor.toFixed(2)}, 10xLimit=${(budgetMs * 10).toFixed(2)}ms)`,
    );
    expect(normalisedMs).toBeLessThanOrEqual(budgetMs * 10);
  });
});
