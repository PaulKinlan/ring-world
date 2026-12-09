// Main-thread <-> Render-worker MessagePort bridge for `?flags=space-tethers` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SPACE_TETHERS_PORT_KEY = '__arcwardSpaceTethersPort';
export const SPACE_TETHER_DEFAULT_DRAW_DIST_M = 16_000;

export interface SpaceTethersConfigInput {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly drawDistM?: number;
  readonly intensity?: number;
  readonly underground?: boolean;
  readonly surfaceHeightM?: number | null;
  readonly enclosure?: number;
}

export interface SpaceTethersPortMessage {
  readonly __arcwardSpaceTethersPort: true;
  readonly port: MessagePort;
}

export type SpaceTethersPortPayload =
  | {
      readonly type: 'setSpaceTethers';
      readonly ringKey: RingKey;
      readonly config: SpaceTethersConfigInput;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface SpaceTethersPassTaker extends RenderPass {
  setEnabled(enabled: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setDrawDistance(drawDistM: number): void;
  setIntensity?(intensity: number): void;
  setUnderground?(underground: boolean): void;
  setCaveContext?(surfaceHeightM: number | null, enclosure?: number): void;
}

export interface SpaceTethersSender {
  send(key: RingKey, config: SpaceTethersConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesSpaceTethers(pass: RenderPass): pass is SpaceTethersPassTaker {
  const candidate = pass as Partial<SpaceTethersPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'space-tethers' &&
    typeof candidate.setDrawDistance === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

/** Sanitizes config fields matching `SpaceTethersPass` bounds (`drawDistM`, `intensity`, cave context). */
export function sanitizeSpaceTethersConfig(raw: unknown): Required<SpaceTethersConfigInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      enabled: true,
      reducedMotion: false,
      drawDistM: SPACE_TETHER_DEFAULT_DRAW_DIST_M,
      intensity: 1,
      underground: false,
      surfaceHeightM: null,
      enclosure: 0,
    };
  }
  const c = raw as Partial<SpaceTethersConfigInput>;
  return {
    enabled: c.enabled !== false,
    reducedMotion: Boolean(c.reducedMotion),
    drawDistM: clampFinite(c.drawDistM, 800, 48_000, SPACE_TETHER_DEFAULT_DRAW_DIST_M),
    intensity: clampFinite(c.intensity, 0, 2, 1),
    underground: Boolean(c.underground),
    surfaceHeightM:
      typeof c.surfaceHeightM === 'number' && Number.isFinite(c.surfaceHeightM)
        ? c.surfaceHeightM
        : null,
    enclosure: clampFinite(c.enclosure, 0, 1, 0),
  };
}

export function createSpaceTethersSender(port: MessagePort): SpaceTethersSender {
  let closed = false;
  const post = (payload: SpaceTethersPortPayload): void => {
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
      post({
        type: 'setSpaceTethers',
        ringKey: key,
        config: sanitizeSpaceTethersConfig(config),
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

function isSpaceTethersPortMessage(raw: unknown): raw is SpaceTethersPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<SpaceTethersPortMessage>;
  return (
    Object.hasOwn(candidate, SPACE_TETHERS_PORT_KEY) &&
    candidate.__arcwardSpaceTethersPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=space-tethers`,
 * synchronizing draw distance, reduced-motion freeze, intensity, and cave culling onto `SpaceTethersPass`.
 */
export function attachSpaceTethersRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: SpaceTethersPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: Required<SpaceTethersConfigInput> = sanitizeSpaceTethersConfig(null);
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastConfig.reducedMotion);
        taker.setDrawDistance(lastConfig.drawDistM);
        taker.setIntensity?.(lastConfig.intensity);
        taker.setUnderground?.(lastConfig.underground);
        taker.setCaveContext?.(lastConfig.surfaceHeightM, lastConfig.enclosure);
        if (lastRingKey !== null && activeRingKey !== null && lastRingKey !== activeRingKey) {
          taker.setEnabled(false);
        } else {
          taker.setEnabled(lastConfig.enabled);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.space_tethers.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<SpaceTethersPortPayload> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (raw.type === 'clear') {
      if (typeof raw.ringKey === 'string' && lastRingKey && raw.ringKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { ...lastConfig, enabled: false };
      pushToPass();
      return;
    }
    if (raw.type === 'setReducedMotion') {
      if (typeof raw.reducedMotion === 'boolean') {
        lastConfig = { ...lastConfig, reducedMotion: raw.reducedMotion };
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(lastConfig.reducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }
    if (raw.type !== 'setSpaceTethers') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    lastConfig = sanitizeSpaceTethersConfig(raw.config);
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
    if (isSpaceTethersPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesSpaceTethers) : [];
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

export const attachRenderBridge = attachSpaceTethersRenderBridge;
