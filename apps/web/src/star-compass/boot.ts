// Lazy-loaded `?flags=star-compass` Ringworld Celestial Astrolabe & Star-Compass controller (issue #736).
// Zero default-bundle impact (dynamically imported only when `?flags=star-compass` is active).
// Polls current/live view at 4 Hz with reused `@arcward/light` scratch state, dispatches
// `arcward:star-compass` CustomEvents, guards `Alt+Shift+C` across Shadow DOM / IME / modals /
// Clean View, and copies astronomical Ring-Address fixes cleanly.

import type { RingPos, RingSpec } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { computeStarCompass, type StarCompassSnapshot } from './astrolabe.ts';
import { createStarCompassUi, type StarCompassUi } from './ui.ts';

/** CustomEvent name dispatched whenever the Star-Compass sample updates. */
export const STAR_COMPASS_EVENT = 'arcward:star-compass';

/** Default Star-Compass poll cadence (250 ms = 4 Hz). */
export const STAR_COMPASS_POLL_MS = 250;

const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface StarCompassControllerSnapshot extends StarCompassSnapshot {
  readonly ringKey: string;
  readonly visible: boolean;
}

export interface StarCompassController {
  readonly visible: boolean;
  readonly lastSnapshot: StarCompassControllerSnapshot | null;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  copyFix(): Promise<boolean>;
  sampleNow(): StarCompassControllerSnapshot | null;
  stop(): void;
}

export interface AttachStarCompassOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialVisible?: boolean;
  readonly copyText?: (text: string) => Promise<void>;
}

/**
 * Guards `Alt+Shift+C` against IME composition (`isComposing` / `keyCode === 229`), Shadow DOM &
 * light DOM editable controls (`composedPath()[0]`), `[aria-modal="true"]:not([hidden])`,
 * `<dialog open>`, repeats, wrong modifiers, and Clean View (`.aw-clean` / `.aw-ui.aw-clean`).
 */
export function shouldIgnoreStarCompassHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'KeyC') return true;
  const composedTarget = typeof e.composedPath === 'function' ? e.composedPath()[0] : undefined;
  const primaryTarget = (composedTarget ?? e.target) as EventTarget | null;
  if (isEditableKeyTarget(primaryTarget) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  try {
    if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    if (
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.querySelector?.('.aw-ui.aw-clean') != null
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeObsEvent(name: string, fields?: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry errors so HUD controls remain responsive.
  }
}

/** Attaches the Ringworld Celestial Astrolabe & Star-Compass HUD controller to `app`. */
export function attachStarCompass(
  app: App,
  opts: AttachStarCompassOptions = {},
): StarCompassController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = opts.intervalMs ?? STAR_COMPASS_POLL_MS;
  const copyText =
    opts.copyText ??
    (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function'
      ? (text: string) => navigator.clipboard.writeText(text)
      : undefined);

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = app.address?.ring ?? '';
  let lastSnapshot: StarCompassControllerSnapshot | null = null;
  const lightScratch = createLightSample();

  let ui: StarCompassUi | null = null;

  function setVisible(next: boolean): void {
    if (stopped) return;
    const coerced = Boolean(next);
    if (coerced !== visible) {
      visible = coerced;
      safeObsEvent('star_compass.toggle', { visible });
    }
    ui?.setVisible(visible);
  }

  function toggleVisible(): void {
    if (stopped) return;
    setVisible(!visible);
  }

  async function copyFix(): Promise<boolean> {
    if (stopped) return false;
    const snap = lastSnapshot ?? sampleNow();
    if (!snap) return false;
    if (!copyText) {
      ui?.setStatus(`Fix ready: ${snap.fix.clock}`);
      return false;
    }
    try {
      await copyText(snap.fix.summaryLine);
      if (!stopped) {
        ui?.setStatus(`Copied astronomical fix (${snap.fix.clock})`);
        safeObsEvent('star_compass.copy_fix', { ringKey: activeRingKey });
      }
      return true;
    } catch {
      if (!stopped) {
        ui?.setStatus('Clipboard unavailable for fix copy');
      }
      return false;
    }
  }

  if (doc) {
    ui = createStarCompassUi({
      doc,
      initialVisible: visible,
      onToggle: toggleVisible,
      onCopyFix: () => void copyFix(),
    });
  }

  function sampleNow(): StarCompassControllerSnapshot | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      activeSpec = app.spec;
      activeRingKey = app.address?.ring ?? '';
    }
    if (!activeSpec) return null;

    const curView = app.readCurrentView?.() ?? null;
    const liveView = curView ? null : app.readLiveView?.();
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const rawLook = curView?.look ?? liveView?.look ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const look: readonly [number, number] =
      rawLook && Number.isFinite(rawLook[0]) && Number.isFinite(rawLook[1])
        ? [rawLook[0], rawLook[1]]
        : [0, 0];
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;
    const origin = typeof win?.location?.origin === 'string' ? win.location.origin : '';

    const astrolabe = computeStarCompass(activeSpec, pos, look, timeS, {
      address: app.address,
      origin,
      scratch: lightScratch,
    });

    ui?.update(astrolabe, visible);

    const snap: StarCompassControllerSnapshot = {
      ...astrolabe,
      ringKey: activeRingKey,
      visible,
    };
    lastSnapshot = snap;

    if (win && typeof CustomEvent !== 'undefined') {
      win.dispatchEvent(
        new CustomEvent<StarCompassControllerSnapshot>(STAR_COMPASS_EVENT, { detail: snap }),
      );
    }
    return snap;
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreStarCompassHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = next.spec;
    activeRingKey = next.address?.ring ?? '';
    ui?.setStatus('');
    sampleNow();
  });

  const timer =
    intervalMs > 0
      ? setInterval(() => {
          sampleNow();
        }, intervalMs)
      : null;

  sampleNow();

  return {
    get visible() {
      return visible;
    },
    get lastSnapshot() {
      return lastSnapshot;
    },
    setVisible,
    toggleVisible,
    copyFix,
    sampleNow,
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      win?.removeEventListener('keydown', onKeyDown);
      unsubRing?.();
      ui?.destroy();
      ui = null;
      activeSpec = undefined;
      lastSnapshot = null;
    },
  };
}
