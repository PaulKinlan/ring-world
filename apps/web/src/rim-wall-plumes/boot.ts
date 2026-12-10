// Lazy-loaded main-thread controller for `?flags=rim-wall-plumes` (Refs #2219).
// Syncs active ring key and `prefers-reduced-motion: reduce` into `RimWallPlumesPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createRimWallPlumesSender,
  type RimWallPlumesConfigInput,
  type RimWallPlumesSender,
  sanitizeRimWallPlumesConfig,
} from './render-bridge.ts';

export const RIM_WALL_PLUMES_STATE_EVENT = 'arcward:rim-wall-plumes-state';

export interface RimWallPlumesController {
  refreshNow(): void;
  setPlumesState(patch: Partial<RimWallPlumesConfigInput>): void;
  stop(): void;
}

export interface AttachRimWallPlumesOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: RimWallPlumesSender | null;
  readonly win?: Pick<Window, 'matchMedia'>;
  readonly doc?: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function attachRimWallPlumes(
  app: App,
  opts: AttachRimWallPlumesOptions = {},
): RimWallPlumesController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const doc =
    opts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: RimWallPlumesSender | null =
    opts.renderSender ?? (opts.renderPort ? createRimWallPlumesSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let plumesConfig: RimWallPlumesConfigInput = { active: true };

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
      mql.addEventListener?.('change', onMqlChange);
    } catch {
      mql = null;
    }
  }

  const pushState = (): void => {
    if (stopped || !sender) return;
    if (!activeKey && app?.spec) {
      activeKey = safeRingKey(app.spec);
    }
    if (!activeKey) return;
    sender.send(activeKey, {
      ...plumesConfig,
      reducedMotion,
    });
  };

  const onPlumesStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<RimWallPlumesConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    plumesConfig = sanitizeRimWallPlumesConfig({ ...plumesConfig, ...detail });
    if (typeof detail.reducedMotion === 'boolean') {
      reducedMotion = detail.reducedMotion;
    }
    pushState();
  };

  doc?.addEventListener(RIM_WALL_PLUMES_STATE_EVENT, onPlumesStateEvent, { passive: true });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    pushState();
  });

  if (!activeKey && app?.started) {
    void app.started.then((ok) => {
      if (stopped || !ok || !app.spec) return;
      activeKey = safeRingKey(app.spec);
      pushState();
    });
  }

  pushState();

  return {
    refreshNow: pushState,
    setPlumesState(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      plumesConfig = sanitizeRimWallPlumesConfig({ ...plumesConfig, ...patch });
      if (typeof patch.reducedMotion === 'boolean') {
        reducedMotion = patch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      doc?.removeEventListener(RIM_WALL_PLUMES_STATE_EVENT, onPlumesStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
