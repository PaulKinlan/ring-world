// Main-thread <-> Render-worker MessagePort bridge for `?flags=orbital-relays` (Refs #1394, Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { OrbitalRelaysOverride, RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const ORBITAL_RELAYS_PORT_KEY = '__arcwardOrbitalRelaysPort';
export const MAX_ORBITAL_RELAYS_RING_KEY_CHARS = 256;

export interface OrbitalRelaysConfigInput {
  readonly enabled: boolean;
  readonly intensity?: number;
  readonly laneAzimuthRad?: number;
  readonly timeS?: number;
  readonly reducedMotion?: boolean;
}

export interface OrbitalRelaysPortMessage {
  readonly __arcwardOrbitalRelaysPort: true;
  readonly port: MessagePort;
}

export type OrbitalRelaysPortPayload =
  | {
      readonly type: 'setOrbitalRelays';
      readonly ringKey: RingKey;
      readonly enabled: boolean;
      readonly intensity?: number;
      readonly laneAzimuthRad?: number;
      readonly timeS?: number;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface OrbitalRelaysPassTaker extends RenderPass {
  setOverride(override: OrbitalRelaysOverride | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface OrbitalRelaysSender {
  send(key: RingKey, config: OrbitalRelaysConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesOrbitalRelays(pass: RenderPass): pass is OrbitalRelaysPassTaker {
  const candidate = pass as Partial<OrbitalRelaysPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'orbital-relays' &&
    typeof candidate.setOverride === 'function'
  );
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

function clampUnit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value === 0 ? 0 : value;
}

export function sanitizeOrbitalRelaysConfig(raw: unknown): OrbitalRelaysConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true, reducedMotion: false };
  }
  const rec = raw as Record<string, unknown>;
  const intensity = clampUnit(ownProp<unknown>(rec, 'intensity'));
  const laneAzimuthRad = finiteNumber(ownProp<unknown>(rec, 'laneAzimuthRad'));
  const timeS = finiteNumber(ownProp<unknown>(rec, 'timeS'));
  const rawEnabled = ownProp<unknown>(rec, 'enabled');
  const rawReducedMotion = ownProp<unknown>(rec, 'reducedMotion');
  return {
    enabled: rawEnabled !== false,
    ...(intensity !== undefined ? { intensity } : {}),
    ...(laneAzimuthRad !== undefined ? { laneAzimuthRad } : {}),
    ...(timeS !== undefined ? { timeS } : {}),
    ...(typeof rawReducedMotion === 'boolean' ? { reducedMotion: rawReducedMotion } : {}),
  };
}

export function createOrbitalRelaysSender(
  port: MessagePort | null | undefined,
): OrbitalRelaysSender {
  let closed = false;
  const post = (payload: OrbitalRelaysPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, config) {
      if (
        typeof key !== 'string' ||
        key.length === 0 ||
        key.length > MAX_ORBITAL_RELAYS_RING_KEY_CHARS
      ) {
        return;
      }
      const clean = sanitizeOrbitalRelaysConfig(config);
      post({
        type: 'setOrbitalRelays',
        ringKey: key,
        enabled: clean.enabled,
        ...(clean.intensity !== undefined ? { intensity: clean.intensity } : {}),
        ...(clean.laneAzimuthRad !== undefined ? { laneAzimuthRad: clean.laneAzimuthRad } : {}),
        ...(clean.timeS !== undefined ? { timeS: clean.timeS } : {}),
        ...(clean.reducedMotion !== undefined ? { reducedMotion: clean.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

export function isOrbitalRelaysPortMessage(raw: unknown): raw is OrbitalRelaysPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, ORBITAL_RELAYS_PORT_KEY) &&
    rec[ORBITAL_RELAYS_PORT_KEY] === true &&
    Boolean(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=orbital-relays`,
 * syncing `enabled`, `intensity`, `laneAzimuthRad`, `timeS`, `reducedMotion`, and `ringKey`
 * state onto `OrbitalRelaysPass`.
 */
export function attachOrbitalRelaysRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: OrbitalRelaysPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: OrbitalRelaysConfigInput = { enabled: true };
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        const mismatched =
          lastRingKey !== null && activeRingKey !== null && lastRingKey !== activeRingKey;
        const enabled = !mismatched && lastConfig.enabled;
        const nextOverride: OrbitalRelaysOverride = {
          enabled,
          ...(lastConfig.intensity !== undefined ? { intensity: lastConfig.intensity } : {}),
          ...(lastConfig.laneAzimuthRad !== undefined
            ? { laneAzimuthRad: lastConfig.laneAzimuthRad }
            : {}),
          ...(lastConfig.timeS !== undefined ? { timeS: lastConfig.timeS } : {}),
          reducedMotion: lastReducedMotion,
        };
        taker.setOverride(nextOverride);
      } catch (err) {
        obs.error(err, { kind: 'render.orbital_relays.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    const msgType = ownProp<unknown>(rec, 'type');
    if (msgType === 'clear') {
      const targetKey = ownProp<unknown>(rec, 'ringKey');
      if (targetKey !== undefined && typeof targetKey !== 'string') return;
      if (typeof targetKey === 'string' && lastRingKey && targetKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { enabled: false };
      pushToPass();
      return;
    }
    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        lastReducedMotion = nextRm;
        pushToPass();
      }
      return;
    }
    if (msgType !== 'setOrbitalRelays') return;
    const nextKey = ownProp<unknown>(rec, 'ringKey');
    if (
      typeof nextKey !== 'string' ||
      nextKey.length === 0 ||
      nextKey.length > MAX_ORBITAL_RELAYS_RING_KEY_CHARS
    ) {
      return;
    }
    if (activeRingKey !== null && nextKey !== activeRingKey) return;
    lastRingKey = nextKey;
    const clean = sanitizeOrbitalRelaysConfig(rec);
    lastConfig = clean;
    if (typeof clean.reducedMotion === 'boolean') {
      lastReducedMotion = clean.reducedMotion;
    }
    pushToPass();
  };

  const bindPort = (port: MessagePort): void => {
    if (attachedPort === port) return;
    if (attachedPort) {
      try {
        attachedPort.removeEventListener('message', onPortMessage);
        attachedPort.close?.();
      } catch {
        // Ignore teardown errors.
      }
    }
    attachedPort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isOrbitalRelaysPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Isolate non-standard worker scopes.
  }

  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  const baseOnInit = typeof safeHooks.onInit === 'function' ? safeHooks.onInit : undefined;
  const baseOnRing = typeof safeHooks.onRing === 'function' ? safeHooks.onRing : undefined;
  const baseOnPasses = typeof safeHooks.onPasses === 'function' ? safeHooks.onPasses : undefined;

  return {
    ...safeHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesOrbitalRelays) : [];
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      baseOnPasses?.(passes, spec);
    },
  };
}

export const attachRenderBridge = attachOrbitalRelaysRenderBridge;
