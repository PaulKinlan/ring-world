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
  respawnCourse(): void;
  stop(): void;
}

const STYLE_ID = 'aw-craft-boost-gates-styles';
const styleRefCounts = new WeakMap<Document, number>();

export const CRAFT_BOOST_GATES_CSS = `
.aw-cbg-toast {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100dvw - 20px);
  box-sizing: border-box;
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
body.aw-clean .aw-cbg-toast,
.aw-clean .aw-cbg-toast,
.aw-ui.aw-clean .aw-cbg-toast,
body:has(.aw-ui.aw-clean) .aw-cbg-toast {
  display: none;
}
@media (max-width: 680px) {
  .aw-cbg-toast {
    max-width: calc(100dvw - 16px);
    padding: 4px 10px;
  }
  .aw-cbg-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-cbg-toast {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-cbg-toast {
    forced-color-adjust: auto;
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

function acquireStyles(doc: Document): () => void {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CRAFT_BOOST_GATES_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }
  styleRefCounts.set(doc, (styleRefCounts.get(doc) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
    if (remaining === 0) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore detached style errors.
      }
    } else {
      styleRefCounts.set(doc, remaining);
    }
  };
}

function isBoostGateCleanViewActive(doc: Document): boolean {
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard body mocks.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null;
  } catch {
    return false;
  }
}

function formatSplit(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}

export function shouldIgnoreBoostGateKeyEvent(
  e: KeyboardEvent,
  doc: Document,
  host: HTMLElement,
): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (host && typeof host.contains === 'function' && host.contains(e.target as Node | null)) {
    return false;
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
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
}

export function attachCraftBoostGates(
  app: App,
  opts: AttachCraftBoostGatesOptions = {},
): CraftBoostGatesController {
  const safeOpts: AttachCraftBoostGatesOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: CraftBoostGatesSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createCraftBoostGatesSender(safeOpts.renderPort) : null);

  if (!doc || typeof doc.createElement !== 'function') {
    return {
      get session() {
        return null;
      },
      respawnCourse() {},
      stop() {
        try {
          sender?.close();
        } catch {
          // Isolate teardown failures.
        }
      },
    };
  }

  let stopped = false;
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

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const releaseStyles = acquireStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-cbg-toast';
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');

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
    if (stopped || !activeSpec) return;
    setupCourseFor(activeSpec, false);
  };

  resetBtn.addEventListener('click', respawnCourse);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.defaultPrevented || e.repeat) return;
    if (e.code !== 'KeyH' || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isBoostGateCleanViewActive(doc)) return;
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

  const cancelLoop = (): void => {
    const active = rafId;
    rafId = null;
    if (active !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(active);
      } catch {
        // Ignore teardown timer cancellation errors.
      }
    }
  };

  const scheduleLoop = (): void => {
    if (stopped || isDocHidden() || rafId !== null) return;
    if (typeof win?.requestAnimationFrame !== 'function') return;
    try {
      rafId = win.requestAnimationFrame(tick);
    } catch {
      rafId = null;
    }
  };

  const tick = (): void => {
    rafId = null;
    if (stopped || isDocHidden()) return;
    if (activeSpec && session) {
      let view: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
      try {
        view = app?.readCurrentView?.();
      } catch {
        view = undefined;
      }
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
          let craft: ReturnType<typeof readLatestCraftTelemetry>;
          try {
            craft = readLatestCraftTelemetry(app);
          } catch {
            craft = undefined;
          }
          try {
            obs.event('craft.boost_gate.clear', {
              gateIndex: outcome.clearedGateIndex,
              totalGates: session.gates.length,
              splitS: Math.round((session.lastSplitS ?? 0) * 100) / 100,
              tier: craft?.tier ?? 'none',
            });
          } catch {
            // Isolate telemetry failures.
          }
          if (outcome.completedCourse && session.lastCompletionS !== null) {
            if (outcome.isNewBest && session.bestTimeS !== null) {
              saveBestCourseTimeS(activeKey, session.bestTimeS);
            }
            try {
              obs.event('craft.boost_course.complete', {
                totalGates: session.gates.length,
                timeS: Math.round(session.lastCompletionS * 100) / 100,
                bestTimeS:
                  session.bestTimeS !== null ? Math.round(session.bestTimeS * 100) / 100 : null,
                isNewBest: outcome.isNewBest,
              });
            } catch {
              // Isolate telemetry failures.
            }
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
    scheduleLoop();
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else {
      scheduleLoop();
    }
  };
  try {
    doc.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate non-standard document mocks.
  }

  if (app?.spec) {
    setupCourseFor(app.spec, true);
  }
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) setupCourseFor(next.spec, true);
    });
  } catch {
    unsubRing = undefined;
  }

  scheduleLoop();

  return {
    get session() {
      return session;
    },
    respawnCourse,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      for (const cleanup of [
        () => unsubRing?.(),
        () => win?.removeEventListener('keydown', onKeyDown),
        () => doc.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => mql?.removeEventListener?.('change', onReducedMotionChange),
        () => resetBtn.removeEventListener('click', respawnCourse),
        () => sender?.clear(activeKey || undefined),
        () => sender?.close(),
        () => host.remove(),
        () => releaseStyles(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown errors.
        }
      }
      session = null;
      cachedCtx = null;
    },
  };
}
