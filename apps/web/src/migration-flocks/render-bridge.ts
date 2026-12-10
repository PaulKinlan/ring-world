// Main-thread <-> Render-worker MessagePort bridge for `?flags=migration-flocks` (Refs #2219).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { MigrationFlocksState, RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const MIGRATION_FLOCKS_PORT_KEY = '__arcwardMigrationFlocksPort';
export const MAX_MIGRATION_FLOCKS_RING_KEY_CHARS = 256;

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

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_MIGRATION_FLOCKS_RING_KEY_CHARS) return null;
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

function clampQuarter(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const q = Math.floor(value) % 4;
  const normalized = q < 0 ? q + 4 : q;
  return normalized === 0 ? 0 : normalized;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value === 0 ? 0 : value;
}

export function sanitizeMigrationFlocksConfig(raw: unknown): MigrationFlocksConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: true, reducedMotion: false };
  }
  const activeRaw = own(raw, 'active');
  const headingRad = finiteNumber(own(raw, 'headingRad'));
  const intensity = clampUnit(own(raw, 'intensity'));
  const seasonQuarter = clampQuarter(own(raw, 'seasonQuarter'));
  const reducedMotionRaw = own(raw, 'reducedMotion');
  return {
    active: activeRaw !== false,
    ...(headingRad !== undefined ? { headingRad } : {}),
    ...(intensity !== undefined ? { intensity } : {}),
    ...(seasonQuarter !== undefined ? { seasonQuarter } : {}),
    ...(typeof reducedMotionRaw === 'boolean' ? { reducedMotion: reducedMotionRaw } : {}),
  };
}

export function createMigrationFlocksSender(
  port: MessagePort | null | undefined,
): MigrationFlocksSender {
  let closed = false;
  const post = (payload: MigrationFlocksPortPayload): void => {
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
      const clean = sanitizeMigrationFlocksConfig(config);
      post({
        type: 'setMigrationFlocks',
        ringKey: cleanKey,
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

export function isMigrationFlocksPortMessage(raw: unknown): raw is MigrationFlocksPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const port = own(raw, 'port');
  return (
    own(raw, MIGRATION_FLOCKS_PORT_KEY) === true &&
    Boolean(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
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
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
        try {
          obs.error(err, { kind: 'render.migration_flocks.set' });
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
    if (msgType !== 'setMigrationFlocks') return;
    const cleanKey = normalizeRingKey(own(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isMigrationFlocksPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesMigrationFlocks) : [];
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

export const attachRenderBridge = attachMigrationFlocksRenderBridge;
