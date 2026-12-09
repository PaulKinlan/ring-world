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

function ensureStyles(doc: Document): HTMLStyleElement | null {
  const existing = doc.getElementById(STYLE_ID);
  if (existing) return existing as HTMLStyleElement;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-cg-pill {
  position: fixed;
  top: 98px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 15;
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
body:has(.aw-ui.aw-clean) .aw-cg-pill {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-cg-pill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-cg-pill {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-cg-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-cg-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  return style;
}

export function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  try {
    return doc.querySelector?.('.aw-ui.aw-clean') != null;
  } catch {
    return false;
  }
}

export function shouldIgnoreGhostKeyEvent(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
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
  const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
  const target = Array.isArray(path) && path.length > 0 ? path[0] : e.target;
  if (isEditableKeyTarget(target) || (target !== e.target && isEditableKeyTarget(e.target))) {
    return true;
  }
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
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const sender: CraftGhostSender | null =
    opts.renderSender ?? (opts.renderPort ? createCraftGhostSender(opts.renderPort) : null);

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

  const styleEl = ensureStyles(doc);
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
    activeSpec = spec;
    activeKey = ringKey(spec);
    cachedCtx = sharedMainRingContext(spec);
    const view = app.readCurrentView?.();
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
      obs.event('craft.ghost.pb_saved', {
        samples: finished.samples.length,
        durationMs: finished.durationMs,
      });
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
      sender?.clear(activeKey || undefined);
      renderHud('Recording 10 Hz flight...');
    } else if (mode === 'record') {
      finishRecordingIfActive();
      mode = pbGhost ? 'pb' : 'off';
      playbackAnchorMs = null;
      if (mode === 'off') {
        sender?.clear(activeKey || undefined);
        renderHud('Ghost off');
      } else {
        renderHud('Racing PB Ghost');
      }
    } else if (mode === 'pb') {
      mode = 'off';
      playbackAnchorMs = null;
      sender?.clear(activeKey || undefined);
      renderHud('Ghost off');
    } else {
      mode = 'champion';
      playbackAnchorMs = null;
      renderHud('Racing Ring Champion');
    }
    updateButtonLabel();
    obs.event('craft.ghost.mode', { mode });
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
    if (activeSpec && mode !== 'off') {
      const view = app.readCurrentView?.();
      const craft = readLatestCraftTelemetry(app);
      if (mode === 'record' && recorder && view?.pos) {
        recorder.record(nowMs, view.pos, {
          yaw: view.look[0],
          pitch: view.look[1],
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
            sender?.send(activeKey, toGhostRenderInput(sampled, mode), {
              active: true,
              reducedMotion,
            });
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

    if (!stopped && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  if (app.spec) {
    setupRing(app.spec);
  } else {
    updateButtonLabel();
    renderHud('Waiting for ring...');
  }

  unsubRing = app.onRingChange?.((next) => {
    if (!stopped && next?.spec) {
      finishRecordingIfActive();
      setupRing(next.spec);
    }
  });

  if (typeof win?.requestAnimationFrame === 'function') {
    rafId = win.requestAnimationFrame(tick);
  }

  return {
    get mode() {
      return mode;
    },
    cycleMode,
    stop() {
      if (stopped) return;
      stopped = true;
      finishRecordingIfActive();
      if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
        try {
          win.cancelAnimationFrame(rafId);
        } catch {
          // Ignore teardown errors.
        }
        rafId = null;
      }
      unsubRing?.();
      win?.removeEventListener('keydown', onKeyDown);
      mql?.removeEventListener?.('change', onReducedMotionChange);
      try {
        host.removeEventListener('keydown', onHostKeyDown);
        modeBtn.removeEventListener('click', onModeClick);
      } catch {
        // Ignore teardown listener removal errors on partial stubs.
      }
      sender?.clear(activeKey || undefined);
      sender?.close();
      try {
        host.remove();
        styleEl?.remove();
      } catch {
        // Ignore detached DOM errors.
      }
      cachedCtx = null;
    },
  };
}
