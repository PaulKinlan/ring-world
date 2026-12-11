// Worker-safe WebGPU texture uploader for HTML-in-canvas world screens (#4897, design 44).
// Zero DOM access: runs identically inside the Render Worker or on the main thread.
import type { WorldScreenTransferFrame } from './types.ts';

interface ExperimentalGpuQueue extends GPUQueue {
  drawElementImageToTexture?(
    source: {
      readonly source: unknown;
      readonly sourceX?: number;
      readonly sourceY?: number;
      readonly sourceWidth?: number;
      readonly sourceHeight?: number;
    },
    destination: {
      readonly texture: GPUTexture;
      readonly size?: { readonly width: number; readonly height: number };
    },
  ): void;
  copyElementImageToTexture?(...args: unknown[]): void;
}

/**
 * Draws an HTML `Element` or transferred `ElementImage` into `texture` using whichever Chrome
 * WebGPU HTML-in-canvas method the current runtime exposes (155+ `drawElementImageToTexture`
 * first, then Chrome 150-154 dict `copyElementImageToTexture`, then legacy 4-arg fallback).
 */
export function drawSourceToWebGpuTexture(
  queue: GPUQueue,
  source: unknown,
  texture: GPUTexture,
  widthPx: number,
  heightPx: number,
): boolean {
  if (!queue || !source || !texture) return false;
  const q = queue as ExperimentalGpuQueue;
  if (typeof q.drawElementImageToTexture === 'function') {
    q.drawElementImageToTexture(
      {
        source,
        sourceX: 0,
        sourceY: 0,
        sourceWidth: widthPx,
        sourceHeight: heightPx,
      },
      {
        texture,
        size: { width: widthPx, height: heightPx },
      },
    );
    return true;
  }
  if (typeof q.copyElementImageToTexture === 'function') {
    try {
      q.copyElementImageToTexture(
        { source },
        { destination: { texture }, width: widthPx, height: heightPx },
      );
      return true;
    } catch {
      try {
        q.copyElementImageToTexture(source, widthPx, heightPx, { texture });
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * Uploads a `WorldScreenTransferFrame` received via `postMessage` inside the Render Worker
 * directly into the destination `GPUTexture`. Returns `false` if the runtime lacks the API or
 * rejects the upload cleanly (never throws).
 */
export function uploadWorldScreenFrame(
  queue: GPUQueue,
  texture: GPUTexture,
  frame: WorldScreenTransferFrame,
): boolean {
  if (!queue || !texture || !frame) return false;
  try {
    if (frame.payload.kind === 'element-image') {
      return drawSourceToWebGpuTexture(
        queue,
        frame.payload.image,
        texture,
        frame.widthPx,
        frame.heightPx,
      );
    }
    if (frame.payload.kind === 'bitmap' && typeof queue.copyExternalImageToTexture === 'function') {
      queue.copyExternalImageToTexture({ source: frame.payload.bitmap }, { texture }, [
        frame.widthPx,
        frame.heightPx,
      ]);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
