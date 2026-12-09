// Isolated experimental HTML-in-canvas mount seam (`docs/decisions/2026-12-07-ui-html-in-canvas.md`,
// `docs/design/05-architecture.md`, `docs/design/30-accessibility.md`).
// All duck-typed experimental canvas origin-trial API calls stay confined to this file so
// every browser without HTML-in-canvas runs the identical DOM overlay fallback cleanly.
import type { CalloutRenderMode } from './types.ts';

/** Minimal duck-typed handle for the experimental HTML-in-canvas surface. */
export interface HtmlInCanvasHost {
  readonly canvas: HTMLCanvasElement;
  requestPaint?(): void;
}

/** Mounted container adapter exposing identical DOM subtree semantics across both modes. */
export interface CalloutMountAdapter {
  readonly mode: CalloutRenderMode;
  readonly root: HTMLElement;
  notifyDirty(): void;
  destroy(): void;
}

interface ExperimentalCanvasSurface {
  layoutSubtree?: boolean;
  layoutsubtree?: boolean;
  requestPaint?: () => void;
}

/**
 * Defensive feature check for the experimental HTML-in-canvas surface (`layoutSubtree` +
 * `requestPaint`). Never throws in Node, JSDOM, Firefox, Safari, or standard Chromium.
 */
export function detectHtmlInCanvasSupport(canvas: HTMLCanvasElement | null | undefined): boolean {
  if (!canvas || typeof canvas !== 'object') return false;
  try {
    const surface = canvas as unknown as ExperimentalCanvasSurface;
    const hasSubtreeProp = 'layoutSubtree' in surface || 'layoutsubtree' in surface;
    return hasSubtreeProp && typeof surface.requestPaint === 'function';
  } catch {
    return false;
  }
}

function unwrapHost(target: HTMLCanvasElement | HtmlInCanvasHost | null | undefined): {
  canvas: HTMLCanvasElement | null;
  requestPaint: (() => void) | null;
} {
  if (!target || typeof target !== 'object') {
    return { canvas: null, requestPaint: null };
  }
  if ('canvas' in target) {
    const canvas = target.canvas ?? null;
    const paint =
      typeof target.requestPaint === 'function'
        ? () => target.requestPaint?.()
        : canvas &&
            typeof (canvas as unknown as ExperimentalCanvasSurface).requestPaint === 'function'
          ? () => (canvas as unknown as ExperimentalCanvasSurface).requestPaint?.()
          : null;
    return { canvas, requestPaint: paint };
  }
  const paint =
    typeof (target as unknown as ExperimentalCanvasSurface).requestPaint === 'function'
      ? () => (target as unknown as ExperimentalCanvasSurface).requestPaint?.()
      : null;
  return { canvas: target, requestPaint: paint };
}

/**
 * Creates a mount adapter for the survey callouts DOM subtree.
 * Selects `'html-in-canvas'` only when `detectHtmlInCanvasSupport(canvas)` is true AND neither
 * `prefersReducedMotion` nor `forcedColors` forces static overlay presentation. Falls back
 * seamlessly to `'overlay'` if mounting or `requestPaint()` throws at runtime.
 */
export function createCalloutMountAdapter(
  overlayHost: HTMLElement,
  canvasTarget: HTMLCanvasElement | HtmlInCanvasHost | null | undefined,
  prefersReducedMotion: boolean,
  forcedColors: boolean,
): CalloutMountAdapter {
  const doc = overlayHost.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'aw-sc-layer';
  root.setAttribute('data-role', 'survey-callouts-layer');

  const { canvas, requestPaint } = unwrapHost(canvasTarget);
  let mode: CalloutRenderMode = 'overlay';
  let addedLayoutSubtreeAttr = false;
  let activePaint: (() => void) | null = null;
  let destroyed = false;

  const fallbackToOverlay = () => {
    mode = 'overlay';
    activePaint = null;
    root.dataset.calloutMode = mode;
    if (root.parentNode !== overlayHost) {
      overlayHost.appendChild(root);
    }
    if (addedLayoutSubtreeAttr && canvas) {
      try {
        canvas.removeAttribute('layoutsubtree');
      } catch {
        // Ignore cleanup errors on hostile/detached canvas hosts.
      }
      addedLayoutSubtreeAttr = false;
    }
  };

  if (
    !prefersReducedMotion &&
    !forcedColors &&
    canvas &&
    requestPaint &&
    detectHtmlInCanvasSupport(canvas)
  ) {
    try {
      if (!canvas.hasAttribute('layoutsubtree')) {
        canvas.setAttribute('layoutsubtree', '');
        addedLayoutSubtreeAttr = true;
      }
      canvas.appendChild(root);
      mode = 'html-in-canvas';
      activePaint = requestPaint;
      root.dataset.calloutMode = mode;
    } catch {
      fallbackToOverlay();
    }
  } else {
    fallbackToOverlay();
  }

  return {
    get mode(): CalloutRenderMode {
      return mode;
    },
    root,
    notifyDirty() {
      if (destroyed || mode !== 'html-in-canvas' || !activePaint) return;
      try {
        activePaint();
      } catch {
        fallbackToOverlay();
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      activePaint = null;
      root.remove();
      if (addedLayoutSubtreeAttr && canvas) {
        try {
          canvas.removeAttribute('layoutsubtree');
        } catch {
          // Ignore cleanup errors.
        }
        addedLayoutSubtreeAttr = false;
      }
    },
  };
}
