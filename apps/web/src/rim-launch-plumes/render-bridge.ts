// Main-thread <-> Render-worker MessagePort bridge for `?flags=rim-launch-plumes` (Refs #1394, Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks, RimLaunchOverride } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const RIM_LAUNCH_PLUMES_PORT_KEY = '__arcwardRimLaunchPlumesPort';
export const MAX_RIM_LAUNCH_PLUMES_RING_KEY_CHARS = 256;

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

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_RIM_LAUNCH_PLUMES_RING_KEY_CHARS) return null;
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

function clampUnit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function sanitizeFiniteAngle(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value === 0 ? 0 : value;
}

export function sanitizeRimLaunchPlumesConfig(raw: unknown): RimLaunchPlumesConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true, reducedMotion: false };
  }
  const enabledRaw = own(raw, 'enabled');
  const intensity = clampUnit(own(raw, 'intensity'));
  const corridorAzimuthRad = sanitizeFiniteAngle(own(raw, 'corridorAzimuthRad'));
  const reducedMotionRaw = own(raw, 'reducedMotion');
  return {
    enabled: enabledRaw !== false,
    ...(intensity !== undefined ? { intensity } : {}),
    ...(corridorAzimuthRad !== undefined ? { corridorAzimuthRad } : {}),
    ...(typeof reducedMotionRaw === 'boolean' ? { reducedMotion: reducedMotionRaw } : {}),
  };
}

export function createRimLaunchPlumesSender(
  port: MessagePort | null | undefined,
): RimLaunchPlumesSender {
  let closed = false;
  const post = (payload: RimLaunchPlumesPortPayload): void => {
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
      const clean = sanitizeRimLaunchPlumesConfig(config);
      post({
        type: 'setRimLaunchPlumes',
        ringKey: cleanKey,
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

export function isRimLaunchPlumesPortMessage(raw: unknown): raw is RimLaunchPlumesPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const port = own(raw, 'port');
  return (
    own(raw, RIM_LAUNCH_PLUMES_PORT_KEY) === true &&
    Boolean(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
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
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
        try {
          obs.error(err, { kind: 'render.rim_launch_plumes.set' });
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
      lastConfig = { enabled: false };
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
    if (msgType !== 'setRimLaunchPlumes') return;
    const cleanKey = normalizeRingKey(own(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isRimLaunchPlumesPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesRimLaunchPlumes) : [];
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

export const attachRenderBridge = attachRimLaunchPlumesRenderBridge;
