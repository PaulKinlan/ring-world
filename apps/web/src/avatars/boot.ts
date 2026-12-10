// Lazy-loaded `?flags=explorer-avatars` controller (Phase 2 Render):
// Smoothly interpolates remote human explorer & AI-Agent poses via `AvatarInterpolator` and
// streams them to `ExplorerAvatarsPass` (`order 349`), honoring client-side `hideAgents`
// human sovereignty (`Alt+Shift+V`), `prefers-reduced-motion`, and zero GPU work when empty.
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { NetWorkerOutMessage } from '../live-presence/net-protocol.ts';
import {
  acquireSharedNetWorkerHost,
  type NetWorkerHost,
} from '../live-presence/net-worker-host.ts';
import { WebAvatarInterpolator } from './interpolator.ts';
import { canUseAvatarSab } from './packed.ts';
import {
  type AvatarBridgeItem,
  createExplorerAvatarsSender,
  type ExplorerAvatarsSender,
  sanitizeAvatarBridgeList,
} from './render-bridge.ts';

/** Document CustomEvent carrying remote explorer & AI-Agent pose snapshots (`{ avatars, hideAgents? }`). */
export const EXPLORER_AVATARS_EVENT = 'arcward:explorer-avatars';
/** Document CustomEvent reporting active avatar counts & `hideAgents` human-sovereignty state. */
export const EXPLORER_AVATARS_STATUS_EVENT = 'arcward:explorer-avatars-status';
/** Collision-free hotkey toggling client-side `hideAgents` filtering (`Alt+Shift+V`). */
export const EXPLORER_AVATARS_HIDE_AGENTS_KEY = 'KeyV';
export const EXPLORER_AVATARS_TICK_MS = 60;
const MIN_AVATARS_TICK_MS = 30;
const MAX_AVATARS_TICK_MS = 3_600_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate hook/listener teardown errors.
  }
}

export interface ExplorerAvatarsEventDetail {
  readonly avatars?: readonly AvatarBridgeItem[];
  readonly hideAgents?: boolean;
  readonly clear?: boolean;
}

export interface ExplorerAvatarsStatusDetail {
  readonly visible: boolean;
  readonly hideAgents: boolean;
  readonly trackedCount: number;
  readonly renderedCount: number;
}

export interface ExplorerAvatarsController {
  readonly visible: boolean;
  readonly hideAgents: boolean;
  readonly trackedCount: number;
  setVisible(visible: boolean): void;
  setHideAgents(hide: boolean): void;
  ingest(avatars: readonly AvatarBridgeItem[], nowS?: number): void;
  flush(nowS?: number): void;
  clear(): void;
  stop(): void;
}

export interface AttachExplorerAvatarsOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ExplorerAvatarsSender | null;
  readonly doc?: Document;
  readonly win?: Window;
  readonly tickMs?: number;
  readonly hideAgents?: boolean;
  readonly nowS?: () => number;
  /** Route remote avatar interpolation & Render Worker feed through the dedicated `net` Web Worker. Default `true` when `renderPort` is supplied. */
  readonly useNetWorker?: boolean;
  /** Optional `NetWorkerHost` injection for deterministic worker-pipeline tests. */
  readonly netHost?: NetWorkerHost | null;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function readReducedMotion(win: Window | undefined): boolean {
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function shouldIgnoreExplorerAvatarsKeyEvent(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i] ?? null)) return true;
        }
      }
    } catch {
      // Ignore composedPath throws on synthetic keyboard events.
    }
  }
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement ?? null)) {
    return true;
  }
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore modal checks on stub documents.
  }
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc?.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  return false;
}

/** Deterministic nearby pair (1 human explorer + 1 clearly badged AI-Agent scout) for previews/tests. */
export function buildPreviewAvatars(origin: RingPos): AvatarBridgeItem[] {
  const safeOrigin = isPlainObject(origin) ? origin : {};
  const rawTs0 = own(safeOrigin, 'ts0');
  const rawS = own(safeOrigin, 's');
  const rawU = own(safeOrigin, 'u');
  const rawH = own(safeOrigin, 'h');
  const ts0 = typeof rawTs0 === 'number' && Number.isFinite(rawTs0) ? rawTs0 : 0;
  const s = typeof rawS === 'number' && Number.isFinite(rawS) ? rawS : 0;
  const u = typeof rawU === 'number' && Number.isFinite(rawU) ? rawU : 0;
  const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
  return [
    {
      id: 'human-wayfarer',
      actorKind: 'human',
      form: 'explorer',
      pos: { ts0, s: s + 24, u: u - 6, h },
      yawRad: Math.PI * 0.85,
      accentHue: 0.25,
    },
    {
      id: 'agent:surveyor-01',
      actorKind: 'agent',
      form: 'flycycle',
      pos: { ts0, s: s + 38, u: u + 9, h: h + 4 },
      yawRad: 0.2,
      velS: 18,
      accentHue: 0.65,
    },
  ];
}

export function attachExplorerAvatars(
  app: App,
  opts: AttachExplorerAvatarsOptions = {},
): ExplorerAvatarsController {
  const safeOpts: AttachExplorerAvatarsOptions = isPlainObject(opts)
    ? (opts as AttachExplorerAvatarsOptions)
    : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const rawTickMs = safeOpts.tickMs;
  const tickMs =
    typeof rawTickMs === 'number' && Number.isFinite(rawTickMs)
      ? Math.max(MIN_AVATARS_TICK_MS, Math.min(MAX_AVATARS_TICK_MS, Math.floor(rawTickMs)))
      : EXPLORER_AVATARS_TICK_MS;

  const canDelegateToNetWorker =
    !safeOpts.renderSender &&
    Boolean(safeOpts.renderPort) &&
    typeof safeOpts.nowS !== 'function' &&
    safeOpts.useNetWorker !== false;

  let netHost: NetWorkerHost | null = null;
  if (canDelegateToNetWorker) {
    if (safeOpts.netHost) {
      safeOpts.netHost.retain();
      netHost = safeOpts.netHost;
    } else {
      netHost = acquireSharedNetWorkerHost();
    }
  }

  const sender: ExplorerAvatarsSender | null = netHost
    ? null
    : (safeOpts.renderSender ??
      (safeOpts.renderPort ? createExplorerAvatarsSender(safeOpts.renderPort) : null));
  const nowFn = typeof safeOpts.nowS === 'function' ? safeOpts.nowS : () => Date.now() / 1000;
  const safeNowS = (): number => {
    try {
      const v = nowFn();
      return typeof v === 'number' && Number.isFinite(v) ? v : Date.now() / 1000;
    } catch {
      return Date.now() / 1000;
    }
  };

  const interpolator = new WebAvatarInterpolator();
  let stopped = false;
  let visible = true;
  let hideAgents = Boolean(safeOpts.hideAgents);
  let activeSpec: RingSpec | null = app?.spec ?? null;
  let activeKey: RingKey | null = activeSpec ? safeRingKey(activeSpec) : null;
  let reducedMotion = readReducedMotion(win);
  let lastWasEmpty = true;
  let workerTrackedCount = 0;
  const workerClientId = netHost ? netHost.nextClientId() : 0;

  const emitStatus = (renderedCount: number, trackedCount = interpolator.size): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(
        new CustomEvent<ExplorerAvatarsStatusDetail>(EXPLORER_AVATARS_STATUS_EVENT, {
          detail: {
            visible,
            hideAgents,
            trackedCount,
            renderedCount,
          },
        }),
      );
    } catch {
      // Ignore synthetic document dispatch failures in minimal test harnesses.
    }
  };

  let unsubNetHost: (() => void) | null = null;
  if (netHost && safeOpts.renderPort) {
    netHost.setAvatarsDirectAttached(true);
    unsubNetHost = netHost.subscribe((msg: NetWorkerOutMessage) => {
      if (stopped || msg.type !== 'av:status' || msg.id !== workerClientId) return;
      workerTrackedCount = msg.trackedCount;
      hideAgents = msg.hideAgents;
      visible = msg.visible;
      emitStatus(msg.renderedCount, msg.trackedCount);
    });
    netHost.post(
      {
        type: 'av:attach',
        id: workerClientId,
        port: safeOpts.renderPort,
        ringKey: activeKey ?? '',
        circumferenceM: activeSpec?.circumferenceM ?? 0,
        visible,
        hideAgents,
        reducedMotion,
        tickMs,
        useSab: canUseAvatarSab(),
      },
      [safeOpts.renderPort],
    );
  }

  const flush = (tS?: number): void => {
    if (stopped) return;
    if (netHost) {
      netHost.post({
        type: 'av:flush',
        id: workerClientId,
        ...(typeof tS === 'number' && Number.isFinite(tS) ? { nowS: tS } : {}),
      });
      return;
    }
    if (!sender || !activeSpec || !activeKey) return;
    const t = typeof tS === 'number' && Number.isFinite(tS) ? tS : safeNowS();
    const sampled = interpolator.sample(t, activeSpec, { hideAgents });
    if (sampled.length === 0) {
      if (!lastWasEmpty) {
        lastWasEmpty = true;
        sender.clear(activeKey);
        emitStatus(0);
      }
      return;
    }
    lastWasEmpty = false;
    sender.send(activeKey, sampled, {
      active: visible,
      hideAgents,
      reducedMotion,
    });
    emitStatus(sampled.length);
  };

  const ingest = (avatars: readonly AvatarBridgeItem[], tS?: number): void => {
    if (stopped || !activeSpec) return;
    if (netHost) {
      netHost.post({
        type: 'av:ingest',
        id: workerClientId,
        avatars: sanitizeAvatarBridgeList(avatars),
        ...(typeof tS === 'number' && Number.isFinite(tS) ? { nowS: tS } : {}),
      });
      return;
    }
    const t = typeof tS === 'number' && Number.isFinite(tS) ? tS : safeNowS();
    interpolator.ingest(avatars, t, activeSpec);
    flush(t);
  };

  const onAvatarsEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<ExplorerAvatarsEventDetail>>)?.detail;
    if (!isPlainObject(detail)) return;
    const rawHide = own(detail, 'hideAgents');
    if (typeof rawHide === 'boolean' && rawHide !== hideAgents) {
      hideAgents = rawHide;
      if (netHost) {
        netHost.post({ type: 'av:setState', id: workerClientId, hideAgents });
      } else {
        sender?.setHideAgents(hideAgents);
      }
    }
    if (own(detail, 'clear') === true) {
      if (netHost) {
        workerTrackedCount = 0;
        netHost.post({ type: 'av:clear', id: workerClientId });
      } else {
        interpolator.clear();
        lastWasEmpty = true;
        sender?.clear(activeKey ?? undefined);
        emitStatus(0);
      }
      return;
    }
    const rawAvatars = own(detail, 'avatars');
    if (Array.isArray(rawAvatars)) {
      const clean = sanitizeAvatarBridgeList(rawAvatars);
      ingest(clean);
    } else {
      flush();
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || !e) return;
    if (
      !e.altKey ||
      !e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.code !== EXPLORER_AVATARS_HIDE_AGENTS_KEY
    ) {
      return;
    }
    if (shouldIgnoreExplorerAvatarsKeyEvent(e, doc)) return;
    e.preventDefault?.();
    hideAgents = !hideAgents;
    if (netHost) {
      netHost.post({ type: 'av:setState', id: workerClientId, hideAgents });
    } else {
      sender?.setHideAgents(hideAgents);
      flush();
    }
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    const hidden = doc?.visibilityState === 'hidden';
    if (netHost) {
      netHost.post({ type: 'av:visibility', id: workerClientId, hidden });
      return;
    }
    if (!hidden && interpolator.size > 0) {
      flush();
    }
  };

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((update: AppRingUpdate) => {
      if (stopped) return;
      activeSpec = update?.spec ?? null;
      activeKey = activeSpec ? safeRingKey(activeSpec) : null;
      if (netHost) {
        workerTrackedCount = 0;
        netHost.post({
          type: 'av:setRing',
          id: workerClientId,
          ringKey: activeKey,
          circumferenceM: activeSpec?.circumferenceM ?? 0,
        });
      } else {
        interpolator.clear();
        lastWasEmpty = true;
        sender?.clear();
        emitStatus(0);
      }
    });
  } catch {
    unsubRing = undefined;
  }

  let mediaQuery: MediaQueryList | undefined;
  try {
    mediaQuery = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
  } catch {
    mediaQuery = undefined;
  }
  const onMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    if (netHost) {
      netHost.post({ type: 'av:setState', id: workerClientId, reducedMotion });
    } else {
      sender?.setReducedMotion(reducedMotion);
    }
  };
  safeCall(() => mediaQuery?.addEventListener?.('change', onMotionChange));
  safeCall(() => doc?.addEventListener?.(EXPLORER_AVATARS_EVENT, onAvatarsEvent));
  safeCall(() => doc?.addEventListener?.('visibilitychange', onVisibilityChange));
  safeCall(() => win?.addEventListener?.('keydown', onKeyDown));

  // Main-thread 60 ms interpolation timer is completely skipped when the net Web Worker owns the feed.
  const timer =
    !netHost && typeof setInterval === 'function'
      ? setInterval(() => {
          if (stopped || doc?.visibilityState === 'hidden') return;
          if (interpolator.size > 0) flush();
        }, tickMs)
      : null;

  return {
    get visible() {
      return visible;
    },
    get hideAgents() {
      return hideAgents;
    },
    get trackedCount() {
      return netHost ? workerTrackedCount : interpolator.size;
    },
    setVisible(next: boolean) {
      if (stopped) return;
      visible = Boolean(next);
      if (netHost) {
        netHost.post({ type: 'av:setState', id: workerClientId, visible });
      } else {
        sender?.setActive(visible);
        flush();
      }
    },
    setHideAgents(next: boolean) {
      if (stopped) return;
      hideAgents = Boolean(next);
      if (netHost) {
        netHost.post({ type: 'av:setState', id: workerClientId, hideAgents });
      } else {
        sender?.setHideAgents(hideAgents);
        flush();
      }
    },
    ingest,
    flush,
    clear() {
      if (stopped) return;
      if (netHost) {
        workerTrackedCount = 0;
        netHost.post({ type: 'av:clear', id: workerClientId });
      } else {
        interpolator.clear();
        lastWasEmpty = true;
        sender?.clear(activeKey ?? undefined);
        emitStatus(0);
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      safeCall(unsubRing);
      safeCall(() => mediaQuery?.removeEventListener?.('change', onMotionChange));
      safeCall(() => doc?.removeEventListener?.(EXPLORER_AVATARS_EVENT, onAvatarsEvent));
      safeCall(() => doc?.removeEventListener?.('visibilitychange', onVisibilityChange));
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      if (netHost) {
        safeCall(unsubNetHost);
        unsubNetHost = null;
        netHost.setAvatarsDirectAttached(false);
        netHost.post({ type: 'av:detach', id: workerClientId });
        netHost.release();
        netHost = null;
      } else {
        interpolator.clear();
        safeCall(() => sender?.clear(activeKey ?? undefined));
        safeCall(() => sender?.close());
      }
    },
  };
}
