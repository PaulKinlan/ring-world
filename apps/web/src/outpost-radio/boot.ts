// Lazy-loaded `?flags=outpost-radio` Ringworld Outpost Radio & Transponder Receiver (issue #736).
// Zero default-bundle impact (dynamically imported only when `?flags=outpost-radio` is active).
// Polls current/live view at 2 Hz, supports Alt+Shift+O toggle, frequency tuning, Signal Scan &
// persistent localStorage transponder logging, and emits `arcward:outpost-radio` & `obs.event`.

import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  loadLoggedSignals,
  normalizeRadioFreqMhz,
  type RadioScanSnapshot,
  saveLoggedSignal,
  scanOutpostRadio,
} from './scanner.ts';
import { createOutpostRadioUi, type OutpostRadioUi } from './ui.ts';

/** CustomEvent name dispatched whenever the Outpost Radio scan updates. */
export const OUTPOST_RADIO_EVENT = 'arcward:outpost-radio';

/** Default scan cadence (500 ms = 2 Hz). */
export const OUTPOST_RADIO_POLL_MS = 500;

const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface OutpostRadioControllerSnapshot extends RadioScanSnapshot {
  readonly visible: boolean;
}

export interface OutpostRadioController {
  readonly visible: boolean;
  readonly tunedFreqMhz: number;
  readonly lastSnapshot: OutpostRadioControllerSnapshot | null;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  tuneFreq(freqMhz: number): void;
  stepFreq(deltaMhz: number): void;
  scanNext(): void;
  logActiveSignal(): boolean;
  sampleNow(): OutpostRadioControllerSnapshot | null;
  stop(): void;
}

export interface AttachOutpostRadioOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialVisible?: boolean;
  readonly initialFreqMhz?: number;
}

/**
 * Guards `Alt+Shift+O` against IME composition (`isComposing` / `keyCode === 229`), Shadow DOM &
 * light DOM editable controls (`composedPath()[0]`), `[aria-modal="true"]:not([hidden])`,
 * `<dialog open>`, repeats, wrong modifiers, and Clean View (`.aw-clean` / `.aw-ui.aw-clean`).
 * Throwing `querySelector` errors fall through so editable-target guards still run.
 */
export function shouldIgnoreOutpostRadioHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'KeyO') return true;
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
    // Fall through if synthetic test document querySelector throws.
  }
  return false;
}

function safeRingKey(spec: RingSpec | undefined, fallback: string): string {
  if (!spec || typeof spec !== 'object') return fallback;
  try {
    return ringKey(spec);
  } catch {
    return fallback;
  }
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
    // Isolate telemetry errors so HUD controls keep functioning.
  }
}

/** Attaches the Ringworld Outpost Radio & Transponder Receiver HUD controller cleanly to `app`. */
export function attachOutpostRadio(
  app: App,
  opts: AttachOutpostRadioOptions = {},
): OutpostRadioController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = opts.intervalMs ?? OUTPOST_RADIO_POLL_MS;

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let tunedFreqMhz = normalizeRadioFreqMhz(opts.initialFreqMhz ?? 121.5);
  let activeSpec: RingSpec | undefined = app.spec;
  let activeKey = safeRingKey(activeSpec, app.address?.ring ?? '');
  let loggedIds = new Set<string>(loadLoggedSignals(activeKey));
  let lastSnapshot: OutpostRadioControllerSnapshot | null = null;
  let ui: OutpostRadioUi | null = null;

  function setVisible(next: boolean): void {
    if (stopped) return;
    const coerced = Boolean(next);
    if (coerced !== visible) {
      visible = coerced;
      safeObsEvent('outpost_radio.toggle', { visible });
    }
    ui?.setVisible(visible);
  }

  function toggleVisible(): void {
    if (stopped) return;
    setVisible(!visible);
  }

  function tuneFreq(freqMhz: number): void {
    if (stopped) return;
    tunedFreqMhz = normalizeRadioFreqMhz(freqMhz);
    sampleNow();
  }

  function stepFreq(deltaMhz: number): void {
    if (stopped || !Number.isFinite(deltaMhz)) return;
    tuneFreq(tunedFreqMhz + deltaMhz);
  }

  function scanNext(): void {
    if (stopped) return;
    const snap = lastSnapshot ?? sampleNow();
    if (!snap || snap.stations.length === 0) return;
    const currentIdx = snap.stations.findIndex((s) => Math.abs(s.freqMhz - tunedFreqMhz) <= 0.25);
    const nextStation =
      currentIdx >= 0 ? snap.stations[(currentIdx + 1) % snap.stations.length] : snap.stations[0];
    if (nextStation) {
      tuneFreq(nextStation.freqMhz);
    }
  }

  function logActiveSignal(): boolean {
    if (stopped) return false;
    const snap = lastSnapshot ?? sampleNow();
    const active = snap?.activeStation;
    if (!active || !activeKey) return false;
    const updated = saveLoggedSignal(activeKey, active.id);
    loggedIds = new Set(updated);
    safeObsEvent('outpost_radio.log', {
      stationId: active.id,
      kind: active.kind,
      freqMhz: active.freqMhz,
    });
    sampleNow();
    return true;
  }

  if (doc) {
    ui = createOutpostRadioUi({
      doc,
      initialVisible: visible,
      onStepFreq: stepFreq,
      onScanNext: scanNext,
      onLogSignal: () => void logActiveSignal(),
      onToggleVisible: toggleVisible,
    });
  }

  function sampleNow(): OutpostRadioControllerSnapshot | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      activeSpec = app.spec;
      activeKey = safeRingKey(activeSpec, app.address?.ring ?? '');
      loggedIds = new Set(loadLoggedSignals(activeKey));
    }
    if (!activeSpec) return null;

    const curView = app.readCurrentView?.() ?? null;
    const liveView = curView ? null : app.readLiveView?.();
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;

    const scan = scanOutpostRadio(activeSpec, activeKey, pos, tunedFreqMhz, timeS, loggedIds);
    ui?.update(scan, visible);

    const snap: OutpostRadioControllerSnapshot = {
      ...scan,
      visible,
    };
    lastSnapshot = snap;

    if (win && typeof CustomEvent !== 'undefined') {
      win.dispatchEvent(
        new CustomEvent<OutpostRadioControllerSnapshot>(OUTPOST_RADIO_EVENT, { detail: snap }),
      );
    }
    return snap;
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreOutpostRadioHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = next.spec;
    activeKey = safeRingKey(activeSpec, next.address?.ring ?? '');
    loggedIds = new Set(loadLoggedSignals(activeKey));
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
    get tunedFreqMhz() {
      return tunedFreqMhz;
    },
    get lastSnapshot() {
      return lastSnapshot;
    },
    setVisible,
    toggleVisible,
    tuneFreq,
    stepFreq,
    scanNext,
    logActiveSignal,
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
