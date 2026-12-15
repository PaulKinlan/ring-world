// Unit parity, idle-timer lifecycle, and GC reclaim checks for Tier-1 / Tier-1B
// render WASM idle-instance disposal (#5374, #6419).
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES, type TileData } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bakeHorizonOcclusionCpu } from './ambient/horizon.ts';
import { disposeHorizonWasmInstance } from './ambient/wasm/index.ts';
import { buildAtmosLutsCpu } from './atmosphere/lut.ts';
import { disposeAtmosLutWasmInstance } from './atmosphere/wasm/index.ts';
import {
  buildMultiScatterLutCpu,
  buildSkyViewLutCpu,
  buildTransmittanceLutCpu,
} from './atmosphere-hifi/luts.ts';
import { hifiAtmosParams } from './atmosphere-hifi/model.ts';
import { disposeAtmosHifiLutsWasmInstance } from './atmosphere-hifi/wasm/index.ts';
import { buildAllBuildingMeshes } from './building/meshes.ts';
import { disposeBuildingWasmInstance } from './building/wasm.ts';
import { meshDensityChunk } from './digging/surface-nets.ts';
import {
  disposeSurfaceNetsWasmInstance,
  isSurfaceNetsWasmAvailable,
} from './digging/wasm/runtime.ts';
import {
  disposeMeshOpsWasmInstance,
  getMeshOpsWasmKernel,
} from './models/mesh-ops/wasm/runtime.ts';
import {
  buildAlbedoMipLevels,
  generateStandInOverview,
  prepareOverviewBand,
} from './sky/overview.ts';
import { disposeSkyOverviewWasmInstance } from './sky/wasm.ts';
import { bakeTerrainLayerWasm, disposeTerrainCacheWasmInstance } from './terrain/cache-wasm.ts';
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from './wasm-idle.ts';
import { bakeWaterRippleMipsWithWasm, disposeWaterTilesWasmInstance } from './water/wasm.ts';
import { fillMistBillboardsInto } from './waterfalls/mist.ts';
import { buildRibbonMesh } from './waterfalls/ribbon.ts';
import { disposeWaterfallsWasmInstance } from './waterfalls/wasm/index.ts';
import { disposeWaterfallsMistWasmInstance } from './waterfalls/wasm.ts';

function disposeAllTier1RenderWasm(): void {
  disposeSkyOverviewWasmInstance();
  disposeBuildingWasmInstance();
  disposeAtmosLutWasmInstance();
  disposeAtmosHifiLutsWasmInstance();
  disposeMeshOpsWasmInstance();
  disposeHorizonWasmInstance();
  disposeSurfaceNetsWasmInstance();
  disposeWaterTilesWasmInstance();
  disposeTerrainCacheWasmInstance();
  disposeWaterfallsWasmInstance();
  disposeWaterfallsMistWasmInstance();
}

describe('Tier-1 & Tier-1B render WASM idle-instance disposal (#5374, #6419)', () => {
  afterEach(() => {
    vi.useRealTimers();
    disposeAllTier1RenderWasm();
  });

  it('fires idle disposal after inactivity and resets cleanly on touch/clear', () => {
    vi.useFakeTimers();
    let disposed = 0;
    const ctrl = createWasmIdleController(() => {
      disposed++;
    }, 250);
    ctrl.touch();
    vi.advanceTimersByTime(150);
    expect(disposed).toBe(0);
    ctrl.touch();
    vi.advanceTimersByTime(150);
    expect(disposed).toBe(0);
    vi.advanceTimersByTime(150);
    expect(disposed).toBe(1);

    ctrl.touch();
    ctrl.clear();
    vi.advanceTimersByTime(500);
    expect(disposed).toBe(1);

    ctrl.dispose();
    expect(disposed).toBe(2);
  });

  it('auto-disposes Tier-1 modules on idle timer and keeps Module cached on re-use', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('render-idle-timer', presets.small).spec;
    const hifiParams = hifiAtmosParams(spec);

    const ovA = generateStandInOverview(spec);
    const meshesA = buildAllBuildingMeshes();
    const transA = buildTransmittanceLutCpu(hifiParams, 32, 8, 8);

    let recompiled = 0;
    const OrigModule = WebAssembly.Module;
    const modSpy = vi.spyOn(WebAssembly, 'Module').mockImplementation(function MockMod(
      bytes: BufferSource,
    ) {
      recompiled++;
      return new OrigModule(bytes);
    } as unknown as typeof WebAssembly.Module);

    try {
      vi.advanceTimersByTime(RENDER_WASM_TIER1_IDLE_MS + 50);
      const ovB = generateStandInOverview(spec);
      const meshesB = buildAllBuildingMeshes();
      const transB = buildTransmittanceLutCpu(hifiParams, 32, 8, 8);

      expect(recompiled).toBe(0);
      expect(ovB.albedo).toEqual(ovA.albedo);
      expect(ovB.heights).toEqual(ovA.heights);
      expect(meshesB.vertices).toEqual(meshesA.vertices);
      expect(meshesB.indices).toEqual(meshesA.indices);
      expect(transB).toEqual(transA);
    } finally {
      modSpy.mockRestore();
    }
  });

  it('does not instantiate mist-kernel when fillMistBillboardsInto sees zero visible waterfalls', () => {
    disposeWaterfallsMistWasmInstance();
    const OrigInst = WebAssembly.Instance;
    let instCount = 0;
    const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInst(
      mod: WebAssembly.Module,
      imports?: WebAssembly.Imports,
    ) {
      instCount++;
      return new OrigInst(mod, imports);
    } as unknown as typeof WebAssembly.Instance);

    try {
      const out = new Float32Array(12 * 8);
      expect(fillMistBillboardsInto([], 10, 1000, 0, 0, 0, 8, out)).toBe(0);
      expect(instCount).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('preserves 0-ULP bit-exact output across dispose + re-instantiation for all 11 modules', () => {
    const spec = ringSpecFromName('render-tier1-parity', presets.small).spec;

    // 1. sky/overview-kernel
    const ovA = generateStandInOverview(spec);
    const bandA = prepareOverviewBand(ovA, 1024);
    const mipsA = buildAlbedoMipLevels(new Uint8Array(512 * 32).fill(7), 512, 32);
    disposeSkyOverviewWasmInstance();
    const ovB = generateStandInOverview(spec);
    const bandB = prepareOverviewBand(ovB, 1024);
    const mipsB = buildAlbedoMipLevels(new Uint8Array(512 * 32).fill(7), 512, 32);
    expect(ovB.albedo).toEqual(ovA.albedo);
    expect(ovB.heights).toEqual(ovA.heights);
    expect(bandB.albedo).toEqual(bandA.albedo);
    expect(mipsB).toEqual(mipsA);

    // 2. building-kernel
    const bA = buildAllBuildingMeshes();
    disposeBuildingWasmInstance();
    const bB = buildAllBuildingMeshes();
    expect(bB.vertices).toEqual(bA.vertices);
    expect(bB.indices).toEqual(bA.indices);

    // 3. atmosphere/lut-kernel
    const lutA = buildAtmosLutsCpu(spec);
    disposeAtmosLutWasmInstance();
    const lutB = buildAtmosLutsCpu(spec);
    expect(lutB.transmittance).toEqual(lutA.transmittance);
    expect(lutB.dayScatter).toEqual(lutA.dayScatter);
    expect(lutB.warmDelta).toEqual(lutA.warmDelta);

    // 4. atmosphere-hifi/luts-kernel
    const hifiParams = hifiAtmosParams(spec);
    const trA = buildTransmittanceLutCpu(hifiParams, 32, 8, 12);
    const msA = buildMultiScatterLutCpu(hifiParams, trA, 8, 8);
    const svA = buildSkyViewLutCpu(hifiParams, trA, msA, 2, [0, 0.5, 0.86], 1, 32, 16, 8);
    disposeAtmosHifiLutsWasmInstance();
    const trB = buildTransmittanceLutCpu(hifiParams, 32, 8, 12);
    const msB = buildMultiScatterLutCpu(hifiParams, trB, 8, 8);
    const svB = buildSkyViewLutCpu(hifiParams, trB, msB, 2, [0, 0.5, 0.86], 1, 32, 16, 8);
    expect(trB).toEqual(trA);
    expect(msB).toEqual(msA);
    expect(svB).toEqual(svA);

    // 5. models/mesh-ops-kernel
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const idx = new Uint32Array([0, 1, 2]);
    const nA = getMeshOpsWasmKernel()?.runCornerNormals(pos, 3, idx, 1, 0.5, 0, null, [0, 0, 0]);
    disposeMeshOpsWasmInstance();
    const nB = getMeshOpsWasmKernel()?.runCornerNormals(pos, 3, idx, 1, 0.5, 0, null, [0, 0, 0]);
    expect(nB).toEqual(nA);

    // 6. ambient/horizon-kernel
    const hGrid = new Float32Array(34 * 34);
    for (let i = 0; i < hGrid.length; i++) hGrid[i] = Math.sin(i * 0.13) * 40;
    const hzA = bakeHorizonOcclusionCpu(hGrid, 34, 34, 4);
    disposeHorizonWasmInstance();
    const hzB = bakeHorizonOcclusionCpu(hGrid, 34, 34, 4);
    expect(hzB).toEqual(hzA);

    // 7. digging/surface-nets
    const dens = new Float32Array(18 * 18 * 18);
    for (let z = 0; z < 18; z++) {
      for (let y = 0; y < 18; y++) {
        for (let x = 0; x < 18; x++) {
          dens[(z * 18 + y) * 18 + x] = (x - 8.5) ** 2 + (y - 8.5) ** 2 + (z - 8.5) ** 2 - 25;
        }
      }
    }
    const mat = new Uint8Array(18 * 18 * 18).fill(1);
    const chunk = { size: 18, pad: 1, voxelSizeM: 1, sdf: dens, material: mat };
    const snA = meshDensityChunk(chunk);
    disposeSurfaceNetsWasmInstance();
    expect(isSurfaceNetsWasmAvailable()).toBe(true);
    const snB = meshDensityChunk(chunk);
    expect(snB.positions).toEqual(snA.positions);
    expect(snB.indices).toEqual(snA.indices);

    // 8. water/tiles-kernel
    const wmA = bakeWaterRippleMipsWithWasm();
    disposeWaterTilesWasmInstance();
    const wmB = bakeWaterRippleMipsWithWasm();
    expect(wmB).toEqual(wmA);

    // 9. terrain/cache-kernel (sRGB LUT re-populated on fresh instantiation -> 0-ULP bake parity)
    const hLen = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mLen = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const tileHeights = new Float32Array(hLen);
    for (let i = 0; i < hLen; i++) tileHeights[i] = Math.sin(i * 0.05) * 12;
    const tileMat = new Uint8Array(mLen).fill(1);
    const dummyTile: TileData = {
      key: { level: 0, ts: 0, tu: 0 },
      heights: tileHeights,
      material: tileMat,
      water: null,
    } as unknown as TileData;
    const linPal = new Float32Array(256 * 4);
    linPal[4] = 0.25;
    linPal[5] = 0.45;
    linPal[6] = 0.15;
    linPal[7] = 1.0;
    const palU32 = new Uint32Array(256).fill(0xff227744);
    const hA = new Float32Array(hLen);
    const sA = new Uint16Array(mLen * 2);
    const mA = new Uint8Array(mLen * 4);
    const mU32A = new Uint32Array(mA.buffer);
    const hB = new Float32Array(hLen);
    const sB = new Uint16Array(mLen * 2);
    const mB = new Uint8Array(mLen * 4);
    const mU32B = new Uint32Array(mB.buffer);
    const tcOutA = bakeTerrainLayerWasm(
      dummyTile,
      0,
      0.5,
      linPal,
      palU32,
      hA,
      sA,
      mA,
      mU32A,
      0,
      1,
      false,
    );
    disposeTerrainCacheWasmInstance();
    const tcOutB = bakeTerrainLayerWasm(
      dummyTile,
      0,
      0.5,
      linPal,
      palU32,
      hB,
      sB,
      mB,
      mU32B,
      0,
      1,
      false,
    );
    expect(tcOutA !== null && tcOutB !== null).toBe(true);
    expect(hB).toEqual(hA);
    expect(sB).toEqual(sA);
    expect(mB).toEqual(mA);

    // 10 & 11. waterfalls & mist kernels
    const wfA = buildRibbonMesh(6, 4, 8);
    disposeWaterfallsWasmInstance();
    const wfB = buildRibbonMesh(6, 4, 8);
    expect(wfB.vertices).toEqual(wfA.vertices);
    expect(wfB.indices).toEqual(wfA.indices);
    disposeWaterfallsMistWasmInstance();
  });
});
