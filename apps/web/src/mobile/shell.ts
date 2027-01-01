// The mobile shell (task mobile-shell, issue #378): on a phone the page stops behaving like
// a document. It fills the visual viewport, never scrolls, zooms, selects text or shows a
// long-press menu, and a single "Tap to start" asks for full screen, a landscape lock,
// sound and a screen wake lock. Each of those may be refused; a refusal is reported once
// through obs and play goes on. Touch movement and look are another task
// (input-touch-and-drag-look); this only makes the page behave.
//
// Switched on by `flags/mobile-shell.ts`: on devices whose primary pointer is coarse, or
// everywhere with `?flags=mobile-shell`; `?flags=no-mobile-shell` turns it off.
import { obs } from '@arcward/obs';
import { isCoarsePointer } from './coarse-pointer.ts';

export { isCoarsePointer };

/** What can be refused on the start tap. */
export type MobileFeature = 'fullscreen' | 'orientation' | 'wakeLock' | 'audio';

export interface MobileShellOptions {
  /** The element the game draws into: it gets `touch-action: none` and follows the visual viewport. */
  canvas: HTMLElement;
  /** Where the start button and hints go. Default `doc.body`. */
  parent?: HTMLElement;
  /** Starts or resumes sound inside the start tap's user activation. */
  startAudio?: () => unknown;
  /** Reports one event; default `obs.event`. */
  report?: (name: string, data: Record<string, string | number | boolean>) => void;
  /** The window to read viewport, screen and navigator from (tests pass a fake). Default `doc.defaultView`. */
  win?: MobileWindow;
  /** Delay before the portrait hint fades after Start is dismissed (`0` disables auto-hide). */
  portraitHintHideMs?: number;
}

/** The parts of `window` the shell uses, so tests can supply each. */
export interface MobileWindow extends EventTarget {
  readonly visualViewport?: VisualViewportLike | null;
  readonly screen?: { readonly orientation?: OrientationLike };
  readonly navigator?: { readonly wakeLock?: { request(type: 'screen'): Promise<SentinelLike> } };
  readonly innerWidth: number;
  readonly innerHeight: number;
  matchMedia?(query: string): { matches: boolean };
}

interface VisualViewportLike extends EventTarget {
  readonly width: number;
  readonly height: number;
  readonly offsetLeft: number;
  readonly offsetTop: number;
}

interface OrientationLike extends EventTarget {
  readonly type?: string;
  lock?(orientation: 'landscape'): Promise<void>;
}

interface SentinelLike extends EventTarget {
  readonly released: boolean;
  release(): Promise<void>;
}

export interface MobileShell {
  /** Takes everything back off the page: styles, listeners, the button, the hints, the wake lock. */
  dispose(): void;
  /** Runs what the start tap runs (exposed for tests and for a later "resume" button). */
  start(): Promise<Record<MobileFeature, StartResult>>;
}

export type StartResult = 'ok' | 'refused' | 'unsupported' | 'skipped';

/** Text of the start button. */
export const START_LABEL = 'Tap to start';
/** Shown, small, while the phone is held upright. Not a wall: the game runs behind it. */
export const PORTRAIT_HINT = 'Turn your phone sideways for the full view';
/** Delay (ms) before the portrait hint fades out after the start button is dismissed. */
export const PORTRAIT_HINT_AUTO_HIDE_MS = 8_000;
/** Event dispatched on `document` when `.aw-mobile-start` is clicked and removed. */
export const MOBILE_START_DISMISSED_EVENT = 'arcward:mobile-start-dismissed';
const PORTRAIT_HINT_FADE_MS = 200;
/** The viewport meta the shell sets: edge to edge, no zoom. */
export const MOBILE_VIEWPORT =
  'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (
    v !== null &&
    (typeof v === 'object' || typeof v === 'function') &&
    typeof (v as PromiseLike<unknown>).then === 'function'
  );
}

function safeReleaseSentinel(s: SentinelLike | undefined): void {
  if (!s || typeof s.release !== 'function') return;
  try {
    const r = s.release();
    if (isThenable(r)) void Promise.resolve(r).catch(() => {});
  } catch {
    // Isolate synchronous release errors during teardown.
  }
}

const STYLE_ID = 'aw-mobile-shell';
export const MOBILE_SHELL_CSS = `
html, body {
  overscroll-behavior: none;
  overflow: hidden;
  touch-action: manipulation;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
.aw-mobile-canvas { position: fixed; touch-action: none; }
.aw-mobile-start {
  position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center;
  border: 0; margin: 0; padding: 0; background: rgb(10 13 20 / 0.55); color: #f3f6fb;
  font: 600 1.25rem/1.2 system-ui, sans-serif; letter-spacing: 0.02em; touch-action: none;
}
.aw-mobile-start span {
  padding: 0.9rem 1.6rem; border-radius: 999px; border: 1px solid rgb(255 255 255 / 0.28);
  background: rgb(10 13 20 / 0.78);
}
.aw-mobile-start:focus-visible span, .aw-mobile-full:focus-visible, .aw-mobile-hint-dismiss:focus-visible {
  outline: 2px solid #38bdf8; outline-offset: 2px;
}
.aw-mobile-hint {
  position: fixed; left: 50%; top: max(0.75rem, env(safe-area-inset-top)); z-index: 999;
  transform: translateX(-50%); display: flex; align-items: center; justify-content: center; gap: 4px;
  padding: 2px 2px 2px 12px; border-radius: 999px;
  font: 13px/1.3 system-ui, sans-serif; color: #f3f6fb; background: rgb(10 13 20 / 0.78);
  pointer-events: none; white-space: nowrap; transition: opacity 200ms ease-out;
}
.aw-mobile-hint[hidden] { display: none; }
.aw-mobile-hint-fading { opacity: 0; }
.aw-mobile-hint-text { min-width: 0; flex: 1 1 auto; }
.aw-mobile-hint-dismiss {
  flex: 0 0 auto; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 999px;
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; color: inherit; font: 600 16px/1 system-ui, sans-serif;
  pointer-events: auto; touch-action: manipulation; cursor: pointer;
}
.aw-mobile-hint-dismiss:hover { background: rgb(255 255 255 / 0.14); }
.aw-mobile-full {
  position: fixed; z-index: 998; width: 44px; height: 44px; border-radius: 10px;
  right: max(0.6rem, env(safe-area-inset-right)); top: 50%; transform: translateY(-50%);
  border: 1px solid rgb(255 255 255 / 0.28); background: rgb(10 13 20 / 0.6); color: #f3f6fb;
  font: 20px/1 system-ui, sans-serif; touch-action: manipulation;
}
html.aw-clean .aw-mobile-start, body.aw-clean .aw-mobile-start, .aw-clean .aw-mobile-start,
.aw-ui.aw-clean .aw-mobile-start, body:has(.aw-ui.aw-clean) .aw-mobile-start,
html.aw-clean .aw-mobile-hint, body.aw-clean .aw-mobile-hint, .aw-clean .aw-mobile-hint,
.aw-ui.aw-clean .aw-mobile-hint, body:has(.aw-ui.aw-clean) .aw-mobile-hint,
html.aw-clean .aw-mobile-full, body.aw-clean .aw-mobile-full, .aw-clean .aw-mobile-full,
.aw-ui.aw-clean .aw-mobile-full, body:has(.aw-ui.aw-clean) .aw-mobile-full { display: none; }
/* With the phone layout (@arcward/ui adds .aw-phone) the right edge is a thumb zone and
   the top left is free; without it (tablets, ?flags=no-ui-mobile-layout) the Ring panel
   sits at the top left, so the button keeps the middle of the right edge. */
body:has(.aw-ui.aw-phone) .aw-mobile-full {
  left: max(0.6rem, env(safe-area-inset-left)); top: max(0.6rem, env(safe-area-inset-top));
  right: auto; transform: none;
}
/* In portrait phone mode, keep the rotate hint strictly between the top-left fullscreen
   button (.aw-mobile-full) and top-right Menu button (.aw-menu-btn) above .aw-phone-top (#1154).
   Reserve the 16px icon, two 1px borders and 6px clearance. The label, gap and padding
   scale together (76.26px per scale unit with DejaVu Sans, rounded up). */
body:has(.aw-ui.aw-phone) .aw-mobile-hint {
  left: calc(max(0.6rem, env(safe-area-inset-left, 0px)) + 50px);
  right: calc(max(8px, env(safe-area-inset-right, 0px)) + 24px + 77px * clamp(1, var(--aw-ui-scale, 1), 2));
  top: max(8px, env(safe-area-inset-top, 0px));
  transform: none; white-space: normal; text-align: center; gap: 2px;
  font-size: 11px; line-height: 1.2; padding: 2px 2px 2px 8px;
  border-radius: 12px; box-sizing: border-box; max-height: 60px; overflow: hidden;
}
@media (prefers-reduced-motion: reduce) { .aw-mobile-hint { transition: none; } }
@media (forced-colors: active) {
  .aw-mobile-hint { forced-color-adjust: auto; background: Canvas; color: CanvasText; border: 1px solid CanvasText; }
  .aw-mobile-start span, .aw-mobile-full, .aw-mobile-full:hover, .aw-mobile-full:focus-visible,
  .aw-mobile-hint-dismiss, .aw-mobile-hint-dismiss:hover, .aw-mobile-hint-dismiss:focus-visible {
    forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border: 1px solid ButtonText;
  }
  .aw-mobile-start:focus-visible span, .aw-mobile-full:focus-visible, .aw-mobile-hint-dismiss:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

/**
 * Puts the page into phone mode. The caller decides whether to (see `isCoarsePointer` and
 * the `mobile-shell` flag); a desktop page that never calls this is untouched.
 */
export function installMobileShell(doc: Document, opts: MobileShellOptions): MobileShell {
  const safeOpts: Partial<MobileShellOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win = (safeOpts.win ?? doc.defaultView) as MobileWindow;
  const rawReport =
    typeof safeOpts.report === 'function'
      ? safeOpts.report
      : (name: string, data: Record<string, string | number | boolean>) => obs.event(name, data);
  const report = (name: string, data: Record<string, string | number | boolean>): void => {
    try {
      rawReport(name, data);
    } catch {
      // Isolate telemetry errors so mobile shell activation never fails.
    }
  };
  const parent = safeOpts.parent ?? doc.body;
  const canvas = safeOpts.canvas as HTMLElement;
  const undo: Array<() => void> = [];
  const on = (
    target: EventTarget | null | undefined,
    type: string,
    fn: (e: Event) => void,
    o?: AddEventListenerOptions,
  ): void => {
    if (!target) return;
    target.addEventListener(type, fn, o);
    undo.push(() => target.removeEventListener(type, fn, o));
  };

  // Viewport meta: edge to edge (under the notch, with safe-area insets) and no zoom.
  let meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const hadMeta = meta !== null;
  const oldViewport = meta?.content ?? '';
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = 'viewport';
    doc.head.append(meta);
  }
  meta.content = MOBILE_VIEWPORT;
  const viewportMeta = meta;
  undo.push(() => {
    if (hadMeta) viewportMeta.content = oldViewport;
    else viewportMeta.remove();
  });

  // Page styles: no overscroll, no selection, no callout, no tap highlight, no double-tap zoom.
  // Ref-counted so concurrent or re-installed shells never duplicate #aw-mobile-shell or strip styles early.
  let style = doc.getElementById(STYLE_ID);
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = MOBILE_SHELL_CSS;
    style.dataset.refCount = '0';
    doc.head.append(style);
  }
  const prevStyleRefs = Number.parseInt(style.dataset.refCount ?? '0', 10);
  style.dataset.refCount = String(
    (Number.isFinite(prevStyleRefs) && prevStyleRefs > 0 ? prevStyleRefs : 0) + 1,
  );
  const ownedStyle = style;
  undo.push(() => {
    const cur = Number.parseInt(ownedStyle.dataset.refCount ?? '1', 10);
    const next = Math.max(0, (Number.isFinite(cur) ? cur : 1) - 1);
    if (next === 0) ownedStyle.remove();
    else ownedStyle.dataset.refCount = String(next);
  });
  canvas.classList.add('aw-mobile-canvas');
  undo.push(() => canvas.classList.remove('aw-mobile-canvas'));

  // Browsers that ignore user-scalable (Safari) still get no pinch, double tap or long press.
  const stop = (e: Event) => {
    if (e.cancelable) e.preventDefault();
  };
  on(doc, 'gesturestart', stop, { passive: false });
  on(doc, 'dblclick', stop, { passive: false });
  on(canvas, 'contextmenu', stop);
  on(canvas, 'selectstart', stop);
  // Multi-finger moves anywhere never zoom the page; single-finger moves on the canvas
  // never scroll it (touch-action covers Chrome, this covers the rest).
  on(
    doc,
    'touchmove',
    (e) => {
      const t = e as TouchEvent;
      if (t.touches.length > 1 || (t.target instanceof Node && canvas.contains(t.target))) stop(e);
    },
    { passive: false },
  );

  // The canvas follows the visual viewport: one style write per change, so the app's
  // ResizeObserver sends one `resize` message to render per change.
  const saved = {
    left: canvas.style.left,
    top: canvas.style.top,
    width: canvas.style.width,
    height: canvas.style.height,
  };
  let lastSize = '';
  let disposed = false;
  const fit = (): void => {
    if (disposed) return;
    const vv = win.visualViewport;
    const w = vv ? vv.width : win.innerWidth;
    const h = vv ? vv.height : win.innerHeight;
    const rawX = vv ? vv.offsetLeft : 0;
    const rawY = vv ? vv.offsetTop : 0;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    const x = Number.isFinite(rawX) ? rawX : 0;
    const y = Number.isFinite(rawY) ? rawY : 0;
    const key = `${w}x${h}@${x},${y}`;
    if (key === lastSize) return;
    lastSize = key;
    canvas.style.left = `${x}px`;
    canvas.style.top = `${y}px`;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    updatePortraitHint(w, h);
  };
  undo.push(() => Object.assign(canvas.style, saved));
  on(win.visualViewport, 'resize', fit);
  on(win.visualViewport, 'scroll', fit);
  on(win, 'resize', fit);
  on(win.screen?.orientation, 'change', fit);

  // Portrait: a small dismissible hint that auto-fades after Start is dismissed, never a wall.
  const hint = doc.createElement('div');
  hint.className = 'aw-mobile-hint';
  hint.setAttribute('role', 'status');
  const hintText = doc.createElement('span');
  hintText.className = 'aw-mobile-hint-text';
  hintText.textContent = PORTRAIT_HINT;
  const hintDismiss = doc.createElement('button');
  hintDismiss.type = 'button';
  hintDismiss.className = 'aw-mobile-hint-dismiss';
  hintDismiss.setAttribute('aria-label', 'Dismiss rotate hint');
  hintDismiss.textContent = '×';
  hint.append(hintText, hintDismiss);
  hint.hidden = true;
  parent.append(hint);
  const rawHideMs = safeOpts.portraitHintHideMs;
  const hintHideMs =
    typeof rawHideMs === 'number' && Number.isFinite(rawHideMs) && rawHideMs >= 0
      ? Math.min(60_000, rawHideMs)
      : PORTRAIT_HINT_AUTO_HIDE_MS;
  let hintDismissed = false;
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  const clearHintTimer = (): void => {
    if (hintTimer !== null) clearTimeout(hintTimer);
    hintTimer = null;
    hint.classList.remove('aw-mobile-hint-fading');
  };
  const dismissHint = (): void => {
    hintDismissed = true;
    clearHintTimer();
    hint.hidden = true;
  };
  const schedulePortraitHintHide = (): void => {
    if (
      disposed ||
      hintDismissed ||
      hint.hidden ||
      hintHideMs <= 0 ||
      button.isConnected ||
      hintTimer !== null
    ) {
      return;
    }
    hintTimer = setTimeout(() => {
      hintTimer = null;
      if (disposed || hintDismissed || hint.hidden) return;
      if (win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        dismissHint();
        return;
      }
      hint.classList.add('aw-mobile-hint-fading');
      hintTimer = setTimeout(dismissHint, PORTRAIT_HINT_FADE_MS);
    }, hintHideMs);
  };
  on(hintDismiss, 'click', (e) => {
    e.stopPropagation();
    dismissHint();
  });
  undo.push(() => {
    clearHintTimer();
    hint.remove();
  });
  function updatePortraitHint(w: number, h: number): void {
    const show = !hintDismissed && h > w;
    if (!show) clearHintTimer();
    hint.hidden = !show;
    if (show) schedulePortraitHintHide();
  }

  // Full screen again after the player leaves it (Android's back gesture does). With the
  // phone layout it sits in the top left corner: out of both thumb zones (the lower 60% of
  // each side) and clear of the Menu button at the top right (task mobile-integration,
  // #476). Without it, the middle of the right edge, clear of the corner panels (CSS above).
  const full = doc.createElement('button');
  full.type = 'button';
  full.className = 'aw-mobile-full';
  full.setAttribute('aria-label', 'Full screen');
  full.textContent = '⛶';
  full.hidden = true;
  parent.append(full);
  undo.push(() => full.remove());

  // Wake lock: held while visible, re-acquired when the page comes back.
  // At most one lock is held or being asked for; one that arrives after dispose is let go.
  let wantWake = false;
  let sentinel: SentinelLike | undefined;
  let pendingWake: Promise<StartResult> | undefined;
  const acquireWake = (): Promise<StartResult> => {
    if (disposed) return Promise.resolve('skipped');
    if (sentinel && !sentinel.released) return Promise.resolve('ok');
    if (pendingWake) return pendingWake;
    const wl = win.navigator?.wakeLock;
    if (!wl || typeof wl.request !== 'function') return Promise.resolve('unsupported');
    let req: unknown;
    try {
      req = wl.request('screen');
    } catch {
      return Promise.resolve('refused');
    }
    if (!isThenable(req)) return Promise.resolve('refused');
    pendingWake = Promise.resolve(req as PromiseLike<SentinelLike>).then(
      (s) => {
        pendingWake = undefined;
        if (disposed) {
          safeReleaseSentinel(s);
          return 'skipped';
        }
        sentinel = s;
        return 'ok';
      },
      () => {
        pendingWake = undefined;
        return 'refused';
      },
    );
    return pendingWake;
  };
  on(doc, 'visibilitychange', () => {
    if (disposed || !wantWake || doc.visibilityState !== 'visible') return;
    if (sentinel && !sentinel.released) return;
    void acquireWake().then((r) => {
      if (disposed || r === 'ok' || r === 'skipped') return;
      report('mobile.refused', { feature: 'wakeLock', result: r, again: true });
    });
  });
  undo.push(() => {
    wantWake = false;
    disposed = true;
    safeReleaseSentinel(sentinel);
    sentinel = undefined;
  });

  let starting: Promise<Record<MobileFeature, StartResult>> | undefined;
  const start = (): Promise<Record<MobileFeature, StartResult>> => {
    if (disposed) {
      return Promise.resolve({
        fullscreen: 'skipped',
        orientation: 'skipped',
        wakeLock: 'skipped',
        audio: 'skipped',
      });
    }
    if (starting) return starting;
    // Everything that needs the tap's user activation is called before the first await.
    const root = doc.documentElement;
    let fsCall: Promise<StartResult> = Promise.resolve('unsupported');
    if (typeof root?.requestFullscreen === 'function') {
      try {
        const res = root.requestFullscreen({ navigationUI: 'hide' });
        fsCall = isThenable(res)
          ? Promise.resolve(res).then(
              () => 'ok' as const,
              () => 'refused' as const,
            )
          : Promise.resolve('ok');
      } catch {
        fsCall = Promise.resolve('refused');
      }
    }
    let audioCall: Promise<StartResult> = Promise.resolve('skipped');
    if (typeof safeOpts.startAudio === 'function') {
      try {
        const r = safeOpts.startAudio();
        if (isThenable(r)) {
          audioCall = Promise.resolve(r).then(
            () => 'ok' as const,
            () => 'refused' as const,
          );
        } else {
          audioCall = Promise.resolve('ok');
        }
      } catch {
        audioCall = Promise.resolve('refused');
      }
    }
    wantWake = true;
    const wakeCall = acquireWake();
    starting = (async () => {
      try {
        const fullscreen = await fsCall;
        // A refused request fires no fullscreenchange: offer the button right away instead of waiting on wakeLock/audio.
        refreshFullButton();
        // The orientation lock needs full screen first.
        let orientation: StartResult = 'unsupported';
        const lock = win.screen?.orientation?.lock;
        if (disposed) {
          orientation = 'skipped';
        } else if (typeof lock === 'function' && fullscreen === 'ok') {
          try {
            const res = lock.call(win.screen?.orientation, 'landscape');
            orientation = isThenable(res)
              ? await Promise.resolve(res).then(
                  () => 'ok' as const,
                  () => 'refused' as const,
                )
              : 'ok';
          } catch {
            orientation = 'refused';
          }
        } else if (typeof lock === 'function') {
          orientation = 'skipped';
        }
        const [wakeLock, audio] = await Promise.all([wakeCall, audioCall]);
        const results: Record<MobileFeature, StartResult> = {
          fullscreen,
          orientation,
          wakeLock,
          audio,
        };
        if (disposed) return results;
        for (const [feature, result] of Object.entries(results)) {
          if (result === 'refused' || result === 'unsupported') {
            report('mobile.refused', { feature, result });
          }
        }
        report('mobile.started', { ...results });
        return results;
      } finally {
        starting = undefined;
      }
    })();
    return starting;
  };

  // The start step: one tap, then out of the way whatever the browser allowed.
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'aw-mobile-start';
  const label = doc.createElement('span');
  label.textContent = START_LABEL;
  button.append(label);
  parent.append(button);
  undo.push(() => button.remove());
  on(button, 'click', () => {
    button.remove();
    schedulePortraitHintHide();
    try {
      doc.dispatchEvent?.(new Event(MOBILE_START_DISMISSED_EVENT));
    } catch {
      // Isolate listener throws on minimal stub documents.
    }
    void start();
  });
  on(full, 'click', () => {
    full.hidden = true;
    void start();
  });
  function refreshFullButton(): void {
    full.hidden =
      disposed ||
      !doc.documentElement.requestFullscreen ||
      doc.fullscreenElement != null ||
      button.isConnected;
  }
  on(doc, 'fullscreenchange', () => {
    refreshFullButton();
    fit();
  });

  fit();
  report('mobile.shell', { coarse: isCoarsePointer(win) });

  return {
    start,
    dispose() {
      for (const u of undo.splice(0).reverse()) {
        try {
          u();
        } catch {
          // Isolate teardown throws so remaining viewport, style, and listener cleanups run.
        }
      }
    },
  };
}
