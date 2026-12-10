// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-wall-plumes` (Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_WALL_PLUMES_PORT_KEY = '__arcwardRimWallPlumesPort';

export interface RimWallPlumesConfigInput {
  readonly active: boolean;
  readonly reducedMotion?: boolean;
}

export interface RimWallPlumesPortMessage {
  readonly __arcwardRimWallPlumesPort: true;
  readonly port: MessagePort;
}

export type RimWallPlumesPortPayload =
  | {
      readonly type: 'setRimWallPlumes';
      readonly ringKey: RingKey;
      readonly active: boolean;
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

export interface RimWallPlumesPassTaker extends RenderPass {
  setActive(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface RimWallPlumesSender {
  send(key: RingKey, config: RimWallPlumesConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesRimWallPlumes(pass: RenderPass): pass is RimWallPlumesPassTaker {
  const candidate = pass as Partial<RimWallPlumesPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'rim-wall-plumes' && typeof candidate.setActive === 'function'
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

export function sanitizeRimWallPlumesConfig(raw: unknown): RimWallPlumesConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: true, reducedMotion: false };
  }
  const c = raw as Partial<RimWallPlumesConfigInput>;
  return {
    active: c.active !== false,
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
  };
}

export function createRimWallPlumesSender(port: MessagePort): RimWallPlumesSender {
  let closed = false;
  const post = (payload: RimWallPlumesPortPayload): void => {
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
      const clean = sanitizeRimWallPlumesConfig(config);
      post({
        type: 'setRimWallPlumes',
        ringKey: key,
        active: clean.active,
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

function isRimWallPlumesPortMessage(raw: unknown): raw is RimWallPlumesPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<RimWallPlumesPortMessage>;
  return (
    Object.hasOwn(candidate, RIM_WALL_PLUMES_PORT_KEY) &&
    candidate.__arcwardRimWallPlumesPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=rim-wall-plumes`,
 * syncing `active`, `reducedMotion`, and `ringKey` state onto `RimWallPlumesPass`.
 */
export function attachRimWallPlumesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: RimWallPlumesPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: RimWallPlumesConfigInput = { active: true };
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
        taker.setActive(!mismatched && lastConfig.active);
      } catch (err) {
        obs.error(err, { kind: 'render.rim_wall_plumes.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<RimWallPlumesPortPayload> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (raw.type === 'clear') {
      if (typeof raw.ringKey === 'string' && lastRingKey && raw.ringKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { active: false };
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
    if (raw.type !== 'setRimWallPlumes') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    const clean = sanitizeRimWallPlumesConfig(raw);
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
    if (isRimWallPlumesPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesRimWallPlumes) : [];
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

export const attachRenderBridge = attachRimWallPlumesRenderBridge;
