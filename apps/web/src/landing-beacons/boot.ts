// Lazy-loaded `?flags=landing-beacons` terrain landing pad scanner, approach glide-slope
// guidance HUD, and collision-free `Shift+D` target cycler (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { heightAt, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createLandingBeaconsSender, type LandingBeaconsSender } from './render-bridge.ts';
import {
  type ApproachStatus,
  classifyApproach,
  type ScannedLandingPad,
  scanLandingPads,
  toRenderBeacons,
} from './scanner.ts';

export const LANDING_BEACON_HOTKEY_CODE = 'KeyD';

export interface LandingBeaconsController {
  readonly pads: readonly ScannedLandingPad[];
  readonly lockedIndex: number;
  cycleLock(): void;
  rescan(): void;
  stop(): void;
}

export const LANDING_BEACONS_STYLE_ID = 'aw-landing-beacons-styles';

const styleRefCounts = new WeakMap<Document, number>();

export const LANDING_BEACONS_CSS = `
.aw-lb-hud {
  box-sizing: border-box;
  position: fixed;
  top: 132px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 10px;
  max-width: calc(100vw - 24px);
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(52, 245, 168, 0.35);
  background: rgba(9, 18, 22, 0.84);
  color: #e9fff7;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  overflow-wrap: anywhere;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-lb-hud[data-status="STEEP"] {
  border-color: rgba(255, 170, 51, 0.65);
}
.aw-lb-hud[data-status="TOUCHDOWN"] {
  border-color: rgba(79, 240, 255, 0.75);
}
.aw-lb-btn {
  appearance: none;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-lb-btn:focus-visible {
  outline: 2px solid #34f5a8;
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .aw-lb-hud {
    border-radius: 14px;
    padding: 6px 10px;
  }
  .aw-lb-btn {
    min-height: 36px;
    padding: 6px 12px;
  }
}
html.aw-clean .aw-lb-hud,
body.aw-clean .aw-lb-hud,
.aw-ui.aw-clean .aw-lb-hud,
.aw-clean .aw-lb-hud,
body:has(.aw-ui.aw-clean) .aw-lb-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-lb-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-lb-hud,
  .aw-lb-btn {
    forced-color-adjust: auto;
  }
  .aw-lb-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-lb-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-lb-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function acquireStyle(doc: Document): () => void {
  if (!doc || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing =
      typeof doc.getElementById === 'function'
        ? doc.getElementById(LANDING_BEACONS_STYLE_ID)
        : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = LANDING_BEACONS_STYLE_ID;
      style.textContent = LANDING_BEACONS_CSS;
      (doc.head ?? doc.documentElement)?.appendChild(style);
    }
  } catch {
    // Ignore style injection errors on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        if (typeof doc.querySelector !== 'function' || !doc.querySelector('.aw-lb-hud')) {
          doc.getElementById?.(LANDING_BEACONS_STYLE_ID)?.remove?.();
        }
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore detached style cleanup errors.
    }
  };
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown and telemetry errors so cleanup completes cleanly.
  }
}

export function isLandingBeaconsCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null;
  } catch {
    return false;
  }
}

export function shouldIgnoreBeaconKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== LANDING_BEACON_HOTKEY_CODE) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (isLandingBeaconsCleanViewActive(doc)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore partial stub querySelector errors and continue to editable target checks.
    }
  }
  let path: readonly EventTarget[] | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      const rawPath = e.composedPath();
      if (Array.isArray(rawPath)) path = rawPath;
    } catch {
      path = undefined;
    }
  }
  const target = path && path.length > 0 ? path[0] : e.target;
  if (isEditableKeyTarget(target) || (target !== e.target && isEditableKeyTarget(e.target))) {
    return true;
  }
  if (isEditableKeyTarget(doc.activeElement)) return true;
  return false;
}

export interface AttachLandingBeaconsOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: LandingBeaconsSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

export function attachLandingBeacons(
  app: App,
  opts: AttachLandingBeaconsOptions = {},
): LandingBeaconsController {
  const safeOpts: AttachLandingBeaconsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: LandingBeaconsSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createLandingBeaconsSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let cachedCtx: RingContext | null = null;
  let pads: ScannedLandingPad[] = [];
  let lockedIndex = 0;
  let lastStatus: ApproachStatus = 'CRUISE';
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;
  let reducedMotion = false;
  let lastHudMs = -1000;

  const releaseStyle = acquireStyle(doc);
  const host = doc.createElement('div');
  host.className = 'aw-lb-hud';

  const statusSpan = doc.createElement('span');
  statusSpan.setAttribute('role', 'status');
  statusSpan.setAttribute('aria-live', 'polite');
  const cycleBtn = doc.createElement('button');
  cycleBtn.type = 'button';
  cycleBtn.className = 'aw-lb-btn';
  cycleBtn.textContent = 'Lock Pad (Shift+D)';
  host.appendChild(statusSpan);
  host.appendChild(cycleBtn);
  doc.body?.appendChild(host);

  const pushBeacons = (): void => {
    if (!sender || !activeKey) return;
    safeCall(() =>
      sender.send(activeKey, toRenderBeacons(pads, lockedIndex), {
        active: true,
        reducedMotion,
      }),
    );
  };

  const renderHud = (text: string, status: ApproachStatus): void => {
    statusSpan.textContent = text;
    host.dataset.status = status;
  };

  const rescanFor = (spec: RingSpec): void => {
    activeSpec = spec;
    try {
      activeKey = ringKey(spec);
    } catch {
      activeKey = '';
    }
    try {
      cachedCtx = sharedMainRingContext(spec);
    } catch {
      cachedCtx = null;
    }
    let origin: RingPos = { ts0: 0, s: 0, u: 0, h: 40 };
    try {
      const view = app?.readCurrentView?.();
      if (view?.pos) origin = view.pos;
    } catch {
      // Fall back to default origin if live view reader throws.
    }
    const ctx = cachedCtx;
    pads = scanLandingPads(spec, origin, ctx ? (p) => heightAt(ctx, p.ts0, p.s, p.u) : () => 0);
    lockedIndex = 0;
    lastStatus = 'CRUISE';
    pushBeacons();
    renderHud(
      pads.length > 0 ? `Pad #1 ready (${pads[0]?.slopeDeg ?? 0}°)` : 'No pads nearby',
      'CRUISE',
    );
  };

  const cycleLock = (): void => {
    if (stopped || pads.length === 0) return;
    lockedIndex = (lockedIndex + 1) % pads.length;
    pushBeacons();
    const locked = pads[lockedIndex];
    if (locked) {
      safeCall(() =>
        obs.event('craft.landing_beacon.lock', {
          padId: locked.id,
          slopeDeg: locked.slopeDeg,
          clear: locked.clearanceClear,
        }),
      );
    }
    lastHudMs = -1000;
  };

  const onHostKeyDown = (e: KeyboardEvent): void => {
    e.stopPropagation();
    if (!stopped && !shouldIgnoreBeaconKeyEvent(e, doc)) {
      e.preventDefault();
      cycleLock();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);

  cycleBtn.addEventListener('click', cycleLock);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreBeaconKeyEvent(e, doc)) return;
    e.preventDefault();
    cycleLock();
  };
  win?.addEventListener('keydown', onKeyDown);

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
    } catch {
      mql = null;
    }
  }
  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };
  mql?.addEventListener?.('change', onReducedMotionChange);

  const tick = (frameMs: number): void => {
    if (stopped) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && pads.length > 0 && nowMs - lastHudMs >= 200) {
      lastHudMs = nowMs;
      let viewPos: RingPos | undefined;
      try {
        viewPos = app?.readCurrentView?.()?.pos;
      } catch {
        viewPos = undefined;
      }
      const locked = pads[lockedIndex];
      if (viewPos && locked) {
        let speedMps = 0;
        try {
          const craft = readLatestCraftTelemetry(app);
          speedMps = craft?.speedMps ?? 0;
        } catch {
          speedMps = 0;
        }
        const guidance = classifyApproach(viewPos, speedMps, locked, activeSpec.circumferenceM);
        if (guidance.status !== lastStatus) {
          lastStatus = guidance.status;
          safeCall(() =>
            obs.event('craft.landing_beacon.status', {
              padId: guidance.padId,
              status: guidance.status,
              distanceM: guidance.distanceM,
              glideSlopeDeg: guidance.glideSlopeDeg,
            }),
          );
        }
        renderHud(
          `Pad #${locked.id + 1} · ${guidance.status} · ${guidance.distanceM}m · ${guidance.aglM}m AGL (${guidance.glideSlopeDeg}°)`,
          guidance.status,
        );
      }
    }
    if (!stopped && typeof win?.requestAnimationFrame === 'function') {
      try {
        rafId = win.requestAnimationFrame(tick);
      } catch {
        rafId = null;
      }
    }
  };

  if (app?.spec) {
    rescanFor(app.spec);
  } else {
    renderHud('Scanning landing zones...', 'CRUISE');
  }

  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) rescanFor(next.spec);
    });
  } catch {
    unsubRing = undefined;
  }

  if (typeof win?.requestAnimationFrame === 'function') {
    try {
      rafId = win.requestAnimationFrame(tick);
    } catch {
      rafId = null;
    }
  }

  return {
    get pads() {
      return pads;
    },
    get lockedIndex() {
      return lockedIndex;
    },
    cycleLock,
    rescan() {
      if (!stopped && activeSpec) rescanFor(activeSpec);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
        safeCall(() => {
          if (rafId !== null) win.cancelAnimationFrame(rafId);
        });
        rafId = null;
      }
      safeCall(unsubRing);
      unsubRing = undefined;
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() => host.removeEventListener('keydown', onHostKeyDown));
      safeCall(() => mql?.removeEventListener?.('change', onReducedMotionChange));
      safeCall(() => cycleBtn.removeEventListener('click', cycleLock));
      safeCall(() => sender?.clear(activeKey || undefined));
      safeCall(() => sender?.close());
      safeCall(() => host.remove());
      releaseStyle();
      pads = [];
      cachedCtx = null;
    },
  };
}
