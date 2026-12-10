// Main-thread <-> Render-worker MessagePort bridge for `?flags=builders-gate` (Refs #1394, Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { BuildersGateState, RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const BUILDERS_GATE_PORT_KEY = '__arcwardBuildersGatePort';

export interface BuildersGateConfigInput {
  readonly enabled: boolean;
  readonly charge?: number;
  readonly jumpProgress?: number;
  readonly targetStarRgb?: readonly [number, number, number];
  readonly angularRadiusRad?: number;
  readonly reducedMotion?: boolean;
}

export interface BuildersGatePortMessage {
  readonly __arcwardBuildersGatePort: true;
  readonly port: MessagePort;
}

export type BuildersGatePortPayload =
  | {
      readonly type: 'setBuildersGate';
      readonly ringKey: RingKey;
      readonly enabled: boolean;
      readonly charge?: number;
      readonly jumpProgress?: number;
      readonly targetStarRgb?: readonly [number, number, number];
      readonly angularRadiusRad?: number;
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

export interface BuildersGatePassTaker extends RenderPass {
  setGateState(state: BuildersGateState | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface BuildersGateSender {
  send(key: RingKey, config: BuildersGateConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesBuildersGate(pass: RenderPass): pass is BuildersGatePassTaker {
  const candidate = pass as Partial<BuildersGatePassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'builders-gate' &&
    typeof candidate.setGateState === 'function'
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

function clampRadiusRad(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value <= 0.02) return 0.02;
  if (value >= 0.35) return 0.35;
  return value;
}

function sanitizeRgb(value: unknown): readonly [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const r = clampUnit(value[0]);
  const g = clampUnit(value[1]);
  const b = clampUnit(value[2]);
  if (r === undefined || g === undefined || b === undefined) return undefined;
  return [r, g, b];
}

export function sanitizeBuildersGateConfig(raw: unknown): BuildersGateConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true, reducedMotion: false };
  }
  const c = raw as Partial<BuildersGateConfigInput>;
  const charge = clampUnit(c.charge);
  const jumpProgress = clampUnit(c.jumpProgress);
  const targetStarRgb = sanitizeRgb(c.targetStarRgb);
  const angularRadiusRad = clampRadiusRad(c.angularRadiusRad);
  return {
    enabled: c.enabled !== false,
    ...(charge !== undefined ? { charge } : {}),
    ...(jumpProgress !== undefined ? { jumpProgress } : {}),
    ...(targetStarRgb !== undefined ? { targetStarRgb } : {}),
    ...(angularRadiusRad !== undefined ? { angularRadiusRad } : {}),
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
  };
}

export function createBuildersGateSender(port: MessagePort): BuildersGateSender {
  let closed = false;
  const post = (payload: BuildersGatePortPayload): void => {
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
      const clean = sanitizeBuildersGateConfig(config);
      post({
        type: 'setBuildersGate',
        ringKey: key,
        enabled: clean.enabled,
        ...(clean.charge !== undefined ? { charge: clean.charge } : {}),
        ...(clean.jumpProgress !== undefined ? { jumpProgress: clean.jumpProgress } : {}),
        ...(clean.targetStarRgb !== undefined ? { targetStarRgb: clean.targetStarRgb } : {}),
        ...(clean.angularRadiusRad !== undefined
          ? { angularRadiusRad: clean.angularRadiusRad }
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

function isBuildersGatePortMessage(raw: unknown): raw is BuildersGatePortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<BuildersGatePortMessage>;
  return (
    Object.hasOwn(candidate, BUILDERS_GATE_PORT_KEY) &&
    candidate.__arcwardBuildersGatePort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=builders-gate`,
 * syncing `enabled`, `charge`, `jumpProgress`, `targetStarRgb`, `angularRadiusRad`,
 * `reducedMotion`, and `ringKey` state onto `BuildersGatePass`.
 */
export function attachBuildersGateRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: BuildersGatePassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: BuildersGateConfigInput = { enabled: true };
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
        const nextState: BuildersGateState = {
          enabled,
          ...(lastConfig.charge !== undefined ? { charge: lastConfig.charge } : {}),
          ...(lastConfig.jumpProgress !== undefined
            ? { jumpProgress: lastConfig.jumpProgress }
            : {}),
          ...(lastConfig.targetStarRgb !== undefined
            ? { targetStarRgb: lastConfig.targetStarRgb }
            : {}),
          ...(lastConfig.angularRadiusRad !== undefined
            ? { angularRadiusRad: lastConfig.angularRadiusRad }
            : {}),
          reducedMotion: lastReducedMotion,
        };
        taker.setGateState(nextState);
      } catch (err) {
        obs.error(err, { kind: 'render.builders_gate.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<BuildersGatePortPayload> | null | undefined;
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
    if (raw.type !== 'setBuildersGate') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    const clean = sanitizeBuildersGateConfig(raw);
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
    if (isBuildersGatePortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesBuildersGate) : [];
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

export const attachRenderBridge = attachBuildersGateRenderBridge;
