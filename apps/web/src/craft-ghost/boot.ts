// Lazy-loaded `?flags=craft-ghost` flight telemetry recorder, PB/Ring-Champion ghost replay,
// live +/- split-delta pill, and `Shift+R` mode cycler (#5106 accessible, 0 innerHTML).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { heightAt, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  computeSplitLeadM,
  GhostRecorder,
  type GhostRecording,
  loadPbGhost,
  sampleGhostAt,
  savePbGhost,
  synthesizeChampionGhost,
  toGhostRenderInput,
} from './recorder.ts';
import { type CraftGhostSender, createCraftGhostSender } from './render-bridge.ts';

export type CraftGhostMode = 'champion' | 'pb' | 'record' | 'off';

export interface CraftGhostController {
  readonly mode: CraftGhostMode;
  cycleMode(): CraftGhostMode;
  stop(): void;
}

const STYLE_ID = 'aw-craft-ghost-styles';
const styleRefCount = new WeakMap<Document, number>();

export const CRAFT_GHOST_CSS = `
.aw-cg-pill {
  position: fixed;
  top: 98px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 15;
  max-width: calc(100dvw - 16px);
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(64, 248, 200, 0.35);
  background: rgba(9, 16, 24, 0.84);
  color: #ebfff9;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  transition: opacity 160ms ease;
}
.aw-cg-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.aw-cg-btn:focus-visible {
  outline: 2px solid #40f8c8;
  outline-offset: 2px;
}
html.aw-clean .aw-cg-pill,
body.aw-clean .aw-cg-pill,
.aw-clean .aw-cg-pill,
.aw-ui.aw-clean .aw-cg-pill,
body:has(.aw-ui.aw-clean) .aw-cg-pill {
  display: none;
}
@media (max-width: 680px) {
  .aw-cg-btn {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-cg-pill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-cg-pill {
    forced-color-adjust: auto;
    border: 2px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-cg-btn,
  .aw-cg-btn:hover,
  .aw-cg-btn:focus-visible {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-cg-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function acquireStyles(doc: Document): () => void {
  const prev = styleRefCount.get(doc) ?? 0;
  styleRefCount.set(doc, prev + 1);
  if (!doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CRAFT_GHOST_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = Math.max(0, (styleRefCount.get(doc) ?? 1) - 1);
    if (next === 0) {
      styleRefCount.delete(doc);
      try {
        doc.getElementById?.(STYLE_ID)?.remove();
      } catch {
        // Ignore detached DOM errors.
      }
    } else {
      styleRefCount.set(doc, next);
    }
  };
}

export function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
    return (
      doc.querySelector?.('.aw-ui.aw-clean') != null || doc.querySelector?.('.aw-clean') != null
    );
  } catch {
    return false;
  }
}

export function shouldIgnoreGhostKeyEvent(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!e || typeof e !== 'object') return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (isCleanViewActive(doc)) return true;
  if (doc) {
    try {
      if (hasOpenModalDialog(doc)) return true;
      if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore partial stub querySelector errors.
    }
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore restricted composedPath() throws.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget(doc?.activeElement)) return true;
  return false;
}

export interface AttachCraftGhostOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: CraftGhostSender | null;
  readonly doc?: Document;
  readonly win?: Window;
}

export function attachCraftGhost(
  app: App,
  opts: AttachCraftGhostOptions = {},
): CraftGhostController {
  const safeOpts: AttachCraftGhostOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const sender: CraftGhostSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createCraftGhostSender(safeOpts.renderPort) : null);

  if (!doc || typeof doc.createElement !== 'function') {
    let dormantMode: CraftGhostMode = 'off';
    return {
      get mode() {
        return dormantMode;
      },
      cycleMode() {
        dormantMode = 'off';
        return dormantMode;
      },
      stop() {
        try {
          sender?.clear();
          sender?.close();
        } catch {
          // Ignore sender teardown errors.
        }
      },
    };
  }

  let stopped = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let cachedCtx: RingContext | null = null;
  let championGhost: GhostRecording | null = null;
  let pbGhost: GhostRecording | null = null;
  let recorder: GhostRecorder | null = null;
  let mode: CraftGhostMode = 'champion';
  let playbackAnchorMs: number | null = null;
  let rafId: number | null = null;
  let unsubRing: (() => void) | undefined;
  let mql: MediaQueryList | null = null;
  let reducedMotion = false;
  let lastHudMs = -1000;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc.hidden);
    } catch {
      return false;
    }
  };

  const releaseStyles = acquireStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-cg-pill';

  const onHostKeyDown = (e: KeyboardEvent): void => {
    const isEsc = e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const isToggle = e.code === 'KeyR' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isEsc && !isToggle) {
      e.stopPropagation();
    }
  };
  host.addEventListener('keydown', onHostKeyDown);

  const labelSpan = doc.createElement('span');
  labelSpan.setAttribute('role', 'status');
  labelSpan.setAttribute('aria-live', 'polite');
  const modeBtn = doc.createElement('button');
  modeBtn.type = 'button';
  modeBtn.className = 'aw-cg-btn';
  host.appendChild(labelSpan);
  host.appendChild(modeBtn);
  doc.body?.appendChild(host);

  const updateButtonLabel = (): void => {
    const names: Record<CraftGhostMode, string> = {
      champion: 'Ghost: Champion',
      pb: 'Ghost: PB',
      record: 'Ghost: Rec',
      off: 'Ghost: Off',
    };
    modeBtn.textContent = `${names[mode]} (Shift+R)`;
  };

  const renderHud = (splitText: string): void => {
    labelSpan.textContent = splitText;
  };

  const setupRing = (spec: RingSpec): void => {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return;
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
    let view: ReturnType<NonNullable<App['readCurrentView']>> | undefined;
    try {
      view = app?.readCurrentView?.();
    } catch {
      view = undefined;
    }
    const origin: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 40 };
    const ctx = cachedCtx;
    championGhost = synthesizeChampionGhost(
      spec,
      activeKey,
      origin,
      ctx ? (p) => heightAt(ctx, p.ts0, p.s, p.u) : undefined,
    );
    pbGhost = loadPbGhost(activeKey);
    playbackAnchorMs = null;
    if (mode === 'record') {
      recorder = new GhostRecorder(activeKey, spec.circumferenceM);
    }
    updateButtonLabel();
    renderHud(pbGhost ? 'PB loaded' : 'Champion ready');
  };

  const finishRecordingIfActive = (): void => {
    if (!recorder || !activeKey) return;
    const finished = recorder.finish();
    recorder = null;
    if (finished.samples.length >= 2) {
      pbGhost = finished;
      savePbGhost(finished);
      try {
        obs.event('craft.ghost.pb_saved', {
          samples: finished.samples.length,
          durationMs: finished.durationMs,
        });
      } catch {
        // Isolate telemetry failures.
      }
    }
  };

  const cycleMode = (): CraftGhostMode => {
    if (stopped) return mode;
    if (mode === 'champion') {
      mode = 'record';
      playbackAnchorMs = null;
      if (activeSpec && activeKey) {
        recorder = new GhostRecorder(activeKey, activeSpec.circumferenceM);
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Isolate sender errors.
      }
      renderHud('Recording 10 Hz flight...');
    } else if (mode === 'record') {
      finishRecordingIfActive();
      mode = pbGhost ? 'pb' : 'off';
      playbackAnchorMs = null;
      if (mode === 'off') {
        try {
          sender?.clear(activeKey || undefined);
        } catch {
          // Isolate sender errors.
        }
        renderHud('Ghost off');
      } else {
        renderHud('Racing PB Ghost');
      }
    } else if (mode === 'pb') {
      mode = 'off';
      playbackAnchorMs = null;
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Isolate sender errors.
      }
      renderHud('Ghost off');
    } else {
      mode = 'champion';
      playbackAnchorMs = null;
      renderHud('Racing Ring Champion');
    }
    updateButtonLabel();
    try {
      obs.event('craft.ghost.mode', { mode });
    } catch {
      // Isolate telemetry failures.
    }
    return mode;
  };

  const onModeClick = (): void => {
    cycleMode();
  };
  modeBtn.addEventListener('click', onModeClick);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.defaultPrevented || e.repeat) return;
    if (e.code !== 'KeyR' || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (shouldIgnoreGhostKeyEvent(e, doc)) return;
    e.preventDefault();
    cycleMode();
  };
  try {
    win?.addEventListener('keydown', onKeyDown);
  } catch {
    // Isolate window listener errors.
  }

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
    } catch {
      mql = null;
    }
  }
  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate sender errors.
    }
  };
  try {
    mql?.addEventListener?.('change', onReducedMotionChange);
  } catch {
    // Isolate matchMedia listener errors.
  }

  const cancelLoop = (): void => {
    if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Ignore teardown errors.
      }
      rafId = null;
    }
  };

  const scheduleLoop = (): void => {
    if (stopped || isDocHidden() || rafId !== null) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const tick = (frameMs: number): void => {
    rafId = null;
    if (stopped || isDocHidden()) return;
    const nowMs = Number.isFinite(frameMs) ? frameMs : 0;
    if (activeSpec && mode !== 'off') {
      let view: ReturnType<NonNullable<App['readCurrentView']>> | undefined;
      try {
        view = app?.readCurrentView?.();
      } catch {
        view = undefined;
      }
      const craft = readLatestCraftTelemetry(app);
      if (mode === 'record' && recorder && view?.pos) {
        recorder.record(nowMs, view.pos, {
          yaw: view.look?.[0] ?? 0,
          pitch: view.look?.[1] ?? 0,
          roll: craft?.rollRad ?? 0,
          speed: craft?.speedMps ?? 0,
          boostActive: craft?.boostActive ?? false,
        });
        if (nowMs - lastHudMs >= 250) {
          lastHudMs = nowMs;
          renderHud(`Recording (${recorder.count} pts)`);
        }
      } else if (mode === 'pb' || mode === 'champion') {
        const activeRecording = mode === 'pb' ? (pbGhost ?? championGhost) : championGhost;
        if (activeRecording) {
          if (playbackAnchorMs === null) playbackAnchorMs = nowMs;
          const elapsed = Math.max(0, nowMs - playbackAnchorMs);
          const sampled = sampleGhostAt(activeRecording, elapsed, activeSpec.circumferenceM);
          if (sampled) {
            try {
              sender?.send(activeKey, toGhostRenderInput(sampled, mode), {
                active: true,
                reducedMotion,
              });
            } catch {
              // Isolate sender errors.
            }
            if (view?.pos && nowMs - lastHudMs >= 250) {
              lastHudMs = nowMs;
              const leadM = computeSplitLeadM(view.pos, sampled.pos, activeSpec.circumferenceM);
              const sign = leadM >= 0 ? '+' : '-';
              renderHud(`Split ${sign}${Math.abs(leadM).toFixed(1)}m`);
            }
          }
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
    // Isolate partial document mocks.
  }

  if (app?.spec) {
    setupRing(app.spec);
  } else {
    updateButtonLabel();
    renderHud('Waiting for ring...');
  }

  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) {
        finishRecordingIfActive();
        setupRing(next.spec);
      }
    });
  } catch {
    unsubRing = undefined;
  }

  scheduleLoop();

  return {
    get mode() {
      return mode;
    },
    cycleMode,
    stop() {
      if (stopped) return;
      stopped = true;
      finishRecordingIfActive();
      cancelLoop();
      for (const cleanup of [
        () => doc.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => unsubRing?.(),
        () => win?.removeEventListener('keydown', onKeyDown),
        () => mql?.removeEventListener?.('change', onReducedMotionChange),
        () => host.removeEventListener('keydown', onHostKeyDown),
        () => modeBtn.removeEventListener('click', onModeClick),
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
      cachedCtx = null;
    },
  };
}
