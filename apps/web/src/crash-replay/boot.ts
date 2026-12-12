// Lazy runtime for `?flags=crash-replay` (task sim-crash-replay, #181; #5454 local `?replay=` playback).
// Split out of `apps/web/src/flags/crash-replay.ts` so the cold-boot `wire` bundle stays lean.
import { obs } from '@arcward/obs';
import type { CrashReplayAnchor } from '@arcward/sim';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type CrashReplayPlayer,
  createCrashReplayPlayer,
  parseReplayParam,
  type QuantizedReplayInput,
} from './playback.ts';

/** How often (ms) dev/preview sessions refresh the cached replay snapshot for instant error capture. */
export const CRASH_REPLAY_REFRESH_MS = 5000;
/** Maximum accepted encoded crash-replay trace length (256 KiB). */
export const MAX_CRASH_REPLAY_BYTES = 262_144;
/** Maximum concurrent in-flight export requests held in the pending waiter map. */
export const MAX_PENDING_EXPORTS = 16;
/** Style tag ID for the ref-counted `?replay=` playback status pill. */
export const CRASH_REPLAY_PILL_STYLE_ID = 'aw-crash-replay-style';
/** Stylesheet enforcing `.aw-clean`, reduced motion, `44px` hit targets, and forced-colors parity. */
export const CRASH_REPLAY_PILL_CSS = [
  '.aw-crash-replay-bar {',
  '  position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: var(--aw-z-hud-pill, 15);',
  '  box-sizing: border-box; display: inline-flex; align-items: center; gap: 8px;',
  '  max-width: min(520px, calc(100dvw - 24px)); padding: 4px 10px 4px 14px;',
  '  border-radius: 999px; border: 1px solid rgba(148,163,184,0.38);',
  '  background: rgba(11,15,24,0.88); color: #f1f5f9; font: 500 13px/1.3 ui-sans-serif, system-ui, sans-serif;',
  '  transition: opacity 150ms ease;',
  '}',
  '.aw-crash-replay-btn {',
  '  min-width: 44px; min-height: 44px; padding: 0 10px; border-radius: 999px;',
  '  border: 1px solid rgba(148,163,184,0.42); background: rgba(30,41,59,0.92); color: #f8fafc;',
  '  font: inherit; cursor: pointer;',
  '}',
  '.aw-crash-replay-btn:hover { background: rgba(51,65,85,0.96); }',
  '.aw-crash-replay-btn:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }',
  'html.aw-clean .aw-crash-replay-bar, body.aw-clean .aw-crash-replay-bar, body:has(.aw-clean) .aw-crash-replay-bar, .aw-clean .aw-crash-replay-bar { display: none; }',
  '@media (prefers-reduced-motion: reduce) { .aw-crash-replay-bar { transition: none; } }',
  '@media (forced-colors: active) {',
  '  .aw-crash-replay-bar { forced-color-adjust: auto; background: Canvas; color: CanvasText; border-color: CanvasText; }',
  '  .aw-crash-replay-btn, .aw-crash-replay-btn:hover, .aw-crash-replay-btn:focus-visible {',
  '    forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border-color: ButtonText;',
  '  }',
  '  .aw-crash-replay-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
  '}',
].join('\n');
const pillStyleRefs = new WeakMap<Document, number>();
const MAX_CRASH_REPLAY_REFRESH_MS = 3_600_000;
const EXPORT_TIMEOUT_MS = 3000;

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate telemetry, listener, and teardown errors.
  }
}

function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    }
  } catch {
    // Ignore partial/synthetic DOM query errors.
  }
  return false;
}

function hasModalOrAriaDialogOpen(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore partial/synthetic DOM modal checks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore querySelector failures on stub docs.
    }
  }
  return false;
}

/** True only on local dev or Cloudflare `*.workers.dev` preview hosts (never `arcward.app` prod). */
export function isDevOrPreviewHost(hostname: string | undefined, dev: boolean): boolean {
  if (dev) return true;
  if (typeof hostname !== 'string') return false;
  const clean = hostname.trim().toLowerCase();
  if (!clean) return false;
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '[::1]') {
    return true;
  }
  return (
    clean.length > '.workers.dev'.length &&
    clean.endsWith('.workers.dev') &&
    !clean.startsWith('.') &&
    !clean.includes('..')
  );
}

function getLocationSearch(): string {
  try {
    return globalThis.location?.search ?? '';
  } catch {
    return '';
  }
}

interface ReplayPillHandle {
  setStatus(text: string, toggleLabel?: string): void;
  setStopped(): void;
  dispose(): void;
}

function retainPillStyle(doc: Document): boolean {
  try {
    const existing = doc.getElementById?.(CRASH_REPLAY_PILL_STYLE_ID);
    if (!existing) {
      const styleEl = doc.createElement('style');
      styleEl.id = CRASH_REPLAY_PILL_STYLE_ID;
      styleEl.textContent = CRASH_REPLAY_PILL_CSS;
      const host = doc.head ?? doc.documentElement ?? doc.body;
      if (!host || typeof host.appendChild !== 'function') return false;
      host.appendChild(styleEl);
    }
    pillStyleRefs.set(doc, (pillStyleRefs.get(doc) ?? 0) + 1);
    return true;
  } catch {
    return false;
  }
}

function releasePillStyle(doc: Document): void {
  const prev = pillStyleRefs.get(doc) ?? 0;
  if (prev <= 1) {
    pillStyleRefs.delete(doc);
    safeCall(() => {
      const el = doc.getElementById?.(CRASH_REPLAY_PILL_STYLE_ID);
      if (el && typeof el.remove === 'function') el.remove();
      else el?.parentNode?.removeChild?.(el);
    });
    return;
  }
  pillStyleRefs.set(doc, prev - 1);
}

function mountReplayPill(
  doc: Document | undefined,
  callbacks: { onTogglePause: () => void; onDismiss: () => void },
): ReplayPillHandle | null {
  if (!doc || typeof doc.createElement !== 'function') return null;
  const host = doc.body ?? doc.documentElement;
  if (!host || typeof host.appendChild !== 'function') return null;
  const retained = retainPillStyle(doc);
  try {
    const pill = doc.createElement('div');
    pill.className = 'aw-crash-replay-bar';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.setAttribute('aria-atomic', 'true');

    const label = doc.createElement('span');
    label.className = 'aw-crash-replay-label';
    label.textContent = 'Crash replay ready';

    const toggleBtn = doc.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'aw-crash-replay-btn';
    toggleBtn.textContent = 'Pause';
    toggleBtn.setAttribute('aria-label', 'Pause or resume crash replay');
    toggleBtn.addEventListener('click', callbacks.onTogglePause);

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'aw-crash-replay-btn';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.setAttribute('aria-label', 'Dismiss crash replay');
    dismissBtn.addEventListener('click', callbacks.onDismiss);

    pill.appendChild(label);
    pill.appendChild(toggleBtn);
    pill.appendChild(dismissBtn);
    host.appendChild(pill);

    let disposed = false;
    return {
      setStatus(text, toggleLabel) {
        if (disposed) return;
        label.textContent = text;
        if (toggleLabel !== undefined) toggleBtn.textContent = toggleLabel;
      },
      setStopped() {
        if (disposed) return;
        toggleBtn.disabled = true;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        safeCall(() => toggleBtn.removeEventListener('click', callbacks.onTogglePause));
        safeCall(() => dismissBtn.removeEventListener('click', callbacks.onDismiss));
        safeCall(() => {
          if (typeof pill.remove === 'function') pill.remove();
          else pill.parentNode?.removeChild?.(pill);
        });
        if (retained) releasePillStyle(doc);
      },
    };
  } catch {
    if (retained) releasePillStyle(doc);
    return null;
  }
}

function applyReplayAnchorToSim(sim: App['sim'] | undefined, anchor: CrashReplayAnchor): void {
  if (!sim || typeof sim.send !== 'function') return;
  safeCall(() => {
    sim.send({
      v: 1,
      type: 'setRing',
      spec: anchor.spec,
      spawn: anchor.spawn,
      look: [anchor.look[0], anchor.look[1]],
    });
    sim.send({ v: 1, type: 'setMode', mode: anchor.mode });
    sim.send({ v: 1, type: 'setFlySpeed', speedLog10: anchor.flySpeed });
    sim.send({ v: 1, type: 'setTime', timeS: anchor.timeS });
    if (anchor.timeScale !== undefined && Number.isFinite(anchor.timeScale)) {
      sim.send({ v: 1, type: 'setTimeScale', x: anchor.timeScale });
    }
  });
}

function applyReplayTickToApp(
  app: App,
  input: QuantizedReplayInput,
  lastState: { mode: 'walk' | 'fly' | undefined; flySpeed: number | undefined },
): void {
  safeCall(() => app.input?.setExternalMove?.(input.moveX, input.moveY));
  if (input.dLookX !== 0 || input.dLookY !== 0) {
    safeCall(() => app.input?.addLook?.(input.dLookX, input.dLookY));
  }
  if (input.dWheel !== 0) {
    safeCall(() => {
      if (typeof app.adjustSpeed === 'function') app.adjustSpeed(input.dWheel);
      else app.input?.adjustSpeed?.(input.dWheel);
    });
  }
  const nextMode = input.mode;
  if (nextMode && nextMode !== lastState.mode) {
    lastState.mode = nextMode;
    safeCall(() => app.sim?.send({ v: 1, type: 'setMode', mode: nextMode }));
  }
  const nextFlySpeed = input.flySpeed;
  if (nextFlySpeed !== undefined && nextFlySpeed !== lastState.flySpeed) {
    lastState.flySpeed = nextFlySpeed;
    safeCall(() => app.sim?.send({ v: 1, type: 'setFlySpeed', speedLog10: nextFlySpeed }));
  }
}

export interface CrashReplayController {
  /** Latest cached encoded base64url trace (empty string until sim responds). */
  readonly latest: string;
  /** Active deterministic URL `?replay=` player when launched in dev/preview mode. */
  readonly player?: CrashReplayPlayer;
  /** Requests a fresh encoded crash replay snapshot from the sim worker. */
  exportNow(): Promise<string>;
  stop(): void;
}

export function attachCrashReplay(
  app: App,
  opts: {
    hostname?: string;
    target?: EventTarget;
    doc?: Document;
    refreshMs?: number;
    search?: string;
    tickHz?: number;
    copyText?: (text: string) => Promise<void>;
  } = {},
): CrashReplayController {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sim = app?.sim;
  let defaultHost: string | undefined;
  try {
    defaultHost = globalThis.location?.hostname;
  } catch {
    defaultHost = undefined;
  }
  const host = safeOpts.hostname ?? defaultHost;
  const isDevHost = isDevOrPreviewHost(host, Boolean(app?.dev));
  const allowCollectorAttach = isDevHost && Boolean(app?.hub?.telemetry);
  const target = safeOpts.target ?? globalThis;
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const refreshMs =
    typeof safeOpts.refreshMs === 'number' &&
    Number.isFinite(safeOpts.refreshMs) &&
    safeOpts.refreshMs >= 250
      ? Math.min(MAX_CRASH_REPLAY_REFRESH_MS, Math.floor(safeOpts.refreshMs))
      : CRASH_REPLAY_REFRESH_MS;

  let stopped = false;
  let nextId = 1;
  let latest = '';
  const pending = new Map<
    number,
    { resolve: (encoded: string) => void; timer: ReturnType<typeof setTimeout> }
  >();

  let offSim: (() => void) | undefined;
  safeCall(() => {
    offSim = sim?.on('crashReplay', (msg) => {
      if (stopped || !msg || typeof msg !== 'object') return;
      const rawEncoded = Object.hasOwn(msg, 'encoded')
        ? (msg as { encoded?: unknown }).encoded
        : undefined;
      const validEncoded =
        typeof rawEncoded === 'string' &&
        rawEncoded.length > 0 &&
        rawEncoded.length <= MAX_CRASH_REPLAY_BYTES
          ? rawEncoded
          : null;
      if (validEncoded !== null) {
        latest = validEncoded;
      }
      const msgId = Object.hasOwn(msg, 'id') ? (msg as { id?: unknown }).id : undefined;
      if (typeof msgId !== 'number') return;
      const waiter = pending.get(msgId);
      if (waiter) {
        clearTimeout(waiter.timer);
        pending.delete(msgId);
        waiter.resolve(validEncoded ?? latest);
      }
    });
  });

  function requestSnapshot(): Promise<string> {
    if (stopped || !sim) return Promise.resolve(latest);
    if (pending.size >= MAX_PENDING_EXPORTS) return Promise.resolve(latest);
    const id = nextId++;
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(latest);
      }, EXPORT_TIMEOUT_MS);
      pending.set(id, { resolve, timer });
      try {
        sim.send({ v: 1, type: 'exportCrashReplay', id });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        resolve(latest);
      }
    });
  }

  if (allowCollectorAttach) {
    safeCall(() =>
      app.hub?.setCrashReplayProvider?.(() => (latest.length > 0 ? latest : undefined)),
    );
  }

  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  if (allowCollectorAttach && sim) {
    refreshTimer = setInterval(() => {
      if (stopped || doc?.visibilityState === 'hidden') return;
      void requestSnapshot();
    }, refreshMs);
  }

  const copyText =
    safeOpts.copyText ??
    (async (text: string) => {
      await globalThis.navigator?.clipboard?.writeText(text);
    });

  const onKeyDown = (ev: Event) => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      !ke.shiftKey ||
      !ke.altKey ||
      ke.ctrlKey ||
      ke.metaKey
    ) {
      return;
    }
    if (isCleanViewActive(doc) || hasModalOrAriaDialogOpen(doc)) return;
    if (typeof ke.composedPath === 'function') {
      try {
        const path = ke.composedPath();
        if (Array.isArray(path)) {
          for (let i = 0; i < path.length; i++) {
            if (isEditableKeyTarget(path[i] ?? null)) return;
          }
        }
      } catch {
        // Ignore composedPath failures on synthetic events.
      }
    }
    if (isEditableKeyTarget(ke.target) || isEditableKeyTarget(doc?.activeElement ?? null)) return;
    const keyLower = typeof ke.key === 'string' ? ke.key.toLowerCase() : '';
    if (ke.code !== 'KeyR' && keyLower !== 'r') return;
    ke.preventDefault?.();
    void requestSnapshot().then(async (encoded) => {
      if (stopped || !encoded) return;
      try {
        await copyText(encoded);
        safeCall(() => obs.event('crash-replay.copied', { bytes: encoded.length }));
      } catch {
        // Clipboard permission denied; trace remains available via __arcwardExportCrashReplay.
      }
    });
  };
  safeCall(() => target?.addEventListener?.('keydown', onKeyDown));

  const g = globalThis as { __arcwardExportCrashReplay?: () => Promise<string> };
  const prevGlobal = g.__arcwardExportCrashReplay;
  g.__arcwardExportCrashReplay = requestSnapshot;

  let replayPlayer: CrashReplayPlayer | undefined;
  let pillHandle: ReplayPillHandle | null = null;
  let cleanupReplay: (() => void) | undefined;
  const search = safeOpts.search ?? getLocationSearch();
  const encodedReplay = isDevHost ? parseReplayParam(search) : null;
  if (encodedReplay) {
    const lastReplayState: { mode: 'walk' | 'fly' | undefined; flySpeed: number | undefined } = {
      mode: undefined,
      flySpeed: undefined,
    };
    cleanupReplay = () => {
      safeCall(() => replayPlayer?.stop());
      safeCall(() => app?.input?.setExternalMove?.(0, 0));
      pillHandle?.dispose();
      pillHandle = null;
    };
    pillHandle = mountReplayPill(doc, {
      onTogglePause() {
        if (stopped || !replayPlayer) return;
        const st = replayPlayer.state();
        if (st.status === 'playing') {
          replayPlayer.pause();
          safeCall(() => app?.input?.setExternalMove?.(0, 0));
          pillHandle?.setStatus(`Replay paused (${st.tickIndex}/${st.totalTicks})`, 'Play');
        } else if (st.status === 'paused' || st.status === 'idle') {
          replayPlayer.play();
          pillHandle?.setStatus(`Replaying (${st.tickIndex}/${st.totalTicks})`, 'Pause');
        }
      },
      onDismiss: cleanupReplay,
    });
    replayPlayer = createCrashReplayPlayer(encodedReplay, {
      tickHz: safeOpts.tickHz,
      onAnchor(anchor) {
        if (stopped) return;
        lastReplayState.mode = anchor.mode;
        lastReplayState.flySpeed = anchor.flySpeed;
        applyReplayAnchorToSim(sim, anchor);
        safeCall(() => obs.event('crash-replay.playback-started', { tick: anchor.worldTick }));
      },
      onTick(input, tickIndex, totalTicks) {
        if (stopped) return;
        applyReplayTickToApp(app, input, lastReplayState);
        pillHandle?.setStatus(`Replaying (${tickIndex + 1}/${totalTicks})`, 'Pause');
      },
      onComplete(summary) {
        safeCall(() => app?.input?.setExternalMove?.(0, 0));
        pillHandle?.setStatus(`Replay complete (${summary.ticksPlayed}/${summary.totalTicks})`);
        pillHandle?.setStopped();
        safeCall(() =>
          obs.event('crash-replay.playback-complete', {
            ticks: summary.ticksPlayed,
            completed: summary.completed,
          }),
        );
      },
      onError(err) {
        safeCall(() => app?.input?.setExternalMove?.(0, 0));
        pillHandle?.setStatus(`Replay error: ${err.message}`);
        pillHandle?.setStopped();
        safeCall(() => obs.event('crash-replay.playback-error', { message: err.message }));
      },
    });
    if (replayPlayer.state().status !== 'error') {
      const startPlayback = () => {
        if (stopped || !replayPlayer) return;
        const st = replayPlayer.state();
        if (st.status === 'idle') {
          pillHandle?.setStatus(`Replaying (0/${st.totalTicks})`, 'Pause');
          replayPlayer.play();
        }
      };
      if (app?.started && typeof app.started.then === 'function') {
        void app.started.then(
          (ok) => {
            if (ok !== false) startPlayback();
          },
          () => {
            // Do not auto-play if app startup rejected.
          },
        );
      } else {
        startPlayback();
      }
    }
  }

  return {
    get latest() {
      return latest;
    },
    get player() {
      return replayPlayer;
    },
    exportNow: requestSnapshot,
    stop() {
      if (stopped) return;
      stopped = true;
      cleanupReplay?.();
      if (refreshTimer !== undefined) {
        clearInterval(refreshTimer);
        refreshTimer = undefined;
      }
      safeCall(() => target?.removeEventListener?.('keydown', onKeyDown));
      safeCall(offSim);
      for (const [, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.resolve(latest);
      }
      pending.clear();
      if (allowCollectorAttach) {
        safeCall(() => app.hub?.setCrashReplayProvider?.(null));
      }
      if (g.__arcwardExportCrashReplay === requestSnapshot) {
        if (prevGlobal === undefined) delete g.__arcwardExportCrashReplay;
        else g.__arcwardExportCrashReplay = prevGlobal;
      }
    },
  };
}
