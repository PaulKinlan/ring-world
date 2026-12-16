// Transient offscreen readback capture (`captureOneShot`) with zero steady-state COPY_SRC overhead.
import type { RenderPass } from '@arcward/core';
import {
  alignedBytesPerRow,
  computeCaptureDimensions,
  DEFAULT_CAPTURE_MAX_DIM,
  unpackReadbackRows,
} from './capture.ts';
import { CanvasOutput, TextureOutput } from './output.ts';
import type { RendererState } from './renderer-shared.ts';

/**
 * Renders one unobstructed frame into a temporary `TextureOutput`, reads packed RGBA8 bytes back,
 * and restores the live output target.
 */
export async function runRendererCaptureOneShot(
  state: RendererState,
  opts: { scale?: 1 | 2; maxDim?: number },
  guard: ((passes: readonly RenderPass[]) => () => void) | undefined,
  whenPassesSettled: () => Promise<void>,
  addPostToneMapHook: (
    hook: (encoder: GPUCommandEncoder, view: GPUTextureView, texture: GPUTexture) => void,
  ) => () => void,
  renderFrame: (nowMs: number) => void,
): Promise<{ width: number; height: number; rgba: Uint8Array<ArrayBuffer> }> {
  const gpu = state.gpu;
  const initialOut = state.out;
  if (state.destroyed || !gpu || !initialOut) throw new Error('renderer is not ready');
  if (state.capturing) throw new Error('frame capture already in progress');
  if (initialOut.width <= 0 || initialOut.height <= 0) {
    throw new Error('renderer output has zero size');
  }
  const device = gpu.device;
  state.capturing = true;
  let tempOut: TextureOutput | null = null;
  let staging: GPUBuffer | null = null;
  let mapped = false;
  try {
    if (state.initPassesPromise || state.bootStages.hasPending) {
      await whenPassesSettled();
    }
    const prevOut = state.out;
    if (state.destroyed || state.gpu?.device !== device || !prevOut) {
      throw new Error('renderer destroyed during frame capture');
    }
    if (prevOut.width <= 0 || prevOut.height <= 0) {
      throw new Error('renderer output has zero size');
    }
    const baseW = prevOut.width;
    const baseH = prevOut.height;
    const target = computeCaptureDimensions(
      baseW,
      baseH,
      opts.scale ?? 1,
      opts.maxDim ?? DEFAULT_CAPTURE_MAX_DIM,
      device.limits.maxTextureDimension2D,
    );
    const resetHistory = guard || target.width !== baseW || target.height !== baseH;
    // Captures are always the standard picture (42, choice H3), whatever the canvas is.
    const captureFormat = prevOut instanceof CanvasOutput ? prevOut.standardFormat : prevOut.format;
    tempOut = new TextureOutput(device, target.width, target.height, captureFormat);
    let width = 0;
    let height = 0;
    let bytesPerRow = 0;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufMapRead = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
    const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
    const remove = addPostToneMapHook((encoder, _view, texture) => {
      width = texture.width;
      height = texture.height;
      bytesPerRow = alignedBytesPerRow(width);
      staging = device.createBuffer({
        label: 'postcard-readback',
        size: bytesPerRow * height,
        usage: bufCopyDst | bufMapRead,
      });
      encoder.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow }, { width, height });
    });
    let restore: (() => void) | undefined;
    try {
      restore = guard?.(state.passes);
      state.out = tempOut;
      if (resetHistory) state.pendingHistoryReset = true;
      renderFrame(performance.now());
    } finally {
      remove();
      if (state.out === tempOut) state.out = prevOut;
      if (resetHistory) state.pendingHistoryReset = true;
      restore?.();
    }
    const buf = staging as GPUBuffer | null;
    if (!buf || width <= 0 || height <= 0) throw new Error('capture frame did not execute');
    await buf.mapAsync(mapRead);
    mapped = true;
    if (state.destroyed || state.gpu?.device !== device) {
      throw new Error('renderer destroyed during frame capture');
    }
    const src = new Uint8Array(buf.getMappedRange());
    const rgba = unpackReadbackRows(
      src,
      width,
      height,
      bytesPerRow,
      captureFormat.startsWith('bgra'),
    );
    return { width, height, rgba };
  } finally {
    const buf = staging as GPUBuffer | null;
    if (buf) {
      if (mapped) {
        try {
          buf.unmap();
        } catch {
          // Buffer may already be unmapped or destroyed on device loss.
        }
      }
      try {
        buf.destroy();
      } catch {
        // Ignore cleanup errors on lost device.
      }
    }
    try {
      tempOut?.destroy();
    } catch {
      // Ignore cleanup errors on lost device.
    }
    state.capturing = false;
  }
}
