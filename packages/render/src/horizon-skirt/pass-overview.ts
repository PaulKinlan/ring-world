// GPU overview albedo/height texture upload, mip generation, and 1x1 texel patch helpers.
import type { OverviewData } from '@arcward/core';
import {
  buildAlbedoMipLevels,
  type OverviewAlbedoMipLevel,
  type OverviewTexelPatch,
  overviewMipCount,
  prepareOverviewBand,
  writeOverviewTexelPatches,
} from '../sky/overview.ts';
import { GPU_TEX_BINDING, GPU_TEX_COPY_DST, safeDestroy } from './pass-shared.ts';

export interface SkirtOverviewState {
  albedoTex: GPUTexture | null;
  heightsTex: GPUTexture | null;
  albedoView: GPUTextureView | null;
  heightsView: GPUTextureView | null;
  albedoShadow: Uint8Array | null;
  albedoMips: readonly OverviewAlbedoMipLevel[];
  rowReady: Uint8Array | null;
  uploadedRows: number;
  overviewWidth: number;
  overviewHeight: number;
  sourceOverviewWidth: number;
  overviewMaxMip: number;
  ringKey: string | null;
  hasCompleteOverview: boolean;
  hasWater: boolean;
}

export function createSkirtOverviewState(): SkirtOverviewState {
  return {
    albedoTex: null,
    heightsTex: null,
    albedoView: null,
    heightsView: null,
    albedoShadow: null,
    albedoMips: [],
    rowReady: null,
    uploadedRows: 0,
    overviewWidth: 0,
    overviewHeight: 0,
    sourceOverviewWidth: 0,
    overviewMaxMip: 0,
    ringKey: null,
    hasCompleteOverview: false,
    hasWater: true,
  };
}

export function resetSkirtOverviewForRing(st: SkirtOverviewState): void {
  st.ringKey = null;
  st.hasCompleteOverview = false;
  st.hasWater = true;
  st.uploadedRows = 0;
  st.rowReady?.fill(0);
  st.albedoMips = [];
  st.sourceOverviewWidth = 0;
}

export function patchSkirtOverviewTexels(
  device: GPUDevice | null,
  destroyed: boolean,
  st: SkirtOverviewState,
  patches: readonly OverviewTexelPatch[],
): boolean {
  const albedoTex = st.albedoTex;
  const shadow = st.albedoShadow;
  if (
    !device ||
    destroyed ||
    !st.hasCompleteOverview ||
    !albedoTex ||
    !shadow ||
    !Array.isArray(patches) ||
    st.overviewWidth <= 0 ||
    st.overviewHeight <= 0 ||
    st.sourceOverviewWidth !== st.overviewWidth
  ) {
    return false;
  }
  if (patches.length === 0) return true;
  const expectedMips = overviewMipCount(st.overviewWidth, st.overviewHeight) - 1;
  if (st.albedoMips.length !== expectedMips) {
    st.albedoMips = buildAlbedoMipLevels(shadow, st.overviewWidth, st.overviewHeight);
  }
  writeOverviewTexelPatches(
    device.queue,
    albedoTex,
    shadow,
    st.albedoMips,
    st.overviewWidth,
    st.overviewHeight,
    patches,
  );
  return true;
}

/** Uploads an overview band; returns `{ resized, resetPrepared }` so caller invalidates cached bindings. */
export function uploadSkirtOverviewBand(
  device: GPUDevice | null,
  destroyed: boolean,
  st: SkirtOverviewState,
  data: OverviewData,
): { readonly resized: boolean; readonly resetPrepared: boolean } {
  if (!device || destroyed || !data) return { resized: false, resetPrepared: false };
  const band = prepareOverviewBand(data, device.limits?.maxTextureDimension2D ?? 8192);
  if (band.rowCount <= 0) return { resized: false, resetPrepared: false };

  let resetPrepared = false;
  if (st.ringKey !== null && st.ringKey !== data.ringKey) {
    st.hasCompleteOverview = false;
    st.hasWater = true;
    resetPrepared = true;
    st.uploadedRows = 0;
    st.rowReady?.fill(0);
    st.albedoMips = [];
    st.sourceOverviewWidth = 0;
  }
  st.ringKey = data.ringKey;

  const resized =
    !st.albedoTex ||
    !st.heightsTex ||
    st.overviewWidth !== band.width ||
    st.overviewHeight !== band.height;
  if (resized) {
    const mipCount = overviewMipCount(band.width, band.height);
    const nextAlbedoTex = device.createTexture({
      label: 'horizon-skirt overview albedo',
      size: { width: band.width, height: band.height },
      mipLevelCount: mipCount,
      format: 'rgba8unorm',
      usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
    });
    let nextHeightsTex: GPUTexture | undefined;
    let nextAlbedoView: GPUTextureView;
    let nextHeightsView: GPUTextureView;
    try {
      nextHeightsTex = device.createTexture({
        label: 'horizon-skirt overview heights',
        size: { width: band.width, height: band.height },
        format: 'r16float',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      nextAlbedoView = nextAlbedoTex.createView();
      nextHeightsView = nextHeightsTex.createView();
    } catch (err) {
      safeDestroy(nextHeightsTex);
      safeDestroy(nextAlbedoTex);
      throw err;
    }
    const prevAlbedo = st.albedoTex;
    const prevHeights = st.heightsTex;
    st.albedoTex = nextAlbedoTex;
    st.heightsTex = nextHeightsTex;
    st.albedoView = nextAlbedoView;
    st.heightsView = nextHeightsView;
    st.albedoShadow = new Uint8Array(band.width * band.height * 4);
    st.albedoMips = [];
    st.sourceOverviewWidth = 0;
    st.rowReady = new Uint8Array(band.height);
    st.uploadedRows = 0;
    st.hasCompleteOverview = false;
    st.hasWater = true;
    resetPrepared = true;
    st.overviewWidth = band.width;
    st.overviewHeight = band.height;
    st.overviewMaxMip = mipCount - 1;
    try {
      prevAlbedo?.destroy();
    } catch {
      // Ignore lost-device destroy errors on superseded textures.
    }
    try {
      prevHeights?.destroy();
    } catch {
      // Ignore lost-device destroy errors on superseded textures.
    }
  }

  const albedoTex = st.albedoTex;
  const heightsTex = st.heightsTex;
  const shadow = st.albedoShadow;
  const rowReady = st.rowReady;
  if (!albedoTex || !heightsTex || !shadow || !rowReady) {
    return { resized, resetPrepared };
  }

  device.queue.writeTexture(
    { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
    band.albedo as Uint8Array<ArrayBuffer>,
    { bytesPerRow: band.width * 4, rowsPerImage: band.rowCount },
    { width: band.width, height: band.rowCount },
  );
  device.queue.writeTexture(
    { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
    band.heightsF16 as Uint16Array<ArrayBuffer>,
    { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
    { width: band.width, height: band.rowCount },
  );
  shadow.set(band.albedo, band.rowStart * band.width * 4);

  const rowEnd = Math.min(band.height, band.rowStart + band.rowCount);
  for (let y = band.rowStart; y < rowEnd; y++) {
    if (rowReady[y] === 0) {
      rowReady[y] = 1;
      st.uploadedRows++;
    }
  }
  if (st.uploadedRows < band.height) return { resized, resetPrepared };

  const mips = buildAlbedoMipLevels(shadow, band.width, band.height);
  st.albedoMips = mips;
  st.sourceOverviewWidth = Number.isFinite(data.width) ? Math.floor(data.width) : band.width;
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
  st.hasWater = false;
  for (let i = 3; i < shadow.length; i += 4) {
    if ((shadow[i] ?? 0) > 0) {
      st.hasWater = true;
      break;
    }
  }
  st.hasCompleteOverview = true;
  return { resized, resetPrepared };
}

export function destroySkirtOverviewTextures(st: SkirtOverviewState): void {
  const albedoTex = st.albedoTex;
  const heightsTex = st.heightsTex;
  st.hasCompleteOverview = false;
  st.hasWater = true;
  st.uploadedRows = 0;
  st.ringKey = null;
  st.overviewWidth = 0;
  st.overviewHeight = 0;
  st.overviewMaxMip = 0;
  st.sourceOverviewWidth = 0;
  st.albedoTex = null;
  st.heightsTex = null;
  st.albedoView = null;
  st.heightsView = null;
  st.albedoShadow = null;
  st.albedoMips = [];
  st.rowReady = null;
  safeDestroy(albedoTex);
  safeDestroy(heightsTex);
}
