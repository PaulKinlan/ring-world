// Main-thread <-> Render-worker MessagePort bridge for `?flags=subsun-glitter` (M3).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SUBSUN_GLITTER_PORT_KEY = '__arcwardSubsunGlitterPort';
export const MAX_SUBSUN_GLITTER_RING_KEY_CHARS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_SUBSUN_GLITTER_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry failures disrupt worker hooks.
  }
}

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
  if (!isPlainRecord(raw)) {
    return { active: true, reducedMotion: false };
  }
  const rawActive = ownProp(raw, 'active');
  const rawReduced = ownProp(raw, 'reducedMotion');
  return {
    active: rawActive !== false,
    ...(typeof rawReduced === 'boolean' ? { reducedMotion: rawReduced } : {}),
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
      const cleanKey = sanitizeRingKey(key);
      if (!cleanKey) return;
      const clean = sanitizeSubsunGlitterConfig(config);
      post({
        type: 'setSubsunGlitter',
        ringKey: cleanKey,
        active: clean.active,
        ...(clean.reducedMotion !== undefined ? { reducedMotion: clean.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      const cleanKey = sanitizeRingKey(key);
      post({ type: 'clear', ...(cleanKey ? { ringKey: cleanKey } : {}) });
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

export function isSubsunGlitterPortMessage(raw: unknown): raw is SubsunGlitterPortMessage {
  if (!isPlainRecord(raw)) return false;
  if (ownProp(raw, SUBSUN_GLITTER_PORT_KEY) !== true) return false;
  const port = ownProp(raw, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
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
  const safeBaseHooks: RenderWorkerHooks = isPlainRecord(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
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
        safeObsError(err, { kind: 'render.subsun_glitter.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!isPlainRecord(raw)) return;
    const type = ownProp(raw, 'type');
    if (type === 'clear') {
      const rawKey = ownProp(raw, 'ringKey');
      if (rawKey !== undefined && typeof rawKey !== 'string') return;
      if (typeof rawKey === 'string' && lastRingKey && rawKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { active: false };
      pushToPass();
      return;
    }
    if (type === 'setReducedMotion') {
      const rawReduced = ownProp(raw, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        lastReducedMotion = rawReduced;
        pushToPass();
      }
      return;
    }
    if (type !== 'setSubsunGlitter') return;
    const cleanKey = sanitizeRingKey(ownProp(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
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

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      if (isSubsunGlitterPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  }

  const baseOnInit = safeBaseHooks.onInit;
  const baseOnRing = safeBaseHooks.onRing;
  const baseOnPasses = safeBaseHooks.onPasses;

  return {
    ...safeBaseHooks,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch (err) {
              safeObsError(err, { kind: 'render.subsun_glitter.base_init' });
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
      } catch (err) {
        safeObsError(err, { kind: 'render.subsun_glitter.base_ring' });
      }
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
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.subsun_glitter.base_passes' });
      }
    },
  };
}

export const attachRenderBridge = attachSubsunGlitterRenderBridge;
