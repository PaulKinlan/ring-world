// Main-thread <-> Render-worker MessagePort bridge for `?flags=cloud-glories` (Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CLOUD_GLORIES_PORT_KEY = '__arcwardCloudGloriesPort';
export const MAX_CLOUD_GLORIES_RING_KEY_CHARS = 256;

export interface CloudGloriesConfigInput {
  readonly active: boolean;
  readonly reducedMotion?: boolean;
}

export interface CloudGloriesPortMessage {
  readonly __arcwardCloudGloriesPort: true;
  readonly port: MessagePort;
}

export type CloudGloriesPortPayload =
  | {
      readonly type: 'setCloudGlories';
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

export interface CloudGloriesPassTaker extends RenderPass {
  setActive(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface CloudGloriesSender {
  send(key: RingKey, config: CloudGloriesConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesCloudGlories(pass: RenderPass): pass is CloudGloriesPassTaker {
  const candidate = pass as Partial<CloudGloriesPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'cloud-glories' && typeof candidate.setActive === 'function'
  );
}

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_CLOUD_GLORIES_RING_KEY_CHARS) return null;
  return raw;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return normalizeRingKey(ringKey(spec));
  } catch {
    return null;
  }
}

export function sanitizeCloudGloriesConfig(raw: unknown): CloudGloriesConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: true, reducedMotion: false };
  }
  const activeRaw = own(raw, 'active');
  const reducedMotionRaw = own(raw, 'reducedMotion');
  return {
    active: activeRaw !== false,
    ...(typeof reducedMotionRaw === 'boolean' ? { reducedMotion: reducedMotionRaw } : {}),
  };
}

export function createCloudGloriesSender(port: MessagePort | null | undefined): CloudGloriesSender {
  let closed = false;
  const post = (payload: CloudGloriesPortPayload): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore send errors on closed or torn-down ports.
    }
  };
  return {
    send(key, config) {
      const cleanKey = normalizeRingKey(key);
      if (!cleanKey) return;
      const clean = sanitizeCloudGloriesConfig(config);
      post({
        type: 'setCloudGlories',
        ringKey: cleanKey,
        active: clean.active,
        ...(clean.reducedMotion !== undefined ? { reducedMotion: clean.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      const cleanKey = normalizeRingKey(key);
      post({ type: 'clear', ...(cleanKey ? { ringKey: cleanKey } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

export function isCloudGloriesPortMessage(raw: unknown): raw is CloudGloriesPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const port = own(raw, 'port');
  return (
    own(raw, CLOUD_GLORIES_PORT_KEY) === true &&
    Boolean(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=cloud-glories`,
 * syncing `active`, `reducedMotion`, and `ringKey` state onto `CloudGloriesPass`.
 */
export function attachCloudGloriesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let takers: CloudGloriesPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: CloudGloriesConfigInput = { active: true };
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
        try {
          obs.error(err, { kind: 'render.cloud_glories.set' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msgType = own(raw, 'type');
    if (msgType === 'clear') {
      const rawKey = own(raw, 'ringKey');
      if (rawKey !== undefined) {
        const cleanKey = normalizeRingKey(rawKey);
        if (!cleanKey || (lastRingKey && cleanKey !== lastRingKey)) return;
      }
      lastRingKey = null;
      lastConfig = { active: false };
      pushToPass();
      return;
    }
    if (msgType === 'setReducedMotion') {
      const rm = own(raw, 'reducedMotion');
      if (typeof rm === 'boolean') {
        lastReducedMotion = rm;
        pushToPass();
      }
      return;
    }
    if (msgType !== 'setCloudGlories') return;
    const cleanKey = normalizeRingKey(own(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
    const clean = sanitizeCloudGloriesConfig(raw);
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
      if (isCloudGloriesPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  const baseOnInit = safeBase.onInit;
  const baseOnRing = safeBase.onRing;
  const baseOnPasses = safeBase.onPasses;

  return {
    ...safeBase,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch {
              // Isolate downstream hook errors.
            }
          },
        }
      : {}),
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
      try {
        baseOnRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesCloudGlories) : [];
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      try {
        baseOnPasses?.(passes, spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}

export const attachRenderBridge = attachCloudGloriesRenderBridge;
