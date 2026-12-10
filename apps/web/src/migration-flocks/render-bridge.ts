// Main-thread <-> Render-worker MessagePort bridge for `?flags=migration-flocks` (Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { MigrationFlocksState, RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const MIGRATION_FLOCKS_PORT_KEY = '__arcwardMigrationFlocksPort';

export interface MigrationFlocksConfigInput {
  readonly active: boolean;
  readonly headingRad?: number;
  readonly intensity?: number;
  readonly seasonQuarter?: number;
  readonly reducedMotion?: boolean;
}

export interface MigrationFlocksPortMessage {
  readonly __arcwardMigrationFlocksPort: true;
  readonly port: MessagePort;
}

export type MigrationFlocksPortPayload =
  | {
      readonly type: 'setMigrationFlocks';
      readonly ringKey: RingKey;
      readonly active: boolean;
      readonly headingRad?: number;
      readonly intensity?: number;
      readonly seasonQuarter?: number;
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

export interface MigrationFlocksPassTaker extends RenderPass {
  setActive(active: boolean): void;
  setMigrationState(state: MigrationFlocksState | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface MigrationFlocksSender {
  send(key: RingKey, config: MigrationFlocksConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesMigrationFlocks(pass: RenderPass): pass is MigrationFlocksPassTaker {
  const candidate = pass as Partial<MigrationFlocksPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'migration-flocks' &&
    typeof candidate.setActive === 'function' &&
    typeof candidate.setMigrationState === 'function'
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

function clampQuarter(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const q = Math.floor(value) % 4;
  return q < 0 ? q + 4 : q;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

export function sanitizeMigrationFlocksConfig(raw: unknown): MigrationFlocksConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: true, reducedMotion: false };
  }
  const c = raw as Partial<MigrationFlocksConfigInput>;
  const headingRad = finiteNumber(c.headingRad);
  const intensity = clampUnit(c.intensity);
  const seasonQuarter = clampQuarter(c.seasonQuarter);
  return {
    active: c.active !== false,
    ...(headingRad !== undefined ? { headingRad } : {}),
    ...(intensity !== undefined ? { intensity } : {}),
    ...(seasonQuarter !== undefined ? { seasonQuarter } : {}),
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
  };
}

export function createMigrationFlocksSender(port: MessagePort): MigrationFlocksSender {
  let closed = false;
  const post = (payload: MigrationFlocksPortPayload): void => {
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
      const clean = sanitizeMigrationFlocksConfig(config);
      post({
        type: 'setMigrationFlocks',
        ringKey: key,
        active: clean.active,
        ...(clean.headingRad !== undefined ? { headingRad: clean.headingRad } : {}),
        ...(clean.intensity !== undefined ? { intensity: clean.intensity } : {}),
        ...(clean.seasonQuarter !== undefined ? { seasonQuarter: clean.seasonQuarter } : {}),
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

function isMigrationFlocksPortMessage(raw: unknown): raw is MigrationFlocksPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<MigrationFlocksPortMessage>;
  return (
    Object.hasOwn(candidate, MIGRATION_FLOCKS_PORT_KEY) &&
    candidate.__arcwardMigrationFlocksPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=migration-flocks`,
 * syncing `active`, `headingRad`, `intensity`, `seasonQuarter`, `reducedMotion`, and `ringKey`
 * state onto `MigrationFlocksPass`.
 */
export function attachMigrationFlocksRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: MigrationFlocksPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: MigrationFlocksConfigInput = { active: true };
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
        const active = !mismatched && lastConfig.active;
        taker.setActive(active);
        const hasState =
          lastConfig.headingRad !== undefined ||
          lastConfig.intensity !== undefined ||
          lastConfig.seasonQuarter !== undefined;
        taker.setMigrationState(
          hasState
            ? {
                ...(lastConfig.headingRad !== undefined
                  ? { headingRad: lastConfig.headingRad }
                  : {}),
                ...(lastConfig.intensity !== undefined ? { intensity: lastConfig.intensity } : {}),
                ...(lastConfig.seasonQuarter !== undefined
                  ? { seasonQuarter: lastConfig.seasonQuarter }
                  : {}),
              }
            : null,
        );
      } catch (err) {
        obs.error(err, { kind: 'render.migration_flocks.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<MigrationFlocksPortPayload> | null | undefined;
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
    if (raw.type !== 'setMigrationFlocks') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    const clean = sanitizeMigrationFlocksConfig(raw);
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
    if (isMigrationFlocksPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesMigrationFlocks) : [];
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

export const attachRenderBridge = attachMigrationFlocksRenderBridge;
