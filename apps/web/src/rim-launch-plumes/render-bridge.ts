// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-launch-plumes` (Refs #1394, Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks, RimLaunchOverride } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_LAUNCH_PLUMES_PORT_KEY = '__arcwardRimLaunchPlumesPort';

export interface RimLaunchPlumesConfigInput {
  readonly enabled: boolean;
  readonly intensity?: number;
  readonly corridorAzimuthRad?: number;
  readonly reducedMotion?: boolean;
}

export interface RimLaunchPlumesPortMessage {
  readonly __arcwardRimLaunchPlumesPort: true;
  readonly port: MessagePort;
}

export type RimLaunchPlumesPortPayload =
  | {
      readonly type: 'setRimLaunchPlumes';
      readonly ringKey: RingKey;
      readonly enabled: boolean;
      readonly intensity?: number;
      readonly corridorAzimuthRad?: number;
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

export interface RimLaunchPlumesPassTaker extends RenderPass {
  setOverride(override: RimLaunchOverride | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface RimLaunchPlumesSender {
  send(key: RingKey, config: RimLaunchPlumesConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesRimLaunchPlumes(pass: RenderPass): pass is RimLaunchPlumesPassTaker {
  const candidate = pass as Partial<RimLaunchPlumesPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'rim-launch-plumes' &&
    typeof candidate.setOverride === 'function'
  );
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function clampUnit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function sanitizeFiniteAngle(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

export function sanitizeRimLaunchPlumesConfig(raw: unknown): RimLaunchPlumesConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true, reducedMotion: false };
  }
  const c = raw as Partial<RimLaunchPlumesConfigInput>;
  const intensity = clampUnit(c.intensity);
  const corridorAzimuthRad = sanitizeFiniteAngle(c.corridorAzimuthRad);
  return {
    enabled: c.enabled !== false,
    ...(intensity !== undefined ? { intensity } : {}),
    ...(corridorAzimuthRad !== undefined ? { corridorAzimuthRad } : {}),
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
  };
}

export function createRimLaunchPlumesSender(port: MessagePort): RimLaunchPlumesSender {
  let closed = false;
  const post = (payload: RimLaunchPlumesPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore send errors on closed or torn-down ports.
    }
  };
  return {
    send(key, config) {
      if (typeof key !== 'string' || key.length === 0) return;
      const clean = sanitizeRimLaunchPlumesConfig(config);
      post({
        type: 'setRimLaunchPlumes',
        ringKey: key,
        enabled: clean.enabled,
        ...(clean.intensity !== undefined ? { intensity: clean.intensity } : {}),
        ...(clean.corridorAzimuthRad !== undefined
          ? { corridorAzimuthRad: clean.corridorAzimuthRad }
          : {}),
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
        port.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

function isRimLaunchPlumesPortMessage(raw: unknown): raw is RimLaunchPlumesPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<RimLaunchPlumesPortMessage>;
  return (
    Object.hasOwn(candidate, RIM_LAUNCH_PLUMES_PORT_KEY) &&
    candidate.__arcwardRimLaunchPlumesPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=rim-launch-plumes`,
 * syncing `enabled`, `intensity`, `corridorAzimuthRad`, `reducedMotion`, and `ringKey` state
 * onto `RimLaunchPlumesPass`.
 */
export function attachRimLaunchPlumesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: RimLaunchPlumesPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: RimLaunchPlumesConfigInput = { enabled: true };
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
        const nextOverride: RimLaunchOverride = {
          enabled,
          ...(lastConfig.intensity !== undefined ? { intensity: lastConfig.intensity } : {}),
          ...(lastConfig.corridorAzimuthRad !== undefined
            ? { corridorAzimuthRad: lastConfig.corridorAzimuthRad }
            : {}),
          reducedMotion: lastReducedMotion,
        };
        taker.setOverride(nextOverride);
      } catch (err) {
        obs.error(err, { kind: 'render.rim_launch_plumes.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<RimLaunchPlumesPortPayload> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (raw.type === 'clear') {
      if (typeof raw.ringKey === 'string' && lastRingKey && raw.ringKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { enabled: false };
      pushToPass();
      return;
    }
    if (raw.type === 'setReducedMotion') {
      if (typeof raw.reducedMotion === 'boolean') {
        lastReducedMotion = raw.reducedMotion;
        pushToPass();
      }
      return;
    }
    if (raw.type !== 'setRimLaunchPlumes') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    const clean = sanitizeRimLaunchPlumesConfig(raw);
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (isRimLaunchPlumesPortMessage(ev?.data)) {
      bindPort(ev.data.port);
    }
  });

  const baseOnInit = baseHooks.onInit;
  const baseOnRing = baseHooks.onRing;
  const baseOnPasses = baseHooks.onPasses;

  return {
    ...baseHooks,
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
      takers = Array.isArray(passes) ? passes.filter(takesRimLaunchPlumes) : [];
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

export const attachRenderBridge = attachRimLaunchPlumesRenderBridge;
