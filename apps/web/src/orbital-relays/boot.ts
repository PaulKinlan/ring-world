// Lazy-loaded main-thread controller for `?flags=orbital-relays` (Refs #1394, Refs #2219).
// Syncs active ring key, `prefers-reduced-motion: reduce`, and optional M6 system-space
// orbital transitions into `OrbitalRelaysPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createOrbitalRelaysSender,
  type OrbitalRelaysConfigInput,
  type OrbitalRelaysSender,
  sanitizeOrbitalRelaysConfig,
} from './render-bridge.ts';

export const ORBITAL_RELAYS_STATE_EVENT = 'arcward:orbital-relays-state';
const SYSTEM_SPACE_RENDER_EVENT_NAME = 'arcward:system-space-render';

export interface OrbitalRelaysController {
  refreshNow(): void;
  setRelaysState(patch: Partial<OrbitalRelaysConfigInput>): void;
  stop(): void;
}

export interface AttachOrbitalRelaysOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: OrbitalRelaysSender | null;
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

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

export function attachOrbitalRelays(
  app: App,
  opts: AttachOrbitalRelaysOptions = {},
): OrbitalRelaysController {
  const safeOpts: AttachOrbitalRelaysOptions =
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
  const sender: OrbitalRelaysSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createOrbitalRelaysSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let relaysConfig: OrbitalRelaysConfigInput = { enabled: true };
  let spaceIntensityBoost: number | undefined;

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate sender failures.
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
    const effectiveIntensity = relaysConfig.intensity ?? spaceIntensityBoost;
    try {
      sender.send(activeKey, {
        ...relaysConfig,
        ...(effectiveIntensity !== undefined ? { intensity: effectiveIntensity } : {}),
        reducedMotion,
      });
    } catch {
      // Isolate sender failures.
    }
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ active?: boolean; blendAlpha?: number }>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const rec = detail as Record<string, unknown>;
    const active = ownProp<unknown>(rec, 'active');
    const blendAlpha = ownProp<unknown>(rec, 'blendAlpha');
    const blend =
      active === true && typeof blendAlpha === 'number' && Number.isFinite(blendAlpha)
        ? Math.max(0, Math.min(1, blendAlpha))
        : 0;
    const nextBoost = blend > 0.01 ? 0.68 + 0.32 * blend : undefined;
    if (nextBoost !== spaceIntensityBoost) {
      spaceIntensityBoost = nextBoost;
      pushState();
    }
  };

  const onRelaysStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<OrbitalRelaysConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const rec = detail as Record<string, unknown>;
    const cleanPatch = sanitizeOrbitalRelaysConfig(rec);
    relaysConfig = {
      ...relaysConfig,
      ...(Object.hasOwn(rec, 'enabled') ? { enabled: cleanPatch.enabled } : {}),
      ...(cleanPatch.intensity !== undefined ? { intensity: cleanPatch.intensity } : {}),
      ...(cleanPatch.laneAzimuthRad !== undefined
        ? { laneAzimuthRad: cleanPatch.laneAzimuthRad }
        : {}),
      ...(cleanPatch.timeS !== undefined ? { timeS: cleanPatch.timeS } : {}),
    };
    if (typeof cleanPatch.reducedMotion === 'boolean') {
      reducedMotion = cleanPatch.reducedMotion;
    }
    pushState();
  };

  try {
    doc?.addEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender, { passive: true });
    doc?.addEventListener(ORBITAL_RELAYS_STATE_EVENT, onRelaysStateEvent, { passive: true });
  } catch {
    // Isolate non-standard document mocks.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped || !next) return;
      activeKey = safeRingKey(next.spec);
      spaceIntensityBoost = undefined;
      pushState();
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app.spec) return;
        activeKey = safeRingKey(app.spec);
        pushState();
      })
      .catch(() => {
        // Isolate startup rejection.
      });
  }

  pushState();

  return {
    refreshNow: pushState,
    setRelaysState(patch) {
      if (stopped || !patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      const rec = patch as Record<string, unknown>;
      const cleanPatch = sanitizeOrbitalRelaysConfig(rec);
      relaysConfig = {
        ...relaysConfig,
        ...(Object.hasOwn(rec, 'enabled') ? { enabled: cleanPatch.enabled } : {}),
        ...(cleanPatch.intensity !== undefined ? { intensity: cleanPatch.intensity } : {}),
        ...(cleanPatch.laneAzimuthRad !== undefined
          ? { laneAzimuthRad: cleanPatch.laneAzimuthRad }
          : {}),
        ...(cleanPatch.timeS !== undefined ? { timeS: cleanPatch.timeS } : {}),
      };
      if (typeof cleanPatch.reducedMotion === 'boolean') {
        reducedMotion = cleanPatch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const cleanup of [
        () => unsubRing?.(),
        () => mql?.removeEventListener?.('change', onMqlChange),
        () => doc?.removeEventListener(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender),
        () => doc?.removeEventListener(ORBITAL_RELAYS_STATE_EVENT, onRelaysStateEvent),
        () => sender?.clear(activeKey || undefined),
        () => sender?.close(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubRing = undefined;
    },
  };
}
