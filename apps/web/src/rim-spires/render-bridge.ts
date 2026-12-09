// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-spires` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_SPIRES_PORT_KEY = '__arcwardRimSpiresPort';

export interface RimSpiresConfigInput {
  readonly enabled: boolean;
  readonly reducedMotion?: boolean;
}

export interface RimSpiresPortMessage {
  readonly __arcwardRimSpiresPort: true;
  readonly port: MessagePort;
}

export type RimSpiresPortPayload =
  | {
      readonly type: 'setRimSpires';
      readonly ringKey: RingKey;
      readonly enabled: boolean;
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

export interface RimSpiresPassTaker extends RenderPass {
  setEnabled(enabled: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface RimSpiresSender {
  send(key: RingKey, config: RimSpiresConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesRimSpires(pass: RenderPass): pass is RimSpiresPassTaker {
  const candidate = pass as Partial<RimSpiresPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'rim-spires' && typeof candidate.setEnabled === 'function'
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

export function sanitizeRimSpiresConfig(raw: unknown): RimSpiresConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true, reducedMotion: false };
  }
  const c = raw as Partial<RimSpiresConfigInput>;
  return {
    enabled: c.enabled !== false,
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
  };
}

export function createRimSpiresSender(port: MessagePort): RimSpiresSender {
  let closed = false;
  const post = (payload: RimSpiresPortPayload): void => {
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
      const clean = sanitizeRimSpiresConfig(config);
      post({
        type: 'setRimSpires',
        ringKey: key,
        enabled: clean.enabled,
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

function isRimSpiresPortMessage(raw: unknown): raw is RimSpiresPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<RimSpiresPortMessage>;
  return (
    Object.hasOwn(candidate, RIM_SPIRES_PORT_KEY) &&
    candidate.__arcwardRimSpiresPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=rim-spires`,
 * syncing `enabled`, `reducedMotion`, and `ringKey` state onto `RimSpiresPass`.
 */
export function attachRimSpiresRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: RimSpiresPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastEnabled = true;
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        if (lastRingKey !== null && activeRingKey !== null && lastRingKey !== activeRingKey) {
          taker.setEnabled(false);
        } else {
          taker.setEnabled(lastEnabled);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.rim_spires.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<RimSpiresPortPayload> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (raw.type === 'clear') {
      if (typeof raw.ringKey === 'string' && lastRingKey && raw.ringKey !== lastRingKey) return;
      lastRingKey = null;
      lastEnabled = false;
      pushToPass();
      return;
    }
    if (raw.type === 'setReducedMotion') {
      if (typeof raw.reducedMotion === 'boolean') {
        lastReducedMotion = raw.reducedMotion;
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(lastReducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }
    if (raw.type !== 'setRimSpires') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    lastEnabled = raw.enabled !== false;
    if (typeof raw.reducedMotion === 'boolean') {
      lastReducedMotion = raw.reducedMotion;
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
    if (isRimSpiresPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesRimSpires) : [];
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

export const attachRenderBridge = attachRimSpiresRenderBridge;
