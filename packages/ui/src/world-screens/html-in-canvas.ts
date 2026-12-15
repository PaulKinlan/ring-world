// Isolated experimental HTML-in-canvas seam for `ui-world-screen-surface` (#4897, design 44,
// decision `docs/decisions/2026-12-07-ui-html-in-canvas.md`).
// Confines all Chrome origin-trial primitives (`content="drawable"`, `drawable`, `layoutsubtree`,
// `onpaint`, `requestPaint`, `captureElementImage`, `updateElementGeometry`, `ElementImage`,
// `GPUQueue.drawElementImageToTexture` / `copyElementImageToTexture`, and 2D `drawElementImage`).
import type {
  WorldScreenApiVariant,
  WorldScreenGeometryTransform,
  WorldScreenSupportInfo,
  WorldScreenTransferFrame,
} from './types.ts';
import { drawSourceToWebGpuTexture } from './worker.ts';

interface ExperimentalCanvasElement extends HTMLCanvasElement {
  content?: string;
  layoutSubtree?: boolean;
  requestPaint?: () => void;
  captureElementImage?: (el: Element) => TransferableElementImage;
  updateElementGeometry?: (el: Element, options?: WorldScreenGeometryTransform) => void;
  clearElementGeometry?: (el: Element) => void;
  onpaint?: unknown;
}

type TransferableElementImage = Transferable & {
  width?: number;
  height?: number;
  close?: () => void;
};

interface Experimental2DContext extends CanvasRenderingContext2D {
  drawElementImage?: (
    element: Element,
    dx: number,
    dy: number,
    dw?: number,
    dh?: number,
  ) => unknown;
}

export interface WorldScreenCanvasBinding {
  readonly support: WorldScreenSupportInfo;
  readonly hostContainer: HTMLElement;
  setSize(widthPx: number, heightPx: number): void;
  requestPaint(): void;
  captureFrame(screenId: string, version: number): WorldScreenTransferFrame | null;
  drawToTexture(queue: GPUQueue, texture: GPUTexture): boolean;
  syncGeometry(options: WorldScreenGeometryTransform): void;
  dispose(): void;
}

interface CanvasOptInRecord {
  count: number;
  addedAttr: 'content' | 'layoutsubtree' | null;
  previousContentAttr: string | null;
}

const canvasOptIns = new WeakMap<HTMLCanvasElement, CanvasOptInRecord>();

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function hasModernContentAttribute(canvas: HTMLCanvasElement): boolean {
  return (
    'content' in (canvas as ExperimentalCanvasElement) ||
    (typeof HTMLCanvasElement !== 'undefined' && 'content' in HTMLCanvasElement.prototype)
  );
}

function hasLegacyLayoutSubtree(canvas: HTMLCanvasElement): boolean {
  const cand = canvas as ExperimentalCanvasElement;
  if ('layoutSubtree' in cand || 'onpaint' in cand) return true;
  try {
    return typeof canvas.hasAttribute === 'function' && canvas.hasAttribute('layoutsubtree');
  } catch {
    return false;
  }
}

function detectWebGpuMethod(): 'chrome-155-draw' | 'chrome-150-copy' | null {
  try {
    const gpuProto = (
      globalThis as unknown as { GPUQueue?: { prototype?: Record<string, unknown> } }
    ).GPUQueue?.prototype;
    if (!gpuProto) return null;
    if (typeof gpuProto.drawElementImageToTexture === 'function') return 'chrome-155-draw';
    if (typeof gpuProto.copyElementImageToTexture === 'function') return 'chrome-150-copy';
  } catch {
    // Ignore restricted global prototype reads.
  }
  return null;
}

function detect2dDrawElement(): boolean {
  try {
    const ctxProto = (
      globalThis as unknown as {
        CanvasRenderingContext2D?: { prototype?: Record<string, unknown> };
      }
    ).CanvasRenderingContext2D?.prototype;
    return typeof ctxProto?.drawElementImage === 'function';
  } catch {
    return false;
  }
}

function makeSupportInfo(
  supported: boolean,
  apiVariant: WorldScreenApiVariant,
  workerCapable: boolean,
  route: WorldScreenSupportInfo['route'],
  reason: string,
): WorldScreenSupportInfo {
  return { supported, apiVariant, workerCapable, route, reason };
}

/**
 * Pure defensive feature detection for HTML-in-canvas + WebGPU screen texture support.
 * Returns structured support info and never throws in Node, Firefox, Safari, or standard Chrome.
 */
export function probeWorldScreenSupport(
  canvas: HTMLCanvasElement | null | undefined,
): WorldScreenSupportInfo {
  if (!canvas || typeof canvas !== 'object') {
    return makeSupportInfo(false, 'none', false, 'panel-fallback', 'no-canvas');
  }
  try {
    const cand = canvas as ExperimentalCanvasElement;
    if (typeof cand.requestPaint !== 'function') {
      return makeSupportInfo(false, 'none', false, 'panel-fallback', 'missing-requestPaint');
    }
    if (!hasModernContentAttribute(canvas) && !hasLegacyLayoutSubtree(canvas)) {
      return makeSupportInfo(false, 'none', false, 'panel-fallback', 'missing-drawable-subtree');
    }

    const webGpuMethod = detectWebGpuMethod();
    const canCapture = typeof cand.captureElementImage === 'function';
    const has2d = detect2dDrawElement();
    const canCreateBitmap = typeof createImageBitmap === 'function';

    if (webGpuMethod && canCapture) {
      return makeSupportInfo(
        true,
        webGpuMethod,
        true,
        'webgpu-element-image',
        'element-image-worker-supported',
      );
    }
    if (has2d && canCreateBitmap) {
      return makeSupportInfo(
        true,
        '2d-draw-element-image',
        true,
        '2d-bitmap-bridge',
        '2d-drawElementImage-bridge',
      );
    }
    if (webGpuMethod) {
      return makeSupportInfo(
        true,
        webGpuMethod,
        false,
        'webgpu-direct',
        'main-thread-webgpu-supported',
      );
    }
    if (has2d) {
      return makeSupportInfo(
        true,
        '2d-draw-element-image',
        false,
        '2d-bitmap-bridge',
        '2d-drawElementImage-bridge',
      );
    }
    return makeSupportInfo(false, 'none', false, 'panel-fallback', 'missing-texture-upload-api');
  } catch {
    return makeSupportInfo(false, 'none', false, 'panel-fallback', 'probe-threw');
  }
}

/** Boolean shorthand matching `survey-callouts` style detection. */
export function detectHtmlInCanvasWorldSupport(
  canvas: HTMLCanvasElement | null | undefined,
): boolean {
  return probeWorldScreenSupport(canvas).supported;
}

function retainCanvasOptIn(canvas: HTMLCanvasElement, modern: boolean): void {
  const existing = canvasOptIns.get(canvas);
  if (existing) {
    existing.count++;
    return;
  }
  let addedAttr: 'content' | 'layoutsubtree' | null = null;
  let previousContentAttr: string | null = null;
  try {
    if (modern) {
      previousContentAttr =
        typeof canvas.getAttribute === 'function' ? canvas.getAttribute('content') : null;
      if (previousContentAttr !== 'drawable' && typeof canvas.setAttribute === 'function') {
        canvas.setAttribute('content', 'drawable');
        addedAttr = 'content';
      }
    } else if (
      typeof canvas.hasAttribute === 'function' &&
      !canvas.hasAttribute('layoutsubtree') &&
      typeof canvas.setAttribute === 'function'
    ) {
      canvas.setAttribute('layoutsubtree', '');
      addedAttr = 'layoutsubtree';
    }
  } catch {
    // Ignore read-only attribute errors on foreign nodes.
  }
  canvasOptIns.set(canvas, { count: 1, addedAttr, previousContentAttr });
}

function releaseCanvasOptIn(canvas: HTMLCanvasElement): void {
  const rec = canvasOptIns.get(canvas);
  if (!rec) return;
  rec.count--;
  if (rec.count > 0) return;
  canvasOptIns.delete(canvas);
  try {
    if (rec.addedAttr === 'content') {
      if (rec.previousContentAttr === null) {
        canvas.removeAttribute?.('content');
      } else {
        canvas.setAttribute?.('content', rec.previousContentAttr);
      }
    } else if (rec.addedAttr === 'layoutsubtree') {
      canvas.removeAttribute?.('layoutsubtree');
    }
  } catch {
    // Ignore cleanup errors on detached/mock canvases.
  }
}

function closeBitmapSafe(bitmap: ImageBitmap | null | undefined): void {
  try {
    bitmap?.close?.();
  } catch {
    // Ignore already-closed or transferred ImageBitmap.
  }
}

function get2dDrawContext(
  canvas: HTMLCanvasElement | null | undefined,
): Experimental2DContext | null {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  try {
    const ctx = canvas.getContext('2d') as Experimental2DContext | null;
    if (ctx && typeof ctx.drawElementImage === 'function' && typeof ctx.clearRect === 'function') {
      return ctx;
    }
  } catch {
    // Transferred OffscreenCanvas or WebGPU-bound canvas throws InvalidStateError.
  }
  return null;
}

function createDedicated2dHostCanvas(
  doc: Document,
  widthPx: number,
  heightPx: number,
): { readonly canvas: ExperimentalCanvasElement; readonly ctx: Experimental2DContext } | null {
  if (typeof doc.createElement !== 'function') return null;
  try {
    const host = doc.createElement('canvas') as ExperimentalCanvasElement;
    host.width = widthPx;
    host.height = heightPx;
    host.tabIndex = -1;
    host.setAttribute?.('content', 'drawable');
    host.setAttribute?.('layoutsubtree', '');
    host.setAttribute?.('aria-hidden', 'true');
    host.setAttribute?.('data-aw-ws-2d-host', 'true');
    if (host.style) {
      host.style.cssText = `position:fixed;left:0;top:0;width:${widthPx}px;height:${heightPx}px;opacity:0;pointer-events:none`;
    }
    if (typeof host.requestPaint !== 'function') return null;
    const ctx = get2dDrawContext(host);
    if (!ctx) return null;
    (doc.body ?? doc.documentElement)?.append?.(host);
    return { canvas: host, ctx };
  } catch {
    return null;
  }
}

function drawHostTo2dCanvas(
  canvas: HTMLCanvasElement,
  ctx: Experimental2DContext,
  hostContainer: HTMLElement,
  widthPx: number,
  heightPx: number,
): void {
  if (canvas.width !== widthPx) canvas.width = widthPx;
  if (canvas.height !== heightPx) canvas.height = heightPx;
  ctx.clearRect(0, 0, widthPx, heightPx);
  ctx.drawElementImage?.(hostContainer, 0, 0, widthPx, heightPx);
}

/**
 * Binds `element` inside `canvas` for HTML-in-canvas layout & paint snapshots.
 * Never throws; calls `onPaint` on browser `'paint'` events and invokes `onFailure` if runtime
 * drawing fails so the caller can drop seamlessly to `openAsPanel()`.
 */
export function bindWorldScreenToCanvas(params: {
  canvas: HTMLCanvasElement;
  element: HTMLElement;
  widthPx: number;
  heightPx: number;
  support: WorldScreenSupportInfo;
  onPaint: (costMs: number) => void;
  onFailure: () => void;
}): WorldScreenCanvasBinding {
  const { canvas, element, support, onPaint, onFailure } = params;
  const doc = element.ownerDocument;
  const modern = hasModernContentAttribute(canvas);
  const is2dBridge = support.route === '2d-bitmap-bridge';

  let widthPx = params.widthPx;
  let heightPx = params.heightPx;
  let disposed = false;
  let lastElementImage: TransferableElementImage | null = null;
  let pendingBitmap: ImageBitmap | null = null;
  let pendingCaptureMs = 0;
  let captureInFlight = false;
  let captureDirty = false;

  const hostContainer = doc.createElement('div');
  hostContainer.className = 'aw-ws-drawable-host';
  if (typeof hostContainer.setAttribute === 'function') {
    hostContainer.setAttribute('drawable', '');
  }
  hostContainer.style.width = `${widthPx}px`;
  hostContainer.style.height = `${heightPx}px`;
  hostContainer.style.boxSizing = 'border-box';
  hostContainer.style.overflow = 'hidden';
  hostContainer.append(element);

  let paintCanvas: HTMLCanvasElement = canvas;
  let paintCtx: Experimental2DContext | null = null;
  let ownsPaintCanvas = false;
  if (is2dBridge) {
    const dedicated = createDedicated2dHostCanvas(doc, widthPx, heightPx);
    if (dedicated) {
      paintCanvas = dedicated.canvas;
      paintCtx = dedicated.ctx;
      ownsPaintCanvas = true;
    } else {
      paintCtx = get2dDrawContext(canvas);
    }
  }
  const cand = paintCanvas as ExperimentalCanvasElement;

  if (!ownsPaintCanvas) {
    retainCanvasOptIn(canvas, modern);
  }
  paintCanvas.append(hostContainer);

  const releaseBufferedFrames = (): void => {
    try {
      lastElementImage?.close?.();
    } catch {
      // Ignore already-transferred or closed ElementImage.
    }
    lastElementImage = null;
    closeBitmapSafe(pendingBitmap);
    pendingBitmap = null;
  };

  const start2dBitmapCapture = (): void => {
    if (disposed) return;
    if (!paintCtx) {
      onFailure();
      return;
    }
    const t0 = nowMs();
    try {
      drawHostTo2dCanvas(paintCanvas, paintCtx, hostContainer, widthPx, heightPx);
    } catch {
      onFailure();
      return;
    }
    if (typeof createImageBitmap !== 'function') {
      try {
        onPaint(Math.max(0, nowMs() - t0));
      } catch {
        onFailure();
      }
      return;
    }
    captureInFlight = true;
    captureDirty = false;
    Promise.resolve(createImageBitmap(paintCanvas)).then(
      (bitmap) => {
        captureInFlight = false;
        if (disposed) {
          closeBitmapSafe(bitmap);
          return;
        }
        if (!bitmap) {
          onFailure();
          return;
        }
        closeBitmapSafe(pendingBitmap);
        pendingBitmap = bitmap;
        pendingCaptureMs = Math.max(0, nowMs() - t0);
        try {
          onPaint(pendingCaptureMs);
        } catch {
          onFailure();
          return;
        }
        if (!disposed && captureDirty) {
          captureDirty = false;
          start2dBitmapCapture();
        }
      },
      () => {
        captureInFlight = false;
        if (!disposed) onFailure();
      },
    );
  };

  const handlePaint = (): void => {
    if (disposed) return;
    if (is2dBridge) {
      if (captureInFlight) {
        captureDirty = true;
        return;
      }
      start2dBitmapCapture();
      return;
    }
    const t0 = nowMs();
    try {
      onPaint(Math.max(0, nowMs() - t0));
    } catch {
      onFailure();
    }
  };

  if (typeof paintCanvas.addEventListener === 'function') {
    paintCanvas.addEventListener('paint', handlePaint);
  }

  return {
    support,
    hostContainer,
    setSize(nextW: number, nextH: number): void {
      widthPx = nextW;
      heightPx = nextH;
      hostContainer.style.width = `${widthPx}px`;
      hostContainer.style.height = `${heightPx}px`;
      if (ownsPaintCanvas && paintCanvas.style) {
        paintCanvas.style.width = `${widthPx}px`;
        paintCanvas.style.height = `${heightPx}px`;
      }
    },
    requestPaint(): void {
      if (disposed) return;
      if (is2dBridge && !paintCtx) {
        onFailure();
        return;
      }
      try {
        cand.requestPaint?.();
      } catch {
        onFailure();
      }
    },
    captureFrame(screenId: string, version: number): WorldScreenTransferFrame | null {
      if (disposed) return null;
      const t0 = nowMs();
      try {
        if (typeof cand.captureElementImage === 'function') {
          const image = cand.captureElementImage(hostContainer);
          if (image) {
            releaseBufferedFrames();
            lastElementImage = image;
            const captureMs = Math.max(0, nowMs() - t0);
            const variant: Extract<
              WorldScreenApiVariant,
              'chrome-155-draw' | 'chrome-150-copy' | 'chrome-legacy-copy'
            > =
              support.apiVariant === 'chrome-150-copy' ||
              support.apiVariant === 'chrome-legacy-copy'
                ? support.apiVariant
                : 'chrome-155-draw';
            return {
              screenId,
              version,
              widthPx,
              heightPx,
              captureMs,
              payload: { kind: 'element-image', image, apiVariant: variant },
              transferables: [image],
            };
          }
        }
        if (is2dBridge && pendingBitmap) {
          const bitmap = pendingBitmap;
          pendingBitmap = null;
          return {
            screenId,
            version,
            widthPx,
            heightPx,
            captureMs: pendingCaptureMs,
            payload: { kind: 'bitmap', bitmap, apiVariant: '2d-draw-element-image' },
            transferables: [bitmap],
          };
        }
        return null;
      } catch {
        return null;
      }
    },
    drawToTexture(queue: GPUQueue, texture: GPUTexture): boolean {
      if (disposed || !queue || !texture) return false;
      try {
        // Prefer drawing the ElementImage snapshot if captured, falling cleanly through to
        // `hostContainer` if that handle was already detached by worker transfer.
        if (lastElementImage) {
          try {
            if (drawSourceToWebGpuTexture(queue, lastElementImage, texture, widthPx, heightPx)) {
              return true;
            }
          } catch {
            releaseBufferedFrames();
          }
        }
        if (!is2dBridge) {
          if (drawSourceToWebGpuTexture(queue, hostContainer, texture, widthPx, heightPx)) {
            return true;
          }
        }
        if (is2dBridge && typeof queue.copyExternalImageToTexture === 'function') {
          if (pendingBitmap) {
            queue.copyExternalImageToTexture({ source: pendingBitmap }, { texture }, [
              widthPx,
              heightPx,
            ]);
            return true;
          }
          if (paintCtx) {
            drawHostTo2dCanvas(paintCanvas, paintCtx, hostContainer, widthPx, heightPx);
            queue.copyExternalImageToTexture({ source: paintCanvas }, { texture }, [
              widthPx,
              heightPx,
            ]);
            return true;
          }
        }
        return false;
      } catch {
        return false;
      }
    },
    syncGeometry(options: WorldScreenGeometryTransform): void {
      if (disposed) return;
      try {
        cand.updateElementGeometry?.(hostContainer, options);
      } catch {
        // Ignore experimental geometry sync failures.
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      captureDirty = false;
      if (typeof paintCanvas.removeEventListener === 'function') {
        paintCanvas.removeEventListener('paint', handlePaint);
      }
      try {
        cand.clearElementGeometry?.(hostContainer);
      } catch {
        // Ignore cleanup errors.
      }
      releaseBufferedFrames();
      if (element.parentNode === hostContainer) {
        element.remove();
      }
      hostContainer.remove();
      if (ownsPaintCanvas) {
        paintCanvas.remove?.();
      } else {
        releaseCanvasOptIn(canvas);
      }
    },
  };
}
