// Lazy-loaded main-thread controller for `?flags=builders-gate` (Refs #1394, Refs #2219).
// Syncs active ring key, `prefers-reduced-motion: reduce`, and optional M6 system-space
// orbital transitions into `BuildersGatePass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  type BuildersGateConfigInput,
  type BuildersGateSender,
  createBuildersGateSender,
  sanitizeBuildersGateConfig,
} from './render-bridge.ts';

export const BUILDERS_GATE_STATE_EVENT = 'arcward:builders-gate-state';
const SYSTEM_SPACE_RENDER_EVENT_NAME = 'arcward:system-space-render';

export interface BuildersGateController {
  refreshNow(): void;
  setGateState(patch: Partial<BuildersGateConfigInput>): void;
  stop(): void;
}

export interface AttachBuildersGateOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: BuildersGateSender | null;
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

function pickOwnPatch(raw: object): Partial<BuildersGateConfigInput> {
  const next: Record<string, unknown> = {};
  if (Object.hasOwn(raw, 'enabled')) next.enabled = own(raw, 'enabled');
  if (Object.hasOwn(raw, 'charge')) next.charge = own(raw, 'charge');
  if (Object.hasOwn(raw, 'jumpProgress')) next.jumpProgress = own(raw, 'jumpProgress');
  if (Object.hasOwn(raw, 'targetStarRgb')) next.targetStarRgb = own(raw, 'targetStarRgb');
  if (Object.hasOwn(raw, 'angularRadiusRad')) next.angularRadiusRad = own(raw, 'angularRadiusRad');
  if (Object.hasOwn(raw, 'reducedMotion')) next.reducedMotion = own(raw, 'reducedMotion');
  return next as Partial<BuildersGateConfigInput>;
}

export function attachBuildersGate(
  app: App,
  opts: AttachBuildersGateOptions | null | undefined = {},
): BuildersGateController {
  const safeOpts: AttachBuildersGateOptions =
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
  const sender: BuildersGateSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createBuildersGateSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let gateConfig: BuildersGateConfigInput = { enabled: true };
  let spaceChargeBoost: number | undefined;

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
    const effectiveCharge = gateConfig.charge ?? spaceChargeBoost;
    try {
      sender.send(activeKey, {
        ...gateConfig,
        ...(effectiveCharge !== undefined ? { charge: effectiveCharge } : {}),
        reducedMotion,
      });
    } catch {
      // Isolate render-sender failures.
    }
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ active?: boolean; blendAlpha?: number }>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const active = own(detail, 'active');
    const blendAlpha = own(detail, 'blendAlpha');
    const blend =
      active === true && typeof blendAlpha === 'number' && Number.isFinite(blendAlpha)
        ? Math.max(0, Math.min(1, blendAlpha))
        : 0;
    const nextBoost = blend > 0.01 ? 0.48 + 0.42 * blend : undefined;
    if (nextBoost !== spaceChargeBoost) {
      spaceChargeBoost = nextBoost;
      pushState();
    }
  };

  const onGateStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<BuildersGateConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const cleanPatch = pickOwnPatch(detail);
    gateConfig = sanitizeBuildersGateConfig({ ...gateConfig, ...cleanPatch });
    if (typeof cleanPatch.reducedMotion === 'boolean') {
      reducedMotion = cleanPatch.reducedMotion;
    }
    pushState();
  };

  try {
    doc?.addEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
    doc?.addEventListener?.(BUILDERS_GATE_STATE_EVENT, onGateStateEvent);
  } catch {
    // Ignore detached or stubbed document targets.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      activeKey = safeRingKey(next?.spec);
      spaceChargeBoost = undefined;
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
    setGateState(patch) {
      if (stopped || !patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      const cleanPatch = pickOwnPatch(patch);
      gateConfig = sanitizeBuildersGateConfig({ ...gateConfig, ...cleanPatch });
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
        doc?.removeEventListener?.(BUILDERS_GATE_STATE_EVENT, onGateStateEvent);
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
