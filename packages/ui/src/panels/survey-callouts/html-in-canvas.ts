// Isolated HTML-in-canvas mount seam for `survey-callouts` (#166 Part 2, accepted decision
// `docs/decisions/2026-12-07-ui-html-in-canvas.md`, `docs/design/05-architecture.md`).
// Experimental browser origin-trial APIs (`layoutsubtree` / `requestPaint`) are strictly
// confined to this module so unstable types never leak and the DOM overlay path always works.
import type { CalloutRenderMode } from './types.ts';

/**
 * Minimal duck-typed host contract for experimental HTML-in-canvas rendering.
 */
export interface HtmlInCanvasHost {
  readonly canvas: HTMLCanvasElement;
  requestPaint?(): void;
}

interface ExperimentalCanvasElement extends HTMLCanvasElement {
  layoutSubtree?: boolean;
  requestPaint?: () => void;
  onpaint?: unknown;
}

export interface CalloutMountAdapter {
  /** Active presentation mode (`'html-in-canvas'` or `'overlay'`). */
  readonly mode: CalloutRenderMode;
  /** Container holding the HTML callout elements (in the DOM accessibility tree in both modes). */
  readonly root: HTMLElement;
  /** Triggers a canvas repaint in `'html-in-canvas'` mode; falls back cleanly to `'overlay'` on error. */
  notifyDirty(): void;
  /** Detaches `root` and restores any temporary attributes added to `canvas`. */
  destroy(): void;
}

/**
 * Pure defensive feature check verifying whether `canvas` exposes the experimental
 * HTML-in-canvas (`layoutsubtree` / `requestPaint`) surface. Never throws in Node, JSDOM,
 * Firefox, Safari, or standard Chromium.
 */
export function detectHtmlInCanvasSupport(canvas: HTMLCanvasElement | null | undefined): boolean {
  if (!canvas || typeof canvas !== 'object') return false;
  try {
    const candidate = canvas as ExperimentalCanvasElement;
    if (typeof candidate.requestPaint !== 'function') return false;
    if ('layoutSubtree' in candidate) return true;
    if ('onpaint' in candidate) return true;
    if (typeof candidate.hasAttribute === 'function' && candidate.hasAttribute('layoutsubtree')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Creates a mount adapter for the callout subtree.
 *
 * Selects `'html-in-canvas'` only when `detectHtmlInCanvasSupport(canvas)` is true AND
 * neither `prefersReducedMotion` nor `forcedColors` requires static overlay presentation;
 * otherwise mounts into `overlayHost` in `'overlay'` mode. In both modes, the identical
 * HTML elements remain live inside the DOM accessibility tree (`30-accessibility.md`).
 */
export function createCalloutMountAdapter(
  overlayHost: HTMLElement,
  canvas: HTMLCanvasElement | null,
  prefersReducedMotion: boolean,
  forcedColors: boolean,
): CalloutMountAdapter {
  const doc = overlayHost.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'aw-sc-root';

  let currentMode: CalloutRenderMode = 'overlay';
  let addedLayoutSubtree = false;
  let destroyed = false;

  const restoreCanvasAttr = (): void => {
    if (!addedLayoutSubtree || !canvas) return;
    addedLayoutSubtree = false;
    try {
      canvas.removeAttribute('layoutsubtree');
    } catch {
      // Ignore cleanup errors on detached/mock canvases.
    }
  };

  const attachOverlay = (): void => {
    restoreCanvasAttr();
    currentMode = 'overlay';
    root.dataset.renderMode = 'overlay';
    overlayHost.append(root);
  };

  const wantsHtmlInCanvas =
    !prefersReducedMotion && !forcedColors && canvas !== null && detectHtmlInCanvasSupport(canvas);

  if (wantsHtmlInCanvas && canvas) {
    try {
      const hadAttr =
        typeof canvas.hasAttribute === 'function' && canvas.hasAttribute('layoutsubtree');
      if (!hadAttr && typeof canvas.setAttribute === 'function') {
        canvas.setAttribute('layoutsubtree', '');
        addedLayoutSubtree = true;
      }
      canvas.append(root);
      currentMode = 'html-in-canvas';
      root.dataset.renderMode = 'html-in-canvas';
    } catch {
      attachOverlay();
    }
  } else {
    attachOverlay();
  }

  return {
    get mode(): CalloutRenderMode {
      return currentMode;
    },
    root,
    notifyDirty(): void {
      if (destroyed || currentMode !== 'html-in-canvas' || !canvas) return;
      try {
        (canvas as ExperimentalCanvasElement).requestPaint?.();
      } catch {
        attachOverlay();
      }
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      root.remove();
      restoreCanvasAttr();
    },
  };
}
