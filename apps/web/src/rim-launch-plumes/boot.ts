// Lazy-loaded main-thread controller for `?flags=rim-launch-plumes` (Refs #1394, Refs #2219).
// Syncs active ring key, `prefers-reduced-motion: reduce`, and optional M6 system-space
// rim-port launch arcs into `RimLaunchPlumesPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createRimLaunchPlumesSender,
  type RimLaunchPlumesConfigInput,
  type RimLaunchPlumesSender,
  sanitizeRimLaunchPlumesConfig,
} from './render-bridge.ts';

export const RIM_LAUNCH_PLUMES_STATE_EVENT = 'arcward:rim-launch-plumes-state';
const SYSTEM_SPACE_RENDER_EVENT_NAME = 'arcward:system-space-render';

export interface RimLaunchPlumesController {
  refreshNow(): void;
  setOverride(patch: Partial<RimLaunchPlumesConfigInput>): void;
  stop(): void;
}

export interface AttachRimLaunchPlumesOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: RimLaunchPlumesSender | null;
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

function pickOwnPatch(raw: object): Partial<RimLaunchPlumesConfigInput> {
  const next: Record<string, unknown> = {};
  if (Object.hasOwn(raw, 'enabled')) next.enabled = own(raw, 'enabled');
  if (Object.hasOwn(raw, 'intensity')) next.intensity = own(raw, 'intensity');
  if (Object.hasOwn(raw, 'corridorAzimuthRad')) {
    next.corridorAzimuthRad = own(raw, 'corridorAzimuthRad');
  }
  if (Object.hasOwn(raw, 'reducedMotion')) next.reducedMotion = own(raw, 'reducedMotion');
  return next as Partial<RimLaunchPlumesConfigInput>;
}

export function attachRimLaunchPlumes(
  app: App,
  opts: AttachRimLaunchPlumesOptions | null | undefined = {},
): RimLaunchPlumesController {
  const safeOpts: AttachRimLaunchPlumesOptions =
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
  const sender: RimLaunchPlumesSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createRimLaunchPlumesSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let plumeConfig: RimLaunchPlumesConfigInput = { enabled: true };
  let launchIntensityBoost: number | undefined;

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
    const effectiveIntensity = plumeConfig.intensity ?? launchIntensityBoost;
    try {
      sender.send(activeKey, {
        ...plumeConfig,
        ...(effectiveIntensity !== undefined ? { intensity: effectiveIntensity } : {}),
        reducedMotion,
      });
    } catch {
      // Isolate render-sender failures.
    }
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ active?: boolean; launchArcProgress?: number }>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const active = own(detail, 'active');
    const progress = own(detail, 'launchArcProgress');
    const arc =
      active === true && typeof progress === 'number' && Number.isFinite(progress)
        ? Math.max(0, Math.min(1, progress))
        : 0;
    const nextBoost = arc > 0.01 ? 0.65 + 0.35 * arc : undefined;
    if (nextBoost !== launchIntensityBoost) {
      launchIntensityBoost = nextBoost;
      pushState();
    }
  };

  const onPlumesStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<RimLaunchPlumesConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const cleanPatch = pickOwnPatch(detail);
    plumeConfig = sanitizeRimLaunchPlumesConfig({ ...plumeConfig, ...cleanPatch });
    if (typeof cleanPatch.reducedMotion === 'boolean') {
      reducedMotion = cleanPatch.reducedMotion;
    }
    pushState();
  };

  try {
    doc?.addEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
    doc?.addEventListener?.(RIM_LAUNCH_PLUMES_STATE_EVENT, onPlumesStateEvent);
  } catch {
    // Ignore detached or stubbed document targets.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      activeKey = safeRingKey(next?.spec);
      launchIntensityBoost = undefined;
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
    setOverride(patch) {
      if (stopped || !patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      const cleanPatch = pickOwnPatch(patch);
      plumeConfig = sanitizeRimLaunchPlumesConfig({ ...plumeConfig, ...cleanPatch });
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
        doc?.removeEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
        doc?.removeEventListener?.(RIM_LAUNCH_PLUMES_STATE_EVENT, onPlumesStateEvent);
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
