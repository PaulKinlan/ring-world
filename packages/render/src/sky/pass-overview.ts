// Overview albedo (mipmapped rgba8unorm) + heights (r16float) texture upload, patching, and 2-frame retirement.
import type { OverviewData } from '@arcward/core';
import {
  buildAlbedoMipLevels,
  type OverviewAlbedoMipLevel,
  type OverviewTexelPatch,
  overviewMipCount,
  prepareOverviewBand,
  writeOverviewTexelPatches,
} from './overview.ts';
import { GPU_TEX_BINDING, GPU_TEX_COPY_DST, safeDestroy } from './pass-shared.ts';

interface SkyOverviewState {
  albedoTex: GPUTexture | null;
  heightsTex: GPUTexture | null;
  albedoView: GPUTextureView | null;
  heightsView: GPUTextureView | null;
  overviewWidth: number;
  overviewHeight: number;
  overviewMaxMip: number;
  sourceOverviewWidth: number;
  albedoShadow: Uint8Array | null;
  albedoMips: readonly OverviewAlbedoMipLevel[];
  readonly retireTexPrev: GPUTexture[];
  readonly retireTexNow: GPUTexture[];
}

export function createSkyOverviewState(): SkyOverviewState {
  return {
    albedoTex: null,
    heightsTex: null,
    albedoView: null,
    heightsView: null,
    overviewWidth: 0,
    overviewHeight: 0,
    overviewMaxMip: 0,
    sourceOverviewWidth: 0,
    albedoShadow: null,
    albedoMips: [],
    retireTexPrev: [],
    retireTexNow: [],
  };
}

export function flushRetiredSkyTextures(overview: SkyOverviewState): void {
  for (let i = 0; i < overview.retireTexPrev.length; i++) {
    safeDestroy(overview.retireTexPrev[i]);
  }
  overview.retireTexPrev.length = 0;
  for (let i = 0; i < overview.retireTexNow.length; i++) {
    const tex = overview.retireTexNow[i];
    if (tex) overview.retireTexPrev.push(tex);
  }
  overview.retireTexNow.length = 0;
}

export function uploadSkyOverviewData(
  overview: SkyOverviewState,
  device: GPUDevice | null,
  data: OverviewData,
  onResized: () => void,
): boolean {
  if (!device) return false;
  const maxDim = device.limits.maxTextureDimension2D;
  const band = prepareOverviewBand(data, maxDim);
  if (band.rowCount <= 0) return false;

  const resized =
    !overview.albedoTex ||
    !overview.heightsTex ||
    overview.overviewWidth !== band.width ||
    overview.overviewHeight !== band.height;

  if (resized) {
    const mips = overviewMipCount(band.width, band.height);
    const nextAlbedoTex = device.createTexture({
      label: 'sky overview albedo',
      size: { width: band.width, height: band.height },
      mipLevelCount: mips,
      format: 'rgba8unorm',
      usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
    });
    let nextHeightsTex: GPUTexture | undefined;
    let nextAlbedoView: GPUTextureView;
    let nextHeightsView: GPUTextureView;
    let nextShadow: Uint8Array;
    try {
      nextHeightsTex = device.createTexture({
        label: 'sky overview heights',
        size: { width: band.width, height: band.height },
        format: 'r16float',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      nextAlbedoView = nextAlbedoTex.createView();
      nextHeightsView = nextHeightsTex.createView();
      nextShadow = new Uint8Array(band.width * band.height * 4);
    } catch (err) {
      safeDestroy(nextHeightsTex);
      safeDestroy(nextAlbedoTex);
      throw err;
    }
    const prevAlbedo = overview.albedoTex;
    const prevHeights = overview.heightsTex;
    overview.albedoTex = nextAlbedoTex;
    overview.heightsTex = nextHeightsTex;
    overview.albedoView = nextAlbedoView;
    overview.heightsView = nextHeightsView;
    overview.overviewWidth = band.width;
    overview.overviewHeight = band.height;
    overview.overviewMaxMip = mips - 1;
    overview.albedoShadow = nextShadow;
    // Force bind group rebuild next encode and defer destruction across 2 frames so an in-flight
    // encoder referencing the previous overview textures remains valid.
    onResized();
    if (prevAlbedo) overview.retireTexNow.push(prevAlbedo);
    if (prevHeights) overview.retireTexNow.push(prevHeights);
  }

  const albedoTex = overview.albedoTex;
  const heightsTex = overview.heightsTex;
  const shadow = overview.albedoShadow;
  if (!albedoTex || !heightsTex || !shadow) return false;

  // Upload mip 0 for this row band and mirror into CPU shadow for mip regeneration.
  device.queue.writeTexture(
    { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
    band.albedo as Uint8Array<ArrayBuffer>,
    { bytesPerRow: band.width * 4, rowsPerImage: band.rowCount },
    { width: band.width, height: band.rowCount },
  );
  shadow.set(band.albedo, band.rowStart * band.width * 4);

  // Regenerate mip chain for shimmer-free hairline arch sampling.
  const mips = buildAlbedoMipLevels(shadow, band.width, band.height);
  overview.albedoMips = mips;
  overview.sourceOverviewWidth = Number.isFinite(data.width) ? Math.floor(data.width) : band.width;
  for (let i = 0; i < mips.length; i++) {
    const m = mips[i];
    if (!m) continue;
    device.queue.writeTexture(
      { texture: albedoTex, mipLevel: i + 1 },
      m.data as Uint8Array<ArrayBuffer>,
      { bytesPerRow: m.width * 4, rowsPerImage: m.height },
      { width: m.width, height: m.height },
    );
  }

  // Upload heights row band as filterable r16float.
  device.queue.writeTexture(
    { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
    band.heightsF16 as Uint16Array<ArrayBuffer>,
    { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
    { width: band.width, height: band.rowCount },
  );
  return true;
}

export function patchSkyOverview(
  overview: SkyOverviewState,
  device: GPUDevice | null,
  patches: readonly OverviewTexelPatch[],
): boolean {
  const albedoTex = overview.albedoTex;
  const shadow = overview.albedoShadow;
  if (
    !device ||
    !albedoTex ||
    !shadow ||
    !Array.isArray(patches) ||
    overview.overviewWidth <= 0 ||
    overview.overviewHeight <= 0 ||
    overview.sourceOverviewWidth !== overview.overviewWidth
  ) {
    return false;
  }
  if (patches.length === 0) return true;
  const expectedMips = overviewMipCount(overview.overviewWidth, overview.overviewHeight) - 1;
  if (overview.albedoMips.length !== expectedMips) {
    overview.albedoMips = buildAlbedoMipLevels(
      shadow,
      overview.overviewWidth,
      overview.overviewHeight,
    );
  }
  writeOverviewTexelPatches(
    device.queue,
    albedoTex,
    shadow,
    overview.albedoMips,
    overview.overviewWidth,
    overview.overviewHeight,
    patches,
  );
  return true;
}

export function destroySkyOverviewResources(overview: SkyOverviewState): void {
  const albedoTex = overview.albedoTex;
  const heightsTex = overview.heightsTex;
  overview.albedoTex = null;
  overview.heightsTex = null;
  overview.albedoView = null;
  overview.heightsView = null;
  overview.overviewWidth = 0;
  overview.overviewHeight = 0;
  overview.overviewMaxMip = 0;
  overview.sourceOverviewWidth = 0;
  overview.albedoShadow = null;
  overview.albedoMips = [];
  for (let i = 0; i < overview.retireTexPrev.length; i++) safeDestroy(overview.retireTexPrev[i]);
  overview.retireTexPrev.length = 0;
  for (let i = 0; i < overview.retireTexNow.length; i++) safeDestroy(overview.retireTexNow[i]);
  overview.retireTexNow.length = 0;
  safeDestroy(albedoTex);
  safeDestroy(heightsTex);
}
