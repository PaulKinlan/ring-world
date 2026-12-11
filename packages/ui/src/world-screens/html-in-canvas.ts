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
  const cand = canvas as ExperimentalCanvasElement;
  if ('content' in cand) return true;
  if (typeof HTMLCanvasElement !== 'undefined' && 'content' in HTMLCanvasElement.prototype) {
    return true;
  }
  return false;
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
    return null;
  } catch {
    return null;
  }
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

/**
 * Pure defensive feature detection for HTML-in-canvas + WebGPU screen texture support.
 * Returns structured support info and never throws in Node, Firefox, Safari, or standard Chrome.
 */
export function probeWorldScreenSupport(
  canvas: HTMLCanvasElement | null | undefined,
): WorldScreenSupportInfo {
  if (!canvas || typeof canvas !== 'object') {
    return {
      supported: false,
      apiVariant: 'none',
      workerCapable: false,
      route: 'panel-fallback',
      reason: 'no-canvas',
    };
  }
  try {
    const cand = canvas as ExperimentalCanvasElement;
    if (typeof cand.requestPaint !== 'function') {
      return {
        supported: false,
        apiVariant: 'none',
        workerCapable: false,
        route: 'panel-fallback',
        reason: 'missing-requestPaint',
      };
    }
    const modern = hasModernContentAttribute(canvas);
    const legacy = hasLegacyLayoutSubtree(canvas);
    if (!modern && !legacy) {
      return {
        supported: false,
        apiVariant: 'none',
        workerCapable: false,
        route: 'panel-fallback',
        reason: 'missing-drawable-subtree',
      };
    }

    const webGpuMethod = detectWebGpuMethod();
    const canCapture = typeof cand.captureElementImage === 'function';
    const has2d = detect2dDrawElement();

    if (webGpuMethod) {
      return {
        supported: true,
        apiVariant: webGpuMethod,
        workerCapable: canCapture,
        route: canCapture ? 'webgpu-element-image' : 'webgpu-direct',
        reason: canCapture ? 'element-image-worker-supported' : 'main-thread-webgpu-supported',
      };
    }

    if (has2d) {
      return {
        supported: true,
        apiVariant: '2d-draw-element-image',
        workerCapable:
          typeof OffscreenCanvas !== 'undefined' || typeof createImageBitmap === 'function',
        route: '2d-bitmap-bridge',
        reason: '2d-drawElementImage-bridge',
      };
    }

    return {
      supported: false,
      apiVariant: 'none',
      workerCapable: false,
      route: 'panel-fallback',
      reason: 'missing-texture-upload-api',
    };
  } catch {
    return {
      supported: false,
      apiVariant: 'none',
      workerCapable: false,
      route: 'panel-fallback',
      reason: 'probe-threw',
    };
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

function createBitmapFromScratchCanvas(
  doc: Document,
  sourceEl: HTMLElement,
  widthPx: number,
  heightPx: number,
): ImageBitmap | null {
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const scratch = new OffscreenCanvas(widthPx, heightPx);
      const ctx = scratch.getContext('2d') as unknown as Experimental2DContext | null;
      if (ctx && typeof ctx.drawElementImage === 'function') {
        ctx.clearRect(0, 0, widthPx, heightPx);
        ctx.drawElementImage(sourceEl, 0, 0, widthPx, heightPx);
        return scratch.transferToImageBitmap();
      }
    }
    const c2d = doc.createElement('canvas');
    c2d.width = widthPx;
    c2d.height = heightPx;
    const ctx = c2d.getContext('2d') as Experimental2DContext | null;
    if (ctx && typeof ctx.drawElementImage === 'function') {
      ctx.clearRect(0, 0, widthPx, heightPx);
      ctx.drawElementImage(sourceEl, 0, 0, widthPx, heightPx);
    }
    return null;
  } catch {
    return null;
  }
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
  const cand = canvas as ExperimentalCanvasElement;
  const modern = hasModernContentAttribute(canvas);

  let widthPx = params.widthPx;
  let heightPx = params.heightPx;
  let disposed = false;
  let lastElementImage: TransferableElementImage | null = null;
  let lastBitmap: ImageBitmap | null = null;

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

  retainCanvasOptIn(canvas, modern);
  canvas.append(hostContainer);

  const releaseBufferedFrames = (): void => {
    try {
      lastElementImage?.close?.();
    } catch {
      // Ignore already-transferred or closed ElementImage.
    }
    lastElementImage = null;
    try {
      lastBitmap?.close?.();
    } catch {
      // Ignore closed ImageBitmap.
    }
    lastBitmap = null;
  };

  const handlePaint = (): void => {
    if (disposed) return;
    const t0 = nowMs();
    try {
      onPaint(Math.max(0, nowMs() - t0));
    } catch {
      onFailure();
    }
  };

  if (typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('paint', handlePaint);
  }

  return {
    support,
    hostContainer,
    setSize(nextW: number, nextH: number): void {
      widthPx = nextW;
      heightPx = nextH;
      hostContainer.style.width = `${widthPx}px`;
      hostContainer.style.height = `${heightPx}px`;
    },
    requestPaint(): void {
      if (disposed) return;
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
        if (support.apiVariant === '2d-draw-element-image') {
          const bitmap = createBitmapFromScratchCanvas(doc, hostContainer, widthPx, heightPx);
          if (bitmap) {
            releaseBufferedFrames();
            lastBitmap = bitmap;
            const captureMs = Math.max(0, nowMs() - t0);
            return {
              screenId,
              version,
              widthPx,
              heightPx,
              captureMs,
              payload: { kind: 'bitmap', bitmap, apiVariant: '2d-draw-element-image' },
              transferables: [bitmap],
            };
          }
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
        if (support.route !== '2d-bitmap-bridge') {
          if (drawSourceToWebGpuTexture(queue, hostContainer, texture, widthPx, heightPx)) {
            return true;
          }
        }
        if (support.apiVariant === '2d-draw-element-image') {
          const bitmap = createBitmapFromScratchCanvas(doc, hostContainer, widthPx, heightPx);
          if (bitmap && typeof queue.copyExternalImageToTexture === 'function') {
            releaseBufferedFrames();
            lastBitmap = bitmap;
            queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [widthPx, heightPx]);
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
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('paint', handlePaint);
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
      releaseCanvasOptIn(canvas);
    },
  };
}
