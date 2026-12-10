// Runtime controller for `?flags=flythrough-tours` (#2330): drives curated sightseeing tour loops,
// yields smoothly on manual controls, guards `/w/` shared worlds, respects reduced motion & `#5106`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  createTourState,
  jumpTourToStop,
  resolveTourRoute,
  stepTourState,
  type TourPauseReason,
  type TourPlaybackState,
  type TourRouteId,
  type TourSpeed,
} from './model.ts';
import { createFlythroughToursUi, type FlythroughToursUiHandle } from './ui.ts';

export const FLYTHROUGH_TOURS_HOTKEY_CODE = 'KeyZ';

const MANUAL_TAKEOVER_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') != null) return true;
    } catch {
      // Ignore throwing querySelector stubs.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

function isAnyEditableActive(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Fall through to target/activeElement checks.
    }
  }
  if (isEditableKeyTarget(ev.target)) return true;
  try {
    if (isEditableKeyTarget(doc?.activeElement)) return true;
  } catch {
    // Ignore getter errors on stubs.
  }
  return false;
}

/**
 * Shared #5106 hotkey guard for `Shift+Z`.
 * Strictly requires `shiftKey && !altKey && !ctrlKey && !metaKey` so `KeyZ` (`transit`),
 * `Alt+Shift+Z` (`ring-atlas`), and `Ctrl/Meta+Z` (`building`) are never clobbered.
 */
export function shouldIgnoreFlythroughHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== FLYTHROUGH_TOURS_HOTKEY_CODE) return true;
  if (isAnyEditableActive(ev, doc)) return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return false;
}

export interface AttachFlythroughToursOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly reducedMotion?: boolean;
  readonly stepDtS?: number;
  readonly ui?: FlythroughToursUiHandle;
}

export interface FlythroughToursController {
  readonly open: boolean;
  readonly playing: boolean;
  readonly isSharedWorld: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): void;
  selectRoute(routeId: TourRouteId): void;
  setSpeed(speed: TourSpeed): void;
  play(): boolean;
  pause(reason?: TourPauseReason): void;
  togglePlay(): boolean;
  skip(): void;
  step(dtS?: number): void;
  snapshot(): TourPlaybackState | null;
  stop(): void;
}

export function attachFlythroughTours(
  app: App,
  options: AttachFlythroughToursOptions = {},
): FlythroughToursController {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);
  const pathname = options.pathname ?? win?.location?.pathname;
  const sharedWorld = isSharedWorldPath(pathname);

  let stopped = false;
  let rafId = 0;
  let flyModeSent = false;
  let currentSpec = app.spec;
  let currentRouteId: TourRouteId | undefined;
  let state: TourPlaybackState | null = currentSpec
    ? createTourState(resolveTourRoute(currentSpec))
    : null;
  let lastTeleportStop = -1;

  const isReducedMotion = (): boolean => {
    if (options.reducedMotion !== undefined) return options.reducedMotion;
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };

  const applyPose = (nextState: TourPlaybackState): void => {
    if (stopped || sharedWorld || !app.sim) return;
    try {
      if (!flyModeSent) {
        flyModeSent = true;
        app.sim.send({ v: 1, type: 'setMode', mode: 'fly' });
      }
      app.sim.send({
        v: 1,
        type: 'teleport',
        pos: nextState.pos,
        look: [nextState.look[0], nextState.look[1]],
      });
    } catch {
      // Ignore sim send failures during teardown.
    }
  };

  const syncUi = (note?: string): void => {
    if (stopped || !state) return;
    ui?.update(state, note);
  };

  const pause = (reason: TourPauseReason = 'user'): void => {
    if (stopped || !state) return;
    if (!state.playing && state.pauseReason === reason) return;
    state = { ...state, playing: false, pauseReason: reason };
    if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    syncUi();
  };

  const scheduleTick = (): void => {
    if (stopped || !state?.playing || !win || typeof win.requestAnimationFrame !== 'function') {
      return;
    }
    if (doc?.visibilityState === 'hidden') return;
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped || !state?.playing) return;
      step(options.stepDtS ?? 1 / 60);
      if (state.playing) scheduleTick();
    });
  };

  const play = (): boolean => {
    if (stopped || !state) return false;
    if (sharedWorld || !app.sim) {
      state = {
        ...state,
        playing: false,
        pauseReason: sharedWorld ? 'shared-world' : 'user',
      };
      syncUi();
      return false;
    }
    state = { ...state, playing: true, pauseReason: null };
    lastTeleportStop = state.legIndex;
    applyPose(state);
    try {
      obs.event('hud.flythrough_tours.play', { routeId: state.route.id, speed: state.speed });
    } catch {
      // Ignore telemetry failure.
    }
    syncUi();
    scheduleTick();
    return true;
  };

  const togglePlay = (): boolean => {
    if (state?.playing) {
      pause('user');
      return false;
    }
    return play();
  };

  const skip = (): void => {
    if (stopped || !state) return;
    state = jumpTourToStop(state, state.legIndex + 1);
    lastTeleportStop = state.legIndex;
    if (!sharedWorld && app.sim) applyPose(state);
    syncUi();
  };

  const selectRoute = (routeId: TourRouteId): void => {
    if (stopped || !currentSpec) return;
    currentRouteId = routeId;
    const wasPlaying = state?.playing ?? false;
    const speed = state?.speed ?? 1;
    state = createTourState(resolveTourRoute(currentSpec, routeId), { playing: false, speed });
    lastTeleportStop = 0;
    if (wasPlaying) {
      play();
    } else {
      syncUi();
    }
  };

  const setSpeed = (speed: TourSpeed): void => {
    if (stopped || !state) return;
    state = { ...state, speed };
    syncUi();
  };

  const step = (dtS = 1 / 60): void => {
    if (stopped || !state?.playing) return;
    const prevStop = state.legIndex;
    state = stepTourState(state, dtS);
    const reduced = isReducedMotion();
    if (!reduced || state.legIndex !== lastTeleportStop || prevStop !== state.legIndex) {
      lastTeleportStop = state.legIndex;
      applyPose(state);
    }
    syncUi();
  };

  const ui =
    options.ui ??
    (doc && typeof doc.createElement === 'function'
      ? createFlythroughToursUi({
          doc,
          onToggleOpen(open) {
            openState = open;
            if (open) syncUi();
            try {
              obs.event('hud.flythrough_tours.toggle', { open });
            } catch {
              // Ignore telemetry failure.
            }
          },
          onSelectRoute: selectRoute,
          onTogglePlay: () => {
            togglePlay();
          },
          onSkipStop: skip,
          onSelectSpeed: setSpeed,
        })
      : null);

  let openState = ui ? ui.isOpen() : true;

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    const current = ui ? ui.isOpen() : openState;
    if (current === clean && openState === clean) return;
    openState = clean;
    ui?.setOpen(openState);
    try {
      obs.event('hud.flythrough_tours.toggle', { open: openState });
    } catch {
      // Ignore telemetry failure.
    }
    if (openState) syncUi();
  };

  const toggleOpen = (): void => {
    setOpen(!(ui ? ui.isOpen() : openState));
  };

  const onKeydown = (ev: KeyboardEvent): void => {
    if (stopped) return;

    // Auto-yield immediately if the player grabs flight/movement keys during playback
    // (allowing Space to activate focused buttons inside our own tour bar).
    const insideOwnUi = Boolean(
      ui &&
        ev.target &&
        typeof ui.root.contains === 'function' &&
        ui.root.contains(ev.target as Node),
    );
    if (
      state?.playing &&
      MANUAL_TAKEOVER_CODES.has(ev.code) &&
      !(insideOwnUi && ev.code === 'Space') &&
      !isAnyEditableActive(ev, doc)
    ) {
      pause('manual-input');
      return;
    }

    if (
      ev.code === 'Escape' &&
      !ev.altKey &&
      !ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.isComposing &&
      ev.keyCode !== 229 &&
      !hasCleanModeActive(doc) &&
      !isModalBlocked(doc)
    ) {
      const active = doc?.activeElement;
      if (
        ui?.isOpen() &&
        active &&
        typeof ui.root.contains === 'function' &&
        ui.root.contains(active)
      ) {
        ev.preventDefault();
        setOpen(false);
      }
      return;
    }

    if (shouldIgnoreFlythroughHotkey(ev, doc)) return;
    ev.preventDefault();
    toggleOpen();
  };
  win?.addEventListener?.('keydown', onKeydown, true);

  const onPointerDown = (ev: PointerEvent): void => {
    if (stopped || !state?.playing) return;
    const target = ev.target as Node | null;
    if (ui && target && typeof ui.root.contains === 'function' && ui.root.contains(target)) {
      return;
    }
    pause('manual-input');
  };
  win?.addEventListener?.('pointerdown', onPointerDown);

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.visibilityState === 'hidden') {
      if (state?.playing) pause('hidden');
      return;
    }
    syncUi();
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const unsubRing =
    app.onRingChange?.((next) => {
      if (stopped) return;
      currentSpec = next.spec;
      flyModeSent = false;
      const speed = state?.speed ?? 1;
      state = createTourState(resolveTourRoute(currentSpec, currentRouteId), {
        playing: false,
        speed,
      });
      syncUi();
    }) ?? null;

  syncUi();

  return {
    get open() {
      return ui ? ui.isOpen() : openState;
    },
    get playing() {
      return Boolean(state?.playing);
    },
    get isSharedWorld() {
      return sharedWorld;
    },
    setOpen,
    toggleOpen,
    selectRoute,
    setSpeed,
    play,
    pause,
    togglePlay,
    skip,
    step,
    snapshot: () => state,
    stop() {
      if (stopped) return;
      stopped = true;
      openState = false;
      if (state?.playing) state = { ...state, playing: false, pauseReason: 'user' };
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      unsubRing?.();
      win?.removeEventListener?.('keydown', onKeydown, true);
      win?.removeEventListener?.('pointerdown', onPointerDown);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      ui?.destroy();
    },
  };
}
