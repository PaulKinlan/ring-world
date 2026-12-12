// Controller for `web-world-screen-atlas` (#4899, design 44: Screens in the world):
// Reuses the live `apps/web/src/ring-atlas` HTML element without copying, poses a hand-held tablet
// relative to the camera using `@arcward/render` (`WorldScreenInput`, `hitWorldScreen`), streams
// frames to the Render Worker over `renderPort`, preserves native atlas opening when unsupported,
// and returns focus cleanly to the game on lowering.
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import {
  hitWorldScreen,
  type WorldScreenHit,
  type WorldScreenInput,
  type WorldScreenPose,
  type WorldScreenRay,
} from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import {
  createWorldScreen,
  type WorldScreenHandle,
  type WorldScreenPointerEventType,
  type WorldScreenPointerOptions,
  type WorldScreenRoute,
} from '@arcward/ui';
import type { WorldScreenBridgeDesc, WorldScreensPortPayload } from '../render-bridge.ts';
import {
  ATLAS_RAISE_DURATION_MS,
  ATLAS_TABLET_HEIGHT_M,
  ATLAS_TABLET_WIDTH_M,
  buildScreenRay,
  clamp01,
  computeAtlasTabletPose,
} from './pose.ts';

const INLINE_ATTR = 'data-aw-world-screen-inline';

export const WORLD_SCREEN_ATLAS_CSS = `
dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"] {
  position: static;
  margin: 0;
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  box-sizing: border-box;
  overflow: auto;
}
dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"][open] {
  display: block;
}
html.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"],
body.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"],
.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"],
.aw-ui.aw-clean dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"],
body:has(.aw-ui.aw-clean) dialog.aw-atlas-dialog[data-aw-world-screen-inline="true"] {
  display: none;
}
`;

export interface AtlasViewState {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly fovDeg?: number;
}

export interface WorldScreensPassTarget {
  setScreens(screens: readonly WorldScreenBridgeDesc[]): void;
  hitScreen(ray: WorldScreenRay, maxDistanceM?: number): WorldScreenHit | null;
}

export interface WorldScreenAtlasOptions {
  readonly doc: Document;
  /** Visible game `<canvas>` for pointer bounds and focus restoration on lowering. */
  readonly canvas?: HTMLCanvasElement | null;
  /** Dedicated drawable host `<canvas>` when separate from `canvas` (Route 3 worker bridge). */
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  /** Render worker port for streaming `ElementImage` frames and poses. */
  readonly renderPort?: MessagePort | null;
  /** Live atlas element to reuse (defaults to `dialog.aw-atlas-dialog` in `doc`). */
  readonly atlasElement?: HTMLElement | null;
  readonly pass?: WorldScreensPassTarget;
  readonly getView: () => AtlasViewState;
  readonly exitPointerLock?: () => void;
  readonly prefersReducedMotion?: boolean;
  readonly forcedUnsupported?: boolean;
  readonly now?: () => number;
  readonly onStateChange?: (state: {
    readonly raised: boolean;
    readonly route: WorldScreenRoute;
  }) => void;
}

export interface WorldScreenAtlasController {
  readonly screen: WorldScreenHandle;
  readonly atlasElement: HTMLElement;
  isRaised(): boolean;
  getRaiseProgress(): number;
  getPose(): WorldScreenPose | null;
  getRoute(): WorldScreenRoute;
  syncOpenFromElement(): void;
  raise(): boolean;
  lower(): boolean;
  toggle(): boolean;
  tick(nowMs?: number): void;
  handleCanvasPointer(
    clientX: number,
    clientY: number,
    type: WorldScreenPointerEventType,
    options?: WorldScreenPointerOptions,
  ): WorldScreenHit | null;
  stop(): void;
}

function nowClock(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function isDialogEl(el: Element | null | undefined): el is HTMLDialogElement {
  return Boolean(el && el.tagName?.toUpperCase() === 'DIALOG');
}

function isElementOpen(el: HTMLElement): boolean {
  if (isDialogEl(el)) return Boolean(el.open || el.hasAttribute('open'));
  return !el.hasAttribute('hidden');
}

function isCleanView(doc: Document): boolean {
  try {
    return Boolean(
      doc.documentElement?.classList?.contains?.('aw-clean') ||
        doc.body?.classList?.contains?.('aw-clean') ||
        doc.querySelector?.('.aw-ui.aw-clean'),
    );
  } catch {
    return false;
  }
}

function isModalDialog(el: HTMLElement): el is HTMLDialogElement {
  if (!isDialogEl(el)) return false;
  try {
    return typeof el.matches === 'function' && el.matches(':modal');
  } catch {
    return false;
  }
}

/**
 * Finds an existing live atlas element (`dialog.aw-atlas-dialog` from `apps/web/src/ring-atlas`)
 * without cloning or inventing duplicate atlas markup.
 */
export function findLiveAtlasElement(doc: Document): HTMLElement | null {
  try {
    const dialog = doc.querySelector?.('dialog.aw-atlas-dialog');
    if (!dialog) return null;
    const ctor = doc.defaultView?.HTMLElement;
    if (ctor && dialog instanceof ctor) return dialog;
    return dialog as HTMLElement;
  } catch {
    // Fallback to null if document queries throw in synthetic hosts.
  }
  return null;
}

export function createWorldScreenAtlasController(
  options: WorldScreenAtlasOptions,
): WorldScreenAtlasController {
  const { doc, getView, renderPort } = options;
  const atlasEl = options.atlasElement ?? findLiveAtlasElement(doc);
  if (!atlasEl) {
    throw new Error('world-screen-atlas: live ring-atlas element not found');
  }

  const now = options.now ?? nowClock;
  const canvas =
    options.canvas !== undefined
      ? options.canvas
      : ((doc.querySelector?.('canvas[content="drawable"], canvas[layoutsubtree]') ??
          doc.querySelector?.('canvas') ??
          null) as HTMLCanvasElement | null);
  const surfaceCanvas = options.surfaceCanvas !== undefined ? options.surfaceCanvas : canvas;

  let activeDescs: readonly WorldScreenBridgeDesc[] = [];
  const pass: WorldScreensPassTarget = options.pass ?? {
    setScreens(screens) {
      activeDescs = screens;
    },
    hitScreen(ray, maxDistanceM) {
      const inputs: WorldScreenInput[] = activeDescs.map((d) => ({
        id: d.id,
        pose: d.pose,
        sizeM: d.sizeM,
        texture: null as unknown as GPUTexture,
        version: d.version,
      }));
      return hitWorldScreen(getView().spec, ray, inputs, maxDistanceM);
    },
  };

  const originalParent = atlasEl.parentNode;
  const originalNextSibling = atlasEl.nextSibling;
  const hadCanvasTabIndex = canvas ? (canvas.hasAttribute?.('tabindex') ?? false) : false;
  const previousCanvasTabIndex =
    hadCanvasTabIndex && canvas ? canvas.getAttribute?.('tabindex') : null;

  let stopped = false;
  let targetRaised = false;
  let progress = 0;
  let animFrom = 0;
  let animStartMs: number | null = null;
  let lastPose: WorldScreenPose | null = null;
  let syncGuard = false;
  let previousFocusEl: HTMLElement | null = null;
  let lastRingKey: RingKey = ringKey(getView().spec);

  const postPort = (msg: WorldScreensPortPayload, transfer?: Transferable[]): void => {
    if (!renderPort) return;
    try {
      if (transfer && transfer.length > 0) renderPort.postMessage(msg, transfer);
      else renderPort.postMessage(msg);
    } catch {
      // Ignore closed/stub MessagePort errors cleanly.
    }
  };

  const isReducedMotion = (): boolean => {
    if (typeof options.prefersReducedMotion === 'boolean') return options.prefersReducedMotion;
    try {
      return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  const capturePreOpenFocus = (): void => {
    const active = doc.activeElement as HTMLElement | null;
    if (
      active &&
      active !== doc.body &&
      active !== doc.documentElement &&
      !atlasEl.contains(active) &&
      active.getAttribute?.('data-panel') !== 'ring-atlas'
    ) {
      previousFocusEl = active;
    } else if (canvas) {
      previousFocusEl = canvas;
    }
  };

  const restoreGameFocus = (): void => {
    if (stopped || isCleanView(doc)) return;
    if (canvas) {
      if (typeof canvas.tabIndex !== 'number' || canvas.tabIndex < 0) {
        canvas.tabIndex = -1;
      }
      try {
        canvas.focus?.({ preventScroll: true });
        return;
      } catch {
        try {
          canvas.focus?.();
          return;
        } catch {
          // Fall through to previousFocusEl.
        }
      }
    }
    if (
      previousFocusEl &&
      previousFocusEl.isConnected !== false &&
      !atlasEl.contains(previousFocusEl)
    ) {
      try {
        previousFocusEl.focus?.({ preventScroll: true });
      } catch {
        // Ignore synthetic focus failures.
      }
    }
  };

  const screen = createWorldScreen({
    element: atlasEl,
    id: 'atlas',
    title: 'Arcward World Atlas',
    widthPx: 512,
    heightPx: 384,
    canvas: surfaceCanvas,
    autoOpenPanel: false,
    prefersReducedMotion: options.prefersReducedMotion,
    forcedUnsupported: options.forcedUnsupported,
  });

  if (screen.supported) {
    atlasEl.setAttribute(INLINE_ATTR, 'true');
  }

  // Forward freshly captured HTML-in-canvas frames directly inside `'paint'` callbacks.
  const offSourceUpdate = screen.textureSource?.onUpdate(() => {
    if (stopped || !renderPort || !screen.textureSource) return;
    const frame = screen.textureSource.captureFrame();
    if (!frame) return;
    lastRingKey = ringKey(getView().spec);
    postPort({ type: 'uploadFrame', ringKey: lastRingKey, frame }, [...frame.transferables]);
  });

  const syncPass = (tProgress: number): void => {
    const currentRk = ringKey(getView().spec);
    lastRingKey = currentRk;
    if (!screen.supported || tProgress <= 0) {
      lastPose = null;
      pass.setScreens([]);
      postPort({ type: 'setScreens', ringKey: currentRk, screens: [] });
      return;
    }
    const view = getView();
    const computed = computeAtlasTabletPose(view.spec, view.pos, view.look, tProgress);
    const pose: WorldScreenPose = {
      pos: computed.pos,
      yawRad: computed.yawRad,
      pitchRad: computed.pitchRad,
    };
    lastPose = pose;
    const screens: readonly WorldScreenBridgeDesc[] = [
      {
        id: 'atlas',
        pose,
        sizeM: [ATLAS_TABLET_WIDTH_M, ATLAS_TABLET_HEIGHT_M],
        version: screen.textureSource?.version,
      },
    ];
    pass.setScreens(screens);
    postPort({ type: 'setScreens', ringKey: currentRk, screens });
  };

  const openAtlasDom = (): void => {
    if (isCleanView(doc)) return;
    syncGuard = true;
    try {
      if (screen.supported) {
        if (isModalDialog(atlasEl)) {
          try {
            atlasEl.close();
          } catch {
            // Ignore close failures on synthetic dialogs.
          }
        }
        atlasEl.setAttribute('open', '');
        screen.paintNow();
      } else if (isDialogEl(atlasEl)) {
        if (!atlasEl.open && !atlasEl.hasAttribute('open')) {
          try {
            if (typeof atlasEl.showModal === 'function') atlasEl.showModal();
            else atlasEl.setAttribute('open', '');
          } catch {
            atlasEl.setAttribute('open', '');
          }
        }
      } else {
        screen.openAsPanel();
      }
    } finally {
      syncGuard = false;
    }
  };

  const closeAtlasDom = (): void => {
    syncGuard = true;
    try {
      screen.blur();
      if (isDialogEl(atlasEl)) {
        try {
          if (
            typeof atlasEl.close === 'function' &&
            (atlasEl.open || atlasEl.hasAttribute('open'))
          ) {
            atlasEl.close();
          }
        } catch {
          // Ignore close errors.
        }
        atlasEl.removeAttribute('open');
      } else if (screen.panelOpen) {
        screen.closePanel();
      }
    } finally {
      syncGuard = false;
    }
  };

  const tick = (atMs = now()): void => {
    if (stopped || !screen.supported) return;
    const goal = targetRaised ? 1 : 0;
    if (progress === goal) {
      animStartMs = null;
      syncPass(progress);
      return;
    }
    if (isReducedMotion()) {
      progress = goal;
      animStartMs = null;
      if (progress === 0) closeAtlasDom();
      syncPass(progress);
      return;
    }
    if (animStartMs === null) {
      animStartMs = atMs;
      animFrom = progress;
    }
    const elapsed = Math.max(0, atMs - animStartMs);
    const t = clamp01(elapsed / ATLAS_RAISE_DURATION_MS);
    progress = clamp01(animFrom + (goal - animFrom) * t);
    if (t >= 1) {
      progress = goal;
      animStartMs = null;
      if (progress === 0) closeAtlasDom();
    }
    syncPass(progress);
  };

  const raise = (): boolean => {
    if (stopped || isCleanView(doc)) return false;
    if (!targetRaised) capturePreOpenFocus();
    targetRaised = true;
    try {
      options.exitPointerLock?.();
    } catch {
      // Ignore pointer lock release errors.
    }
    openAtlasDom();

    if (!screen.supported) {
      progress = 1;
      options.onStateChange?.({ raised: true, route: screen.route });
      return true;
    }

    if (isReducedMotion()) {
      progress = 1;
      animStartMs = null;
    } else {
      animFrom = progress;
      animStartMs = now();
    }
    syncPass(progress > 0 ? progress : 0.01);
    options.onStateChange?.({ raised: true, route: screen.route });
    return true;
  };

  const lower = (): boolean => {
    if (stopped) return false;
    const wasActive = targetRaised || progress > 0 || isElementOpen(atlasEl);
    targetRaised = false;

    if (!screen.supported) {
      progress = 0;
      closeAtlasDom();
      syncPass(0);
      if (wasActive) restoreGameFocus();
      options.onStateChange?.({ raised: false, route: screen.route });
      return wasActive;
    }

    if (isReducedMotion() || progress === 0) {
      progress = 0;
      animStartMs = null;
      closeAtlasDom();
      syncPass(0);
    } else {
      animFrom = progress;
      animStartMs = now();
      screen.blur();
    }
    if (wasActive) restoreGameFocus();
    options.onStateChange?.({ raised: false, route: screen.route });
    return wasActive;
  };

  const toggle = (): boolean => (targetRaised ? !lower() : raise());

  const onDialogClose = (): void => {
    // Ignore stale async `'close'` events when switching modal dialog -> inline `[open]`.
    if (stopped || syncGuard || isElementOpen(atlasEl)) return;
    targetRaised = false;
    if (!screen.supported || isReducedMotion()) {
      progress = 0;
      syncPass(0);
    } else {
      animFrom = progress;
      animStartMs = now();
    }
    restoreGameFocus();
    options.onStateChange?.({ raised: false, route: screen.route });
  };
  atlasEl.addEventListener('close', onDialogClose);

  const syncOpenFromElement = (): void => {
    if (stopped || syncGuard) return;
    const opened = isElementOpen(atlasEl);
    if (opened && !targetRaised) {
      if (screen.supported && isModalDialog(atlasEl)) {
        syncGuard = true;
        try {
          atlasEl.close();
          atlasEl.setAttribute('open', '');
        } catch {
          // Ignore synthetic errors.
        } finally {
          syncGuard = false;
        }
      }
      capturePreOpenFocus();
      targetRaised = true;
      if (!screen.supported || isReducedMotion()) progress = 1;
      else {
        animFrom = progress;
        animStartMs = now();
      }
      if (screen.supported) screen.paintNow();
      syncPass(screen.supported ? Math.max(progress, 0.01) : 0);
      options.onStateChange?.({ raised: true, route: screen.route });
    } else if (!opened && targetRaised) {
      lower();
    }
  };

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver(() => {
      syncOpenFromElement();
    });
    observer.observe(atlasEl, { attributes: true, attributeFilter: ['open', 'hidden'] });
  }

  const handleCanvasPointer = (
    clientX: number,
    clientY: number,
    type: WorldScreenPointerEventType,
    pointerOpts?: WorldScreenPointerOptions,
  ): WorldScreenHit | null => {
    if (stopped || !screen.supported || progress <= 0 || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const view = getView();
    const ray = buildScreenRay(clientX, clientY, rect, view.pos, view.look, view.fovDeg ?? 80);
    const hit = pass.hitScreen(ray);
    if (hit?.id !== 'atlas') return null;
    screen.pointerAt(hit.u, hit.v, type, pointerOpts);
    if (type === 'click') screen.paintNow();
    return hit;
  };

  return {
    screen,
    atlasElement: atlasEl,
    isRaised: () => targetRaised,
    getRaiseProgress: () => progress,
    getPose: () => lastPose,
    getRoute: () => screen.route,
    syncOpenFromElement,
    raise,
    lower,
    toggle,
    tick,
    handleCanvasPointer,
    stop(): void {
      if (stopped) return;
      stopped = true;
      offSourceUpdate?.();
      observer?.disconnect();
      observer = null;
      atlasEl.removeEventListener('close', onDialogClose);
      pass.setScreens([]);
      postPort({ type: 'clear' });
      if (screen.panelOpen) screen.closePanel();
      if (screen.supported) {
        atlasEl.removeAttribute(INLINE_ATTR);
        atlasEl.removeAttribute('open');
      }
      screen.dispose();
      if (originalParent && atlasEl.parentNode !== originalParent) {
        try {
          if (originalNextSibling && originalNextSibling.parentNode === originalParent) {
            originalParent.insertBefore(atlasEl, originalNextSibling);
          } else {
            originalParent.appendChild(atlasEl);
          }
        } catch {
          // Ignore teardown re-parenting errors in synthetic DOMs.
        }
      }
      if (canvas) {
        if (!hadCanvasTabIndex) canvas.removeAttribute?.('tabindex');
        else if (previousCanvasTabIndex !== null) {
          canvas.setAttribute?.('tabindex', previousCanvasTabIndex);
        }
      }
    },
  };
}
