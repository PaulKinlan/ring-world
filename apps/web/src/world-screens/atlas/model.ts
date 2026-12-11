// Controller for `web-world-screen-atlas` (#4899, design 44: Screens in the world):
// Reuses the live `apps/web/src/ring-atlas` HTML element without copying, raises/lowers a
// camera-relative tablet pose into `WorldScreensPass`, forwards ray hits to `screen.pointerAt`,
// preserves the existing atlas panel on unsupported platforms, and restores focus on lowering.
import type { RingPos, RingSpec } from '@arcward/core';
import {
  createWorldScreen,
  type WorldScreenHandle,
  type WorldScreenPointerEventType,
  type WorldScreenPointerOptions,
  type WorldScreenRoute,
} from '@arcward/ui';
import {
  createLocalWorldScreensPassMirror,
  type WorldScreenHit,
  type WorldScreenPose,
  type WorldScreensPassLike,
} from './pass-mirror.ts';
import {
  ATLAS_RAISE_DURATION_MS,
  ATLAS_TABLET_HEIGHT_M,
  ATLAS_TABLET_WIDTH_M,
  buildScreenRay,
  clamp01,
  computeAtlasTabletPose,
} from './pose.ts';

const INLINE_ATTR = 'data-aw-world-screen-inline';

export interface AtlasViewState {
  readonly spec: Pick<RingSpec, 'circumferenceM'>;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly fovDeg?: number;
}

export interface WorldScreenAtlasOptions {
  readonly doc: Document;
  readonly canvas?: HTMLCanvasElement | null;
  /** Live atlas element to reuse (defaults to `dialog.aw-atlas-dialog` in `doc`). */
  readonly atlasElement?: HTMLElement | null;
  readonly pass?: WorldScreensPassLike;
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
  const { doc, getView } = options;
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

  const pass = options.pass ?? createLocalWorldScreensPassMirror(getView().spec);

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

  const isReducedMotion = (): boolean => {
    if (typeof options.prefersReducedMotion === 'boolean') return options.prefersReducedMotion;
    try {
      return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  // Capture focus target before opening so lowering cleanly returns focus to the game.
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

  // Create `WorldScreenHandle` with `autoOpenPanel: false` so unsupported platforms keep
  // `ring-atlas`'s native `<dialog.aw-atlas-dialog>` opening intact in place.
  const screen = createWorldScreen({
    element: atlasEl,
    id: 'atlas',
    title: 'Arcward World Atlas',
    widthPx: 512,
    heightPx: 384,
    canvas,
    autoOpenPanel: false,
    prefersReducedMotion: options.prefersReducedMotion,
    forcedUnsupported: options.forcedUnsupported,
  });

  if (screen.supported) {
    atlasEl.setAttribute(INLINE_ATTR, 'true');
  }

  const syncPass = (tProgress: number): void => {
    if (!screen.supported) {
      lastPose = null;
      pass.setScreens([]);
      return;
    }
    if (tProgress <= 0) {
      lastPose = null;
      pass.setScreens([]);
      return;
    }
    const view = getView();
    const pose = computeAtlasTabletPose(view.spec, view.pos, view.look, tProgress);
    lastPose = pose;
    pass.setScreens([
      {
        id: 'atlas',
        pose: { pos: pose.pos, yawRad: pose.yawRad, pitchRad: pose.pitchRad },
        sizeM: [ATLAS_TABLET_WIDTH_M, ATLAS_TABLET_HEIGHT_M],
        texture: screen.textureSource,
        version: screen.textureSource?.version,
      },
    ]);
  };

  const openAtlasDom = (): void => {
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

  // Observe `ring-atlas` opening/closing the shared `<dialog.aw-atlas-dialog>` natively
  // (e.g. via `Alt+Shift+Z` or clicking `[data-panel="ring-atlas"]`).
  const onDialogClose = (): void => {
    if (stopped || syncGuard) return;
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

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver(() => {
      if (stopped || syncGuard) return;
      const opened = isElementOpen(atlasEl);
      if (opened && !targetRaised) {
        if (screen.supported && isModalDialog(atlasEl)) {
          // Convert modal dialog opening cleanly into inline drawable surface rendering.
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
        syncPass(screen.supported ? Math.max(progress, 0.01) : 0);
        options.onStateChange?.({ raised: true, route: screen.route });
      } else if (!opened && targetRaised) {
        targetRaised = false;
        if (!screen.supported || isReducedMotion()) progress = 0;
        else {
          animFrom = progress;
          animStartMs = now();
        }
        syncPass(screen.supported ? progress : 0);
        restoreGameFocus();
        options.onStateChange?.({ raised: false, route: screen.route });
      }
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
    raise,
    lower,
    toggle,
    tick,
    handleCanvasPointer,
    stop(): void {
      if (stopped) return;
      stopped = true;
      observer?.disconnect();
      observer = null;
      atlasEl.removeEventListener('close', onDialogClose);
      pass.setScreens([]);
      if (screen.panelOpen) screen.closePanel();
      if (screen.supported) {
        atlasEl.removeAttribute(INLINE_ATTR);
        atlasEl.removeAttribute('open');
      }
      screen.dispose();
      // Restore reused atlas element back to its original host container cleanly.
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
        else if (previousCanvasTabIndex !== null)
          canvas.setAttribute?.('tabindex', previousCanvasTabIndex);
      }
    },
  };
}
