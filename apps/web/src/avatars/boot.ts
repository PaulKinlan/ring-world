// Lazy-loaded `?flags=explorer-avatars` controller (Phase 2 Render):
// Smoothly interpolates remote human explorer & AI-Agent poses via `AvatarInterpolator` and
// streams them to `ExplorerAvatarsPass` (`order 349`), honoring client-side `hideAgents`
// human sovereignty (`Alt+Shift+V`), `prefers-reduced-motion`, and zero GPU work when empty.
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { WebAvatarInterpolator } from './interpolator.ts';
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
}

function safeRingKey(spec: RingSpec): RingKey | null {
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

export function shouldIgnoreExplorerAvatarsKeyEvent(e: KeyboardEvent, doc: Document): boolean {
  if (e.repeat || e.isComposing) return true;
  if (isEditableKeyTarget(e.target)) return true;
  if (hasOpenModalDialog(doc)) return true;
  return false;
}

/** Deterministic nearby pair (1 human explorer + 1 clearly badged AI-Agent scout) for previews/tests. */
export function buildPreviewAvatars(origin: RingPos): AvatarBridgeItem[] {
  return [
    {
      id: 'human-wayfarer',
      actorKind: 'human',
      form: 'explorer',
      pos: { ts0: origin.ts0, s: origin.s + 24, u: origin.u - 6, h: origin.h },
      yawRad: Math.PI * 0.85,
      accentHue: 0.25,
    },
    {
      id: 'agent:surveyor-01',
      actorKind: 'agent',
      form: 'flycycle',
      pos: { ts0: origin.ts0, s: origin.s + 38, u: origin.u + 9, h: origin.h + 4 },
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
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sender: ExplorerAvatarsSender | null =
    opts.renderSender ?? (opts.renderPort ? createExplorerAvatarsSender(opts.renderPort) : null);
  const nowS = opts.nowS ?? (() => Date.now() / 1000);

  const interpolator = new WebAvatarInterpolator();
  let stopped = false;
  let visible = true;
  let hideAgents = Boolean(opts.hideAgents);
  let activeSpec: RingSpec | null = app.spec ?? null;
  let activeKey: RingKey | null = activeSpec ? safeRingKey(activeSpec) : null;
  let reducedMotion = readReducedMotion(win);
  let lastWasEmpty = true;

  const emitStatus = (renderedCount: number): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(
        new CustomEvent<ExplorerAvatarsStatusDetail>(EXPLORER_AVATARS_STATUS_EVENT, {
          detail: {
            visible,
            hideAgents,
            trackedCount: interpolator.size,
            renderedCount,
          },
        }),
      );
    } catch {
      // Ignore synthetic document dispatch failures in minimal test harnesses.
    }
  };

  const flush = (tS?: number): void => {
    if (stopped || !sender || !activeSpec || !activeKey) return;
    const t = tS ?? nowS();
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
    const t = tS ?? nowS();
    interpolator.ingest(avatars, t, activeSpec);
    flush(t);
  };

  const onAvatarsEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<ExplorerAvatarsEventDetail>>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (typeof detail.hideAgents === 'boolean' && detail.hideAgents !== hideAgents) {
      hideAgents = detail.hideAgents;
      sender?.setHideAgents(hideAgents);
    }
    if (detail.clear) {
      interpolator.clear();
      lastWasEmpty = true;
      sender?.clear(activeKey ?? undefined);
      emitStatus(0);
      return;
    }
    if (Array.isArray(detail.avatars)) {
      const clean = sanitizeAvatarBridgeList(detail.avatars);
      ingest(clean);
    } else {
      flush();
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc) return;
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
    e.preventDefault();
    hideAgents = !hideAgents;
    sender?.setHideAgents(hideAgents);
    flush();
  };

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = update.spec;
    activeKey = safeRingKey(activeSpec);
    interpolator.clear();
    lastWasEmpty = true;
    sender?.clear();
    emitStatus(0);
  });

  const mediaQuery = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const onMotionChange = (ev: MediaQueryListEvent): void => {
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };
  mediaQuery?.addEventListener?.('change', onMotionChange);
  doc?.addEventListener(EXPLORER_AVATARS_EVENT, onAvatarsEvent);
  win?.addEventListener('keydown', onKeyDown);

  const tickMs = Math.max(30, opts.tickMs ?? EXPLORER_AVATARS_TICK_MS);
  const timer =
    typeof setInterval === 'function'
      ? setInterval(() => {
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
      return interpolator.size;
    },
    setVisible(next: boolean) {
      visible = Boolean(next);
      sender?.setActive(visible);
      flush();
    },
    setHideAgents(next: boolean) {
      hideAgents = Boolean(next);
      sender?.setHideAgents(hideAgents);
      flush();
    },
    ingest,
    flush,
    clear() {
      interpolator.clear();
      lastWasEmpty = true;
      sender?.clear(activeKey ?? undefined);
      emitStatus(0);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      unsubRing?.();
      mediaQuery?.removeEventListener?.('change', onMotionChange);
      doc?.removeEventListener(EXPLORER_AVATARS_EVENT, onAvatarsEvent);
      win?.removeEventListener('keydown', onKeyDown);
      interpolator.clear();
      sender?.clear(activeKey ?? undefined);
      sender?.close();
    },
  };
}
