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
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function attachBuildersGate(
  app: App,
  opts: AttachBuildersGateOptions = {},
): BuildersGateController {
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
  const sender: BuildersGateSender | null =
    opts.renderSender ?? (opts.renderPort ? createBuildersGateSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let gateConfig: BuildersGateConfigInput = { enabled: true };
  let spaceChargeBoost: number | undefined;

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
    const effectiveCharge = gateConfig.charge ?? spaceChargeBoost;
    sender.send(activeKey, {
      ...gateConfig,
      ...(effectiveCharge !== undefined ? { charge: effectiveCharge } : {}),
      reducedMotion,
    });
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ active?: boolean; blendAlpha?: number }>)?.detail;
    if (!detail || typeof detail !== 'object') return;
    const blend =
      detail.active === true &&
      typeof detail.blendAlpha === 'number' &&
      Number.isFinite(detail.blendAlpha)
        ? Math.max(0, Math.min(1, detail.blendAlpha))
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
    gateConfig = sanitizeBuildersGateConfig({ ...gateConfig, ...detail });
    pushState();
  };

  doc?.addEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
  doc?.addEventListener(BUILDERS_GATE_STATE_EVENT, onGateStateEvent);

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    spaceChargeBoost = undefined;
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
    setGateState(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      gateConfig = sanitizeBuildersGateConfig({ ...gateConfig, ...patch });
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
      doc?.removeEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
      doc?.removeEventListener(BUILDERS_GATE_STATE_EVENT, onGateStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
