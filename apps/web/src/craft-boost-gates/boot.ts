// Lazy-loaded `?flags=craft-boost-gates` valley speed-trial & boost gate controller.
// Adheres to #5106 accessibility rules (`0` innerHTML, `:focus-visible`, `forced-colors`,
// `prefers-reduced-motion`, `isComposing` + `[aria-modal="true"]:not([hidden])` guards, `.aw-clean`).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { heightAt, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { type CraftBoostGatesSender, createCraftBoostGatesSender } from './render-bridge.ts';
import {
  type BoostCourseSession,
  buildBoostCourse,
  createBoostCourseSession,
  loadBestCourseTimeS,
  saveBestCourseTimeS,
  stepBoostCourse,
  toRenderGates,
} from './session.ts';

export interface CraftBoostGatesController {
  readonly session: BoostCourseSession | null;
  readonly active: boolean;
  setActive(active: boolean): void;
  respawnCourse(): void;
  stop(): void;
}

const STYLE_ID = 'aw-craft-boost-gates-styles';

function ensureStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-cbg-toast {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(110, 224, 255, 0.35);
  background: rgba(9, 16, 26, 0.84);
  color: #eef7ff;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-cbg-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-cbg-btn:focus-visible {
  outline: 2px solid #6ee0ff;
  outline-offset: 2px;
}
html.aw-clean .aw-cbg-toast,
.aw-clean .aw-cbg-toast,
body:has(.aw-ui.aw-clean) .aw-cbg-toast {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-cbg-toast {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-cbg-toast {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-cbg-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-cbg-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function formatSplit(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}

export function shouldIgnoreBoostGateKeyEvent(
  e: KeyboardEvent,
  doc: Document,
  host: HTMLElement,
): boolean {
  if (e.isComposing || e.keyCode === 229) return true;
  if (host.contains(e.target as Node | null)) return false;
  const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
  const target = Array.isArray(path) && path.length > 0 ? path[0] : e.target;
  if (isEditableKeyTarget(target) || (target !== e.target && isEditableKeyTarget(e.target))) {
    return true;
  }
  if (isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  try {
    return doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

export interface AttachCraftBoostGatesOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: CraftBoostGatesSender | null;
  readonly doc?: Document;
  readonly win?: Window;
  readonly initialActive?: boolean;
}

export function attachCraftBoostGates(
  app: App,
  opts: AttachCraftBoostGatesOptions = {},
): CraftBoostGatesController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: CraftBoostGatesSender | null =
    opts.renderSender ?? (opts.renderPort ? createCraftBoostGatesSender(opts.renderPort) : null);

  let stopped = false;
  let active = opts.initialActive ?? true;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let cachedCtx: RingContext | null = null;
  let session: BoostCourseSession | null = null;
  let courseCounter = 0;
  let prevPos: RingPos | null = null;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;
  let reducedMotion = false;

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-cbg-toast';
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');
  host.hidden = !active;

  const statusSpan = doc.createElement('span');
  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'aw-cbg-btn';
  resetBtn.textContent = 'New Course (Shift+H)';
  host.appendChild(statusSpan);
  host.appendChild(resetBtn);
  doc.body?.appendChild(host);

  const renderStatus = (extra = ''): void => {
    if (!session) {
      statusSpan.textContent = 'Boost Gates ready';
      return;
    }
    const total = session.gates.length;
    const cleared = Math.min(session.nextIndex, total);
    const best = session.bestTimeS !== null ? ` · Best ${formatSplit(session.bestTimeS)}` : '';
    const suffix = extra ? ` · ${extra}` : '';
    statusSpan.textContent = `Gates ${cleared}/${total}${best}${suffix}`;
  };

  const pushGates = (): void => {
    if (!sender || !activeKey || !session) return;
    sender.send(activeKey, toRenderGates(session), {
      active: true,
      reducedMotion,
    });
  };

  const setupCourseFor = (spec: RingSpec, resetCounter = false): void => {
    activeSpec = spec;
    activeKey = ringKey(spec);
    if (resetCounter) {
      courseCounter = 0;
      cachedCtx = sharedMainRingContext(spec);
    }
    const view = app.readCurrentView?.();
    const origin: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 50 };
    const ctx = cachedCtx;
    const gates = buildBoostCourse(
      spec,
      origin,
      ctx ? (p) => heightAt(ctx, p.ts0, p.s, p.u) : undefined,
      courseCounter++,
    );
    const savedBest = loadBestCourseTimeS(activeKey);
    session = createBoostCourseSession(gates, savedBest, courseCounter);
    prevPos = origin;
    renderStatus();
    pushGates();
  };

  const respawnCourse = (): void => {
    if (stopped || !active || !activeSpec) return;
    setupCourseFor(activeSpec, false);
  };

  resetBtn.addEventListener('click', respawnCourse);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !active || e.defaultPrevented || e.repeat) return;
    if (e.code !== 'KeyH' || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.querySelector?.('.aw-ui.aw-clean') != null
    ) {
      return;
    }
    if (shouldIgnoreBoostGateKeyEvent(e, doc, host)) return;
    e.preventDefault();
    respawnCourse();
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

  const tick = (): void => {
    if (stopped || !active) return;
    if (activeSpec && session) {
      const view = app.readCurrentView?.();
      if (view?.pos) {
        if (!prevPos) prevPos = view.pos;
        const outcome = stepBoostCourse(
          session,
          prevPos,
          view.pos,
          activeSpec.circumferenceM,
          view.timeS,
        );
        prevPos = view.pos;
        if (outcome.clearedGateIndex !== null) {
          const craft = readLatestCraftTelemetry(app);
          obs.event('craft.boost_gate.clear', {
            gateIndex: outcome.clearedGateIndex,
            totalGates: session.gates.length,
            splitS: Math.round((session.lastSplitS ?? 0) * 100) / 100,
            tier: craft?.tier ?? 'none',
          });
          if (outcome.completedCourse && session.lastCompletionS !== null) {
            if (outcome.isNewBest && session.bestTimeS !== null) {
              saveBestCourseTimeS(activeKey, session.bestTimeS);
            }
            obs.event('craft.boost_course.complete', {
              totalGates: session.gates.length,
              timeS: Math.round(session.lastCompletionS * 100) / 100,
              bestTimeS:
                session.bestTimeS !== null ? Math.round(session.bestTimeS * 100) / 100 : null,
              isNewBest: outcome.isNewBest,
            });
            renderStatus(
              outcome.isNewBest
                ? `Course Complete ${formatSplit(session.lastCompletionS)} (NEW BEST!)`
                : `Course Complete ${formatSplit(session.lastCompletionS)}`,
            );
          } else {
            renderStatus(`BOOST +${outcome.boostRemainingS.toFixed(1)}s`);
          }
          pushGates();
        }
      }
    }
    if (!stopped && active && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const stopRaf = (): void => {
    if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Ignore teardown timer cancellation errors.
      }
      rafId = null;
    }
  };

  const startRaf = (): void => {
    if (!stopped && active && rafId === null && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const setActive = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (active === clean) return;
    active = clean;
    host.hidden = !active;
    if (active) {
      if (activeSpec) {
        if (!session) {
          setupCourseFor(activeSpec, true);
        } else {
          renderStatus();
          pushGates();
        }
      }
      startRaf();
    } else {
      stopRaf();
      sender?.clear(activeKey || undefined);
    }
  };

  if (app.spec) {
    activeSpec = app.spec;
    activeKey = ringKey(app.spec);
    if (active) {
      setupCourseFor(app.spec, true);
    }
  }
  unsubRing = app.onRingChange?.((next) => {
    if (stopped || !next?.spec) return;
    activeSpec = next.spec;
    activeKey = ringKey(next.spec);
    if (active) {
      setupCourseFor(next.spec, true);
    } else {
      session = null;
      cachedCtx = null;
    }
  });

  startRaf();

  return {
    get session() {
      return session;
    },
    get active() {
      return active;
    },
    setActive,
    respawnCourse,
    stop() {
      if (stopped) return;
      stopped = true;
      active = false;
      stopRaf();
      unsubRing?.();
      win?.removeEventListener('keydown', onKeyDown);
      mql?.removeEventListener?.('change', onReducedMotionChange);
      resetBtn.removeEventListener('click', respawnCourse);
      sender?.clear(activeKey || undefined);
      sender?.close();
      try {
        host.remove();
      } catch {
        // Ignore detached DOM errors.
      }
      session = null;
      cachedCtx = null;
    },
  };
}
