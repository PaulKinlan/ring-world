// Test and workbench helpers: a view snapshot written directly, standing in for sim.
import {
  emptyViewState,
  type SnapshotViews,
  snapshotViews,
  VIEW_SNAPSHOT_BYTES,
  type ViewState,
  writeView,
} from '@arcward/core';
import type { Renderer, SnapshotSource } from './renderer.ts';

/** A view snapshot in a plain buffer: `set()` writes it as sim would; the renderer reads it. */
export class FakeView implements SnapshotSource {
  readonly state: ViewState = emptyViewState();
  readonly views: SnapshotViews;

  constructor(buffer: ArrayBufferLike = new ArrayBuffer(VIEW_SNAPSHOT_BYTES)) {
    this.views = snapshotViews(buffer);
  }

  /**
   * Writes a new tick. The current position becomes the previous one, unless `jump`, which
   * places the camera with no interpolation (a teleport).
   */
  set(p: Partial<ViewState>, jump = false): void {
    const s = this.state;
    s.prevTs0 = s.ts0;
    s.prevS = s.s;
    s.prevU = s.u;
    s.prevH = s.h;
    Object.assign(s, p);
    if (jump) {
      s.prevTs0 = s.ts0;
      s.prevS = s.s;
      s.prevU = s.u;
      s.prevH = s.h;
    }
    s.tick++;
    s.tickTimeMs = performance.timeOrigin + performance.now();
    writeView(this.views, s);
  }

  read<S>(fn: (v: SnapshotViews, out: S) => boolean, out: S): boolean {
    return fn(this.views, out);
  }

  sequence(): number {
    return Atomics.load(this.views.i32, 0);
  }
}

/**
 * Renders one frame and returns the output as RGBA bytes, row by row. With a canvas, the
 * renderer must have been made with `readable: true`. For tests and bench screenshots, not per frame.
 */
export async function captureFrame(
  r: Renderer,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const device = r.device;
  if (!device) throw new Error('no device');
  let width = 0;
  let height = 0;
  let bytesPerRow = 0;
  let buffer: GPUBuffer | null = null;
  const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
  const bufMapRead = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
  const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
  const remove = r.addPostToneMapHook((encoder, _view, texture) => {
    width = texture.width;
    height = texture.height;
    bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: bufCopyDst | bufMapRead,
    });
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width, height });
  });
  try {
    r.frame();
  } finally {
    remove();
  }
  const b = buffer as GPUBuffer | null;
  if (!b) throw new Error('frame did not run');
  let mapped = false;
  try {
    await b.mapAsync(mapRead);
    mapped = true;
    const src = new Uint8Array(b.getMappedRange());
    const rgba = new Uint8Array(width * height * 4);
    const bgra = r.format.startsWith('bgra');
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * bytesPerRow + x * 4;
        const o = (y * width + x) * 4;
        rgba[o] = src[bgra ? i + 2 : i] ?? 0;
        rgba[o + 1] = src[i + 1] ?? 0;
        rgba[o + 2] = src[bgra ? i : i + 2] ?? 0;
        rgba[o + 3] = src[i + 3] ?? 0;
      }
    }
    return { width, height, rgba };
  } finally {
    if (mapped) {
      try {
        b.unmap();
      } catch {
        // Buffer may already be unmapped or destroyed on device loss.
      }
    }
    try {
      b.destroy();
    } catch {
      // Buffer may already be destroyed on device loss.
    }
  }
}

/**
 * Whether this browser can present WebGPU frames to a canvas. Headless Chromium on some
 * machines has a working device but loses it on the first present ("A valid external
 * Instance reference no longer exists"); tests that need a canvas skip there.
 */
export async function canPresent(): Promise<boolean> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return false;
  const device = await adapter.requestDevice();
  try {
    const canvas = new OffscreenCanvas(4, 4);
    const ctx = canvas.getContext('webgpu') as GPUCanvasContext;
    ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    const enc = device.createCommandEncoder();
    enc
      .beginRenderPass({
        colorAttachments: [
          { view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
        ],
      })
      .end();
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    return true;
  } catch {
    return false;
  } finally {
    device.destroy();
  }
}
