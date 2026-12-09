// App-level controller & WCAG 2.2 AA privacy/sovereignty pill for `?flags=live-presence`
// (Multiplayer Phase-2 Live Presence: `RingPresenceDO` + Level-5 `RegionShardDO` + `ExplorerAvatarsPass`).
// Enforces `'stealth'` privacy default, `/r/` zero-network silence, zero `innerHTML`, `#5106`-clean CSS,
// and collision-free `Alt+Shift+P` toggle.
import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { isSharedWorldPathname } from '../shared-world/types.ts';
import {
  createLivePresenceClient,
  type ExplorerAvatarsPayload,
  type LivePresenceClient,
  type LivePresenceClientOptions,
  type LivePresenceStatus,
  type LivePresenceVisibility,
  type LocalExplorerSample,
} from './client.ts';
import {
  formatLivePresenceHealth,
  type LivePresenceHealthDisplay,
  type LivePresenceHealthTone,
} from './health.ts';
import type { PresenceMoveMode } from './wire.ts';

export { formatLivePresenceHealth, type LivePresenceHealthDisplay, type LivePresenceHealthTone };

/** CustomEvent dispatched on `document` whenever live presence status updates. */
export const LIVE_PRESENCE_EVENT = 'arcward:live-presence';
/** CustomEvent dispatched on `document` for `ExplorerAvatarsPass` (`#2435`) remote human + AI poses. */
export const EXPLORER_AVATARS_EVENT = 'arcward:explorer-avatars';
/** Collision-free hotkey (`Alt+Shift+P`) toggling the live-presence privacy/sovereignty pill. */
export const LIVE_PRESENCE_HOTKEY_CODE = 'KeyP';

const STYLE_ID = 'aw-live-presence-style';
const TICK_INTERVAL_MS = 67; // ~15 Hz ceiling matching craft cadence

const LIVE_PRESENCE_CSS = `
.aw-live-presence {
  position: fixed;
  right: 12px;
  top: 64px;
  z-index: 16;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border-radius: 999px;
  border: 1px solid rgba(190, 214, 245, 0.36);
  background: rgba(11, 17, 29, 0.86);
  color: #f3f7ff;
  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
  backdrop-filter: blur(8px);
}
.aw-live-presence[hidden],
body:has(.aw-ui.aw-clean) .aw-live-presence,
.aw-clean .aw-live-presence {
  display: none;
}
.aw-live-presence__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #8aa0bc;
  flex-shrink: 0;
}
.aw-live-presence__dot[data-state="public"] {
  background: #4be39a;
}
.aw-live-presence__label {
  white-space: nowrap;
  color: #dce7fa;
}
.aw-live-presence__health {
  white-space: nowrap;
  padding-left: 6px;
  border-left: 1px solid rgba(186, 210, 244, 0.26);
  color: #a7d8ff;
  font-variant-numeric: tabular-nums;
}
.aw-live-presence__health[hidden] {
  display: none;
}
.aw-live-presence__health[data-health="excellent"] {
  color: #7cf0b4;
}
.aw-live-presence__health[data-health="good"],
.aw-live-presence__health[data-health="connecting"] {
  color: #a7d8ff;
}
.aw-live-presence__health[data-health="degraded"] {
  color: #ffd479;
}
.aw-live-presence__health[data-health="reconnecting"],
.aw-live-presence__health[data-health="offline"] {
  color: #ffb3b8;
}
.aw-live-presence__btn {
  appearance: none;
  border: 1px solid rgba(186, 210, 244, 0.34);
  border-radius: 999px;
  padding: 3px 8px;
  background: rgba(25, 38, 62, 0.9);
  color: #f5f9ff;
  font: inherit;
  cursor: pointer;
}
.aw-live-presence__btn[aria-pressed="true"] {
  background: rgba(45, 118, 92, 0.92);
  border-color: rgba(112, 232, 178, 0.72);
}
.aw-live-presence__btn:focus-visible {
  outline: 2px solid #8ec5ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-live-presence,
  .aw-live-presence__btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-live-presence,
  .aw-live-presence__btn {
    border: 1px solid ButtonText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-live-presence__health {
    border-left-color: ButtonText;
    color: CanvasText;
  }
  .aw-live-presence__btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface AttachLivePresenceOptions
  extends Omit<LivePresenceClientOptions, 'ringKey' | 'circumferenceM' | 'sharedMode'> {
  /** Override pathname detection (tests). Default `location.pathname`. */
  readonly pathname?: string;
  /** Override `Document` for pill & event dispatch. Default `globalThis.document`. */
  readonly doc?: Document | null;
  /** Override `Window` for timers & hotkeys. Default `globalThis.window`. */
  readonly win?: Window | null;
  /** Disable automatic timer ticks in deterministic unit tests (default `false`). */
  readonly manualTickOnly?: boolean;
}

export interface LivePresenceController {
  readonly client: LivePresenceClient;
  status(): LivePresenceStatus;
  setVisibility(visibility: LivePresenceVisibility): void;
  setHideAgents(hide: boolean): void;
  handleWakeup(): void;
  tickNow(): void;
  stop(): void;
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function resolvePathname(explicit: string | undefined): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return globalThis.location?.pathname ?? '/';
  } catch {
    return '/';
  }
}

function readMoveMode(rawMode: unknown): PresenceMoveMode {
  if (
    rawMode === 'walk' ||
    rawMode === 'glide' ||
    rawMode === 'fly' ||
    rawMode === 'flycycle' ||
    rawMode === 'ship'
  ) {
    return rawMode;
  }
  return 'walk';
}

function readAppSample(
  app: Pick<App, 'readLiveView' | 'readCurrentView'> | null | undefined,
): LocalExplorerSample | null {
  if (!app) return null;
  const view =
    typeof app.readLiveView === 'function'
      ? app.readLiveView()
      : typeof app.readCurrentView === 'function'
        ? app.readCurrentView()
        : null;
  if (!view?.pos) return null;
  const look = view.look;
  const yaw = Array.isArray(look) && Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = Array.isArray(look) && Number.isFinite(look[1]) ? look[1] : 0;
  return {
    pos: view.pos,
    yaw,
    pitch,
    mode: readMoveMode((view as { mode?: unknown }).mode),
  };
}

/** Guards `Alt+Shift+P` against IME, repeat, editables, open modals, and Clean View. */
export function shouldToggleLivePresencePill(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== LIVE_PRESENCE_HOTKEY_CODE) return false;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement ?? null)) {
    return false;
  }
  if (hasOpenModalDialog(doc)) return false;
  if (doc?.documentElement?.classList?.contains('aw-clean')) return false;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return false;
    } catch {
      // Ignore stub doc errors.
    }
  }
  return true;
}

export function attachLivePresence(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachLivePresenceOptions = {},
): LivePresenceController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const pathname = resolvePathname(safeOpts.pathname);
  const sharedMode = isSharedWorldPathname(pathname);
  const doc = safeOpts.doc !== undefined ? safeOpts.doc : (globalThis.document ?? null);
  const win = safeOpts.win !== undefined ? safeOpts.win : (globalThis.window ?? null);

  let pillEl: HTMLElement | null = null;
  let dotEl: HTMLElement | null = null;
  let labelEl: HTMLElement | null = null;
  let healthEl: HTMLElement | null = null;
  let visBtn: HTMLButtonElement | null = null;
  let agentsBtn: HTMLButtonElement | null = null;
  let styleEl: HTMLStyleElement | null = null;
  let pillVisible = sharedMode;
  let stopped = false;

  const dispatchCustom = (name: string, detail: unknown): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } catch {
      // Isolate headless/stub document errors.
    }
  };

  const renderPill = (st: LivePresenceStatus): void => {
    if (!pillEl || !dotEl || !labelEl || !healthEl || !visBtn || !agentsBtn) return;
    pillEl.hidden = !pillVisible;
    dotEl.setAttribute('data-state', st.visibility);
    if (!st.sharedMode) {
      labelEl.textContent = 'Solo /r/ (offline)';
    } else if (st.visibility === 'stealth') {
      const total = st.nearbyHumans + st.nearbyAgents;
      labelEl.textContent = total > 0 ? `Stealth · ${total} nearby` : 'Stealth';
    } else {
      labelEl.textContent = `Public · ${st.nearbyHumans}H ${st.nearbyAgents}AI`;
    }
    const health = formatLivePresenceHealth(st);
    if (!health.text) {
      healthEl.hidden = true;
      if (healthEl.textContent !== '') healthEl.textContent = '';
      healthEl.removeAttribute('data-health');
      healthEl.title = health.title;
    } else {
      healthEl.hidden = false;
      healthEl.setAttribute('data-health', health.tone);
      healthEl.title = health.title;
      if (healthEl.textContent !== health.text) {
        healthEl.textContent = health.text;
      }
    }
    visBtn.textContent = st.visibility === 'public' ? 'Go Stealth' : 'Go Public';
    visBtn.setAttribute('aria-pressed', st.visibility === 'public' ? 'true' : 'false');
    visBtn.disabled = !st.sharedMode;
    agentsBtn.textContent = st.hideAgents ? 'AI Hidden' : 'AI Visible';
    agentsBtn.setAttribute('aria-pressed', st.hideAgents ? 'false' : 'true');
  };

  const client = createLivePresenceClient({
    ...safeOpts,
    ringKey: safeRingKey(app?.spec),
    circumferenceM: app?.spec?.circumferenceM ?? 0,
    sharedMode,
    readSample: safeOpts.readSample ?? (() => readAppSample(app)),
    onAvatarsChange: (payload: ExplorerAvatarsPayload) => {
      safeOpts.onAvatarsChange?.(payload);
      // Map remote actors to the exact `ExplorerAvatarsPass` (`arcward:explorer-avatars`) bridge shape.
      const avatars = payload.actors.map((a) => ({
        id: `${a.actorKind}:${a.entityId}`,
        actorKind: a.actorKind,
        form: a.mode === 'flycycle' || a.mode === 'ship' ? a.mode : 'explorer',
        pos: a.pos,
        yawRad: a.yaw,
        pitchRad: a.pitch,
        velS: a.vx,
        velU: a.vy,
        velH: a.vz,
      }));
      dispatchCustom(EXPLORER_AVATARS_EVENT, {
        ringKey: payload.ringKey,
        hideAgents: payload.hideAgents,
        clear: avatars.length === 0,
        avatars,
        actors: payload.actors,
      });
    },
    onStatusChange: (status: LivePresenceStatus) => {
      renderPill(status);
      safeOpts.onStatusChange?.(status);
      dispatchCustom(LIVE_PRESENCE_EVENT, status);
    },
  });

  const onVisClick = (): void => {
    if (stopped) return;
    const cur = client.status().visibility;
    client.setVisibility(cur === 'public' ? 'stealth' : 'public');
  };

  const onAgentsClick = (): void => {
    if (stopped) return;
    client.setHideAgents(!client.status().hideAgents);
  };

  // Mount accessible zero-innerHTML privacy & AI-sovereignty pill when DOM is available.
  if (doc && typeof doc.createElement === 'function' && doc.body) {
    if (!doc.getElementById?.(STYLE_ID) && doc.head) {
      styleEl = doc.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = LIVE_PRESENCE_CSS;
      doc.head.appendChild(styleEl);
    }

    pillEl = doc.createElement('aside');
    pillEl.className = 'aw-live-presence';
    pillEl.setAttribute('role', 'region');
    pillEl.setAttribute('aria-label', 'Live presence privacy controls');
    pillEl.setAttribute('data-panel', 'live-presence');

    dotEl = doc.createElement('span');
    dotEl.className = 'aw-live-presence__dot';
    dotEl.setAttribute('aria-hidden', 'true');

    labelEl = doc.createElement('span');
    labelEl.className = 'aw-live-presence__label';
    labelEl.setAttribute('aria-live', 'polite');

    healthEl = doc.createElement('span');
    healthEl.className = 'aw-live-presence__health';
    healthEl.setAttribute('role', 'status');
    healthEl.setAttribute('aria-live', 'polite');
    healthEl.setAttribute('aria-atomic', 'true');
    healthEl.setAttribute('data-role', 'link-health');

    visBtn = doc.createElement('button');
    visBtn.type = 'button';
    visBtn.className = 'aw-live-presence__btn';
    visBtn.addEventListener('click', onVisClick);

    agentsBtn = doc.createElement('button');
    agentsBtn.type = 'button';
    agentsBtn.className = 'aw-live-presence__btn';
    agentsBtn.addEventListener('click', onAgentsClick);

    pillEl.appendChild(dotEl);
    pillEl.appendChild(labelEl);
    pillEl.appendChild(healthEl);
    pillEl.appendChild(visBtn);
    pillEl.appendChild(agentsBtn);
    doc.body.appendChild(pillEl);
    renderPill(client.status());
  }

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    if (!shouldToggleLivePresencePill(ev as KeyboardEvent, doc)) return;
    (ev as KeyboardEvent).preventDefault?.();
    pillVisible = !pillVisible;
    renderPill(client.status());
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.visibilityState === 'visible') {
      client.handleWakeup();
    }
  };

  const onOnline = (): void => {
    if (stopped) return;
    client.handleWakeup();
  };

  const onOffline = (): void => {
    if (stopped) return;
    client.handleOffline();
  };

  win?.addEventListener?.('keydown', onKeyDown);
  win?.addEventListener?.('online', onOnline);
  win?.addEventListener?.('offline', onOffline);
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  let unsubRing: (() => void) | null = null;
  if (typeof app?.onRingChange === 'function') {
    unsubRing = app.onRingChange((update: AppRingUpdate) => {
      if (stopped) return;
      client.setRing(safeRingKey(update?.spec), update?.spec?.circumferenceM ?? 0);
    });
  }

  let timerId: ReturnType<typeof setInterval> | null = null;
  if (!safeOpts.manualTickOnly && sharedMode) {
    client.tick();
    timerId = setInterval(() => {
      if (!stopped) client.tick();
    }, TICK_INTERVAL_MS);
  }

  return {
    client,
    status: () => client.status(),
    setVisibility: (v) => client.setVisibility(v),
    setHideAgents: (h) => client.setHideAgents(h),
    handleWakeup: () => client.handleWakeup(),
    tickNow: () => client.tick(),
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      if (unsubRing) {
        try {
          unsubRing();
        } catch {
          // Ignore teardown errors.
        }
        unsubRing = null;
      }
      win?.removeEventListener?.('keydown', onKeyDown);
      win?.removeEventListener?.('online', onOnline);
      win?.removeEventListener?.('offline', onOffline);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      visBtn?.removeEventListener('click', onVisClick);
      agentsBtn?.removeEventListener('click', onAgentsClick);
      pillEl?.remove?.();
      styleEl?.remove?.();
      pillEl = null;
      dotEl = null;
      labelEl = null;
      healthEl = null;
      visBtn = null;
      agentsBtn = null;
      styleEl = null;
      client.stop();
    },
  };
}
