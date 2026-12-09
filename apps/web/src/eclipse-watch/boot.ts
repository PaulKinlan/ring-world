// Lazy-loaded `?flags=eclipse-watch` Shadow-Square Eclipse & Solar-Day controller (issue #736).
// Zero default-bundle impact (dynamically imported only when `?flags=eclipse-watch` is active).
// Polls current/live view at 4 Hz with reused `@arcward/light` scratch state, dispatches
// `arcward:eclipse-watch` CustomEvents, guards `Shift+I` across Shadow DOM / modal dialogs /
// Clean View, and emits `obs.event` telemetry on phase & alert transitions.

import type { RingPos, RingSpec } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type EclipsePrediction,
  PENUMBRA_WARNING_LEAD_S,
  predictEclipseAtPos,
  type SolarPhaseId,
} from './predictor.ts';
import { createEclipseWatchUi, type EclipseWatchUi } from './ui.ts';

/** CustomEvent name dispatched whenever the eclipse predictor sample updates. */
export const ECLIPSE_WATCH_EVENT = 'arcward:eclipse-watch';

/** Default eclipse watch poll interval (250 ms = 4 Hz). */
export const ECLIPSE_WATCH_POLL_MS = 250;

const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface EclipseWatchSnapshot extends EclipsePrediction {
  readonly ringKey: string;
  readonly visible: boolean;
}

export interface EclipseWatchController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  sampleNow(): EclipseWatchSnapshot | null;
  stop(): void;
}

export interface AttachEclipseWatchOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly warningLeadS?: number;
  readonly initialVisible?: boolean;
}

/**
 * Guards `Shift+I` against open modal dialogs (including `[aria-modal="true"]:not([hidden])`),
 * Shadow DOM & light DOM editable targets (`composedPath()[0]`), IME composition, conflicting
 * modifiers, repeats, and Clean View (`.aw-clean`).
 */
export function shouldIgnoreEclipseHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyI') return true;
  const composedTarget = typeof e.composedPath === 'function' ? e.composedPath()[0] : undefined;
  const primaryTarget = (composedTarget ?? e.target) as EventTarget | null;
  if (isEditableKeyTarget(primaryTarget) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') !== null) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.querySelector?.('.aw-ui.aw-clean') !== null
  ) {
    return true;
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

/** Attaches the Shadow-Square Eclipse & Solar-Day HUD controller to `app`. */
export function attachEclipseWatch(
  app: App,
  opts: AttachEclipseWatchOptions = {},
): EclipseWatchController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = opts.intervalMs ?? ECLIPSE_WATCH_POLL_MS;
  const warningLeadS = opts.warningLeadS ?? PENUMBRA_WARNING_LEAD_S;

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = app.address?.ring ?? '';
  let lastPhase: SolarPhaseId | null = null;
  let lastWarning = false;
  const lightScratch = createLightSample();

  let ui: EclipseWatchUi | null = null;

  function setVisible(next: boolean): void {
    const coerced = Boolean(next);
    if (coerced !== visible) {
      visible = coerced;
      obs.event('eclipse_watch.toggle', { visible });
    }
    ui?.setVisible(visible);
  }

  function toggleVisible(): void {
    setVisible(!visible);
  }

  if (doc) {
    ui = createEclipseWatchUi({
      doc,
      initialVisible: visible,
      onToggle: toggleVisible,
    });
  }

  function sampleNow(): EclipseWatchSnapshot | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      activeSpec = app.spec;
      activeRingKey = app.address?.ring ?? '';
      lastPhase = null;
      lastWarning = false;
    }
    if (!activeSpec) return null;

    const curView = app.readCurrentView?.() ?? null;
    const liveView = curView ? null : app.readLiveView?.();
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;

    const pred = predictEclipseAtPos(activeSpec, pos, timeS, {
      warningLeadS,
      scratch: lightScratch,
    });

    if (lastPhase !== null && pred.phase !== lastPhase) {
      obs.event('eclipse_watch.phase', {
        phase: pred.phase,
        scheme: pred.scheme,
        ringKey: activeRingKey,
      });
    }
    lastPhase = pred.phase;

    if (pred.penumbraWarning && !lastWarning) {
      obs.event('eclipse_watch.alert', {
        scheme: pred.scheme,
        nextIngressS: Math.round(pred.nextIngressS * 10) / 10,
      });
    }
    lastWarning = pred.penumbraWarning;

    ui?.update(pred, visible);

    const snap: EclipseWatchSnapshot = {
      ...pred,
      ringKey: activeRingKey,
      visible,
    };

    if (win && typeof CustomEvent !== 'undefined') {
      win.dispatchEvent(
        new CustomEvent<EclipseWatchSnapshot>(ECLIPSE_WATCH_EVENT, { detail: snap }),
      );
    }

    return snap;
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!doc || shouldIgnoreEclipseHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = next.spec;
    activeRingKey = next.address?.ring ?? '';
    lastPhase = null;
    lastWarning = false;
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
    setVisible,
    toggleVisible,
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
    },
  };
}
