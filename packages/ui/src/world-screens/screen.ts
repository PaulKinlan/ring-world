// Main entry for `ui-world-screen-surface` (#4897, design 44):
// Wraps an HTML element into a live world texture host when HTML-in-canvas is supported, forwards
// normalized `(u, v)` pointer events and keyboard focus cleanly, and opens the exact same live
// element as an ordinary panel (`openAsPanel()`) wherever the platform feature is missing.
import { uid } from '../dom.ts';
import {
  bindWorldScreenToCanvas,
  probeWorldScreenSupport,
  type WorldScreenCanvasBinding,
} from './html-in-canvas.ts';
import { createFallbackPanelHost, type FallbackPanelHandle } from './panel-fallback.ts';
import { dispatchWorldScreenPointer, findFirstFocusable, isFocusableElement } from './pointer.ts';
import type {
  WorldScreenApiVariant,
  WorldScreenGeometryTransform,
  WorldScreenHandle,
  WorldScreenOptions,
  WorldScreenPointerEventType,
  WorldScreenPointerOptions,
  WorldScreenRoute,
  WorldScreenTextureSource,
  WorldScreenTransferFrame,
  WorldScreenUpdate,
} from './types.ts';

function normalizeDimension(px: number, fallback: number): number {
  return Number.isFinite(px) && px >= 1 ? Math.round(px) : fallback;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function resolveCanvas(options: WorldScreenOptions): HTMLCanvasElement | null {
  if (options.canvas !== undefined) return options.canvas;
  const doc = options.element.ownerDocument;
  if (!doc || typeof doc.querySelector !== 'function') return null;
  return (
    (doc.querySelector(
      'canvas[content="drawable"], canvas[layoutsubtree]',
    ) as HTMLCanvasElement | null) ?? (doc.querySelector('canvas') as HTMLCanvasElement | null)
  );
}

function readReducedMotion(doc: Document, explicit: boolean | undefined): boolean {
  if (typeof explicit === 'boolean') return explicit;
  try {
    return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function readForcedColors(doc: Document, explicit: boolean | undefined): boolean {
  if (typeof explicit === 'boolean') return explicit;
  try {
    return Boolean(doc.defaultView?.matchMedia?.('(forced-colors: active)').matches);
  } catch {
    return false;
  }
}

/**
 * Creates a host for an HTML element drawn into a texture when HTML-in-canvas is supported,
 * or automatically falls back to `openAsPanel()` when unsupported, reduced-motion, forced-colors,
 * or runtime fallback triggers.
 */
export function createWorldScreen(options: WorldScreenOptions): WorldScreenHandle {
  const { element } = options;
  const doc = element.ownerDocument;
  const id = options.id?.trim() ? options.id.trim() : uid('world-screen');
  const title = options.title?.trim() || 'World Screen';

  let widthPx = normalizeDimension(options.widthPx, 512);
  let heightPx = normalizeDimension(options.heightPx, 384);
  let disposed = false;
  let version = 0;
  let lastUpdateCostMs = 0;
  let route: WorldScreenRoute = 'panel-fallback';
  let apiVariant: WorldScreenApiVariant = 'none';
  let binding: WorldScreenCanvasBinding | null = null;
  let panelHandle: FallbackPanelHandle | null = null;
  let observer: MutationObserver | null = null;
  let paintQueued = false;
  let focused = false;
  let addedTempTabIndex = false;

  const updateListeners = new Set<(update: WorldScreenUpdate) => void>();
  if (options.onUpdate) updateListeners.add(options.onUpdate);

  const emitUpdate = (): void => {
    const payload: WorldScreenUpdate = {
      screenId: id,
      version,
      widthPx,
      heightPx,
      updateCostMs: lastUpdateCostMs,
      route,
    };
    for (const cb of [...updateListeners]) {
      cb(payload);
    }
  };

  const ensurePanelHandle = (): FallbackPanelHandle => {
    if (!panelHandle) {
      panelHandle = createFallbackPanelHost({
        screenId: id,
        element,
        title,
        widthPx,
        heightPx,
        host: options.panelHost,
        onOpenChange: (open) => {
          options.onPanelChange?.(open);
        },
      });
    }
    return panelHandle;
  };

  const stopObserver = (): void => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  };

  const fallbackToPanel = (): HTMLElement | null => {
    if (disposed) return null;
    stopObserver();
    if (binding) {
      binding.dispose();
      binding = null;
    }
    route = 'panel-fallback';
    const panel = ensurePanelHandle();
    return panel.open();
  };

  const queuePaint = (): void => {
    if (disposed || !binding || paintQueued) return;
    paintQueued = true;
    const flush = (): void => {
      paintQueued = false;
      if (disposed || !binding) return;
      binding.requestPaint();
    };
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(flush);
    } else {
      flush();
    }
  };

  const canvas = resolveCanvas(options);
  const reducedMotion = readReducedMotion(doc, options.prefersReducedMotion);
  const forcedColors = readForcedColors(doc, options.forcedColors);
  const probe =
    options.forcedUnsupported || reducedMotion || forcedColors
      ? {
          supported: false,
          apiVariant: 'none' as const,
          workerCapable: false,
          route: 'panel-fallback' as const,
          reason: options.forcedUnsupported
            ? 'forced-unsupported'
            : forcedColors
              ? 'forced-colors'
              : 'prefers-reduced-motion',
        }
      : probeWorldScreenSupport(canvas);

  const supported = probe.supported && canvas !== null;
  let textureSource: WorldScreenTextureSource | null = null;

  if (supported && canvas) {
    route = probe.route;
    apiVariant = probe.apiVariant;

    binding = bindWorldScreenToCanvas({
      canvas,
      element,
      widthPx,
      heightPx,
      support: probe,
      onPaint: (paintEventCostMs) => {
        if (disposed) return;
        const t0 = nowMs();
        version++;
        lastUpdateCostMs = paintEventCostMs + Math.max(0, nowMs() - t0);
        emitUpdate();
      },
      onFailure: () => {
        fallbackToPanel();
      },
    });

    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(() => {
        queuePaint();
      });
      try {
        observer.observe(element, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
      } catch {
        stopObserver();
      }
    }

    const activeRoute: Exclude<WorldScreenRoute, 'panel-fallback'> =
      probe.route === 'panel-fallback' ? 'webgpu-direct' : probe.route;
    const activeVariant: Exclude<WorldScreenApiVariant, 'none'> =
      probe.apiVariant === 'none' ? 'chrome-155-draw' : probe.apiVariant;

    textureSource = {
      screenId: id,
      get widthPx(): number {
        return widthPx;
      },
      get heightPx(): number {
        return heightPx;
      },
      route: activeRoute,
      apiVariant: activeVariant,
      workerCapable: probe.workerCapable,
      get version(): number {
        return version;
      },
      get lastUpdateCostMs(): number {
        return lastUpdateCostMs;
      },
      drawToTexture(queue: GPUQueue, texture: GPUTexture): boolean {
        if (disposed || !binding) return false;
        const t0 = nowMs();
        const ok = binding.drawToTexture(queue, texture);
        if (ok) {
          lastUpdateCostMs = Math.max(0, nowMs() - t0);
        }
        return ok;
      },
      captureFrame(): WorldScreenTransferFrame | null {
        if (disposed || !binding) return null;
        const frame = binding.captureFrame(id, version);
        if (frame) {
          lastUpdateCostMs = frame.captureMs;
        }
        return frame;
      },
      onUpdate(listener: (update: WorldScreenUpdate) => void): () => void {
        updateListeners.add(listener);
        return () => {
          updateListeners.delete(listener);
        };
      },
    };

    binding.requestPaint();
  } else if (options.autoOpenPanel !== false) {
    ensurePanelHandle().open();
  }

  return {
    id,
    supported,
    get route(): WorldScreenRoute {
      return route;
    },
    apiVariant,
    get textureSource(): WorldScreenTextureSource | null {
      return disposed || route === 'panel-fallback' ? null : textureSource;
    },
    get panelOpen(): boolean {
      return Boolean(panelHandle?.isOpen());
    },
    get disposed(): boolean {
      return disposed;
    },
    pointerAt(
      u: number,
      v: number,
      type: WorldScreenPointerEventType,
      pointerOptions?: WorldScreenPointerOptions,
    ): HTMLElement | null {
      if (disposed) return null;
      const target = dispatchWorldScreenPointer({
        root: element,
        u,
        v,
        widthPx,
        heightPx,
        type,
        options: pointerOptions,
        onFocusActivated: () => {
          if (!focused) {
            focused = true;
            options.onFocusChange?.(true);
          }
        },
      });
      if (target) queuePaint();
      return target;
    },
    focus(): boolean {
      if (disposed) return false;
      const candidate = findFirstFocusable(element);
      if (!isFocusableElement(candidate) && candidate === element) {
        if (!element.hasAttribute?.('tabindex')) {
          element.setAttribute?.('tabindex', '-1');
          addedTempTabIndex = true;
        }
      }
      if (typeof candidate.focus === 'function') {
        candidate.focus({ preventScroll: true });
      }
      if (!focused) {
        focused = true;
        options.onFocusChange?.(true);
      }
      queuePaint();
      return true;
    },
    blur(): boolean {
      if (disposed) return false;
      const active = doc?.activeElement as HTMLElement | null;
      if (active && (active === element || element.contains?.(active))) {
        active.blur?.();
      } else {
        element.blur?.();
      }
      if (focused) {
        focused = false;
        options.onFocusChange?.(false);
      }
      queuePaint();
      return true;
    },
    openAsPanel(): HTMLElement | null {
      if (disposed) return null;
      return fallbackToPanel();
    },
    closePanel(): void {
      if (disposed) return;
      panelHandle?.close();
    },
    paintNow(): void {
      if (disposed || !binding) return;
      binding.requestPaint();
    },
    updateSize(nextWidthPx: number, nextHeightPx: number): void {
      if (disposed) return;
      widthPx = normalizeDimension(nextWidthPx, widthPx);
      heightPx = normalizeDimension(nextHeightPx, heightPx);
      binding?.setSize(widthPx, heightPx);
      panelHandle?.setSize(widthPx, heightPx);
      queuePaint();
    },
    syncGeometry(transform: WorldScreenGeometryTransform): void {
      if (disposed || !binding) return;
      binding.syncGeometry(transform);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      updateListeners.clear();
      stopObserver();
      if (focused) {
        focused = false;
        options.onFocusChange?.(false);
      }
      if (addedTempTabIndex) {
        addedTempTabIndex = false;
        try {
          element.removeAttribute?.('tabindex');
        } catch {
          // Ignore detached cleanup errors.
        }
      }
      if (typeof element.removeAttribute === 'function') {
        try {
          element.removeAttribute('drawable');
        } catch {
          // Ignore cleanup errors.
        }
      }
      if (binding) {
        binding.dispose();
        binding = null;
      }
      if (panelHandle) {
        panelHandle.dispose();
        panelHandle = null;
      }
      element.remove();
    },
  };
}
