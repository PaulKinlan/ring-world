// Main-thread <-> Render-worker MessagePort bridge for `?flags=subsun-glitter` (M3).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SUBSUN_GLITTER_PORT_KEY = '__arcwardSubsunGlitterPort';

export interface SubsunGlitterConfigInput {
  readonly active: boolean;
  readonly reducedMotion?: boolean;
}

export interface SubsunGlitterPortMessage {
  readonly __arcwardSubsunGlitterPort: true;
  readonly port: MessagePort;
}

export type SubsunGlitterPortPayload =
  | {
      readonly type: 'setSubsunGlitter';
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

export interface SubsunGlitterPassTaker extends RenderPass {
  setActive(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface SubsunGlitterSender {
  send(key: RingKey, config: SubsunGlitterConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesSubsunGlitter(pass: RenderPass): pass is SubsunGlitterPassTaker {
  const candidate = pass as Partial<SubsunGlitterPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'subsun-glitter' && typeof candidate.setActive === 'function'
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

export function sanitizeSubsunGlitterConfig(raw: unknown): SubsunGlitterConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: true, reducedMotion: false };
  }
  const c = raw as Partial<SubsunGlitterConfigInput>;
  return {
    active: c.active !== false,
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
  };
}

export function createSubsunGlitterSender(port: MessagePort): SubsunGlitterSender {
  let closed = false;
  const post = (payload: SubsunGlitterPortPayload): void => {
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
      const clean = sanitizeSubsunGlitterConfig(config);
      post({
        type: 'setSubsunGlitter',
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

function isSubsunGlitterPortMessage(raw: unknown): raw is SubsunGlitterPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<SubsunGlitterPortMessage>;
  return (
    Object.hasOwn(candidate, SUBSUN_GLITTER_PORT_KEY) &&
    candidate.__arcwardSubsunGlitterPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=subsun-glitter`,
 * syncing `active`, `reducedMotion`, and `ringKey` state onto `SubsunGlitterPass`.
 */
export function attachSubsunGlitterRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: SubsunGlitterPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: SubsunGlitterConfigInput = { active: true };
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
        obs.error(err, { kind: 'render.subsun_glitter.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<SubsunGlitterPortPayload> | null | undefined;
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
    if (raw.type !== 'setSubsunGlitter') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    const clean = sanitizeSubsunGlitterConfig(raw);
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
    if (isSubsunGlitterPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesSubsunGlitter) : [];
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

export const attachRenderBridge = attachSubsunGlitterRenderBridge;
