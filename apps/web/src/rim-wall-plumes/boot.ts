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
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function pickOwnPatch(raw: object): Partial<RimWallPlumesConfigInput> {
  const next: Record<string, unknown> = {};
  if (Object.hasOwn(raw, 'active')) next.active = own(raw, 'active');
  if (Object.hasOwn(raw, 'reducedMotion')) next.reducedMotion = own(raw, 'reducedMotion');
  return next as Partial<RimWallPlumesConfigInput>;
}

export function attachRimWallPlumes(
  app: App,
  opts: AttachRimWallPlumesOptions | null | undefined = {},
): RimWallPlumesController {
  const safeOpts: AttachRimWallPlumesOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const doc =
    safeOpts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: RimWallPlumesSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createRimWallPlumesSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let plumesConfig: RimWallPlumesConfigInput = { active: true };

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate render-sender failures.
    }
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
    try {
      sender.send(activeKey, {
        ...plumesConfig,
        reducedMotion,
      });
    } catch {
      // Isolate render-sender failures.
    }
  };

  const onPlumesStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<RimWallPlumesConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const cleanPatch = pickOwnPatch(detail);
    plumesConfig = sanitizeRimWallPlumesConfig({ ...plumesConfig, ...cleanPatch });
    if (typeof cleanPatch.reducedMotion === 'boolean') {
      reducedMotion = cleanPatch.reducedMotion;
    }
    pushState();
  };

  try {
    doc?.addEventListener?.(RIM_WALL_PLUMES_STATE_EVENT, onPlumesStateEvent, { passive: true });
  } catch {
    // Ignore detached or stubbed document targets.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      activeKey = safeRingKey(next?.spec);
      pushState();
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app?.spec) return;
        activeKey = safeRingKey(app.spec);
        pushState();
      })
      .catch(() => {});
  }

  pushState();

  return {
    refreshNow: pushState,
    setPlumesState(patch) {
      if (stopped || !patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      const cleanPatch = pickOwnPatch(patch);
      plumesConfig = sanitizeRimWallPlumesConfig({ ...plumesConfig, ...cleanPatch });
      if (typeof cleanPatch.reducedMotion === 'boolean') {
        reducedMotion = cleanPatch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        mql?.removeEventListener?.('change', onMqlChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        doc?.removeEventListener?.(RIM_WALL_PLUMES_STATE_EVENT, onPlumesStateEvent);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore teardown errors.
      }
    },
  };
}
