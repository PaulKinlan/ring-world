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
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function attachRimLaunchPlumes(
  app: App,
  opts: AttachRimLaunchPlumesOptions = {},
): RimLaunchPlumesController {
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
  const sender: RimLaunchPlumesSender | null =
    opts.renderSender ?? (opts.renderPort ? createRimLaunchPlumesSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let plumeConfig: RimLaunchPlumesConfigInput = { enabled: true };
  let launchIntensityBoost: number | undefined;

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
    const effectiveIntensity = plumeConfig.intensity ?? launchIntensityBoost;
    sender.send(activeKey, {
      ...plumeConfig,
      ...(effectiveIntensity !== undefined ? { intensity: effectiveIntensity } : {}),
      reducedMotion,
    });
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ active?: boolean; launchArcProgress?: number }>)?.detail;
    if (!detail || typeof detail !== 'object') return;
    const arc =
      detail.active === true &&
      typeof detail.launchArcProgress === 'number' &&
      Number.isFinite(detail.launchArcProgress)
        ? Math.max(0, Math.min(1, detail.launchArcProgress))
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
    plumeConfig = sanitizeRimLaunchPlumesConfig({ ...plumeConfig, ...detail });
    pushState();
  };

  doc?.addEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
  doc?.addEventListener(RIM_LAUNCH_PLUMES_STATE_EVENT, onPlumesStateEvent);

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    launchIntensityBoost = undefined;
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
    setOverride(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      plumeConfig = sanitizeRimLaunchPlumesConfig({ ...plumeConfig, ...patch });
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
      doc?.removeEventListener(RIM_LAUNCH_PLUMES_STATE_EVENT, onPlumesStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
