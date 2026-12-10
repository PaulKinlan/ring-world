// Main-thread <-> Render-worker MessagePort bridge for `?flags=space-tethers` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SPACE_TETHERS_PORT_KEY = '__arcwardSpaceTethersPort';
export const SPACE_TETHER_DEFAULT_DRAW_DIST_M = 16_000;
export const MAX_SPACE_TETHERS_RING_KEY_CHARS = 256;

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

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_SPACE_TETHERS_RING_KEY_CHARS) return null;
  return raw;
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return normalizeRingKey(ringKey(spec));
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
  const surfaceRaw = own(raw, 'surfaceHeightM');
  const surfaceHeightM =
    typeof surfaceRaw === 'number' && Number.isFinite(surfaceRaw)
      ? surfaceRaw === 0
        ? 0
        : surfaceRaw
      : null;
  return {
    enabled: own(raw, 'enabled') !== false,
    reducedMotion: Boolean(own(raw, 'reducedMotion')),
    drawDistM: clampFinite(own(raw, 'drawDistM'), 800, 48_000, SPACE_TETHER_DEFAULT_DRAW_DIST_M),
    intensity: clampFinite(own(raw, 'intensity'), 0, 2, 1),
    underground: Boolean(own(raw, 'underground')),
    surfaceHeightM,
    enclosure: clampFinite(own(raw, 'enclosure'), 0, 1, 0),
  };
}

export function createSpaceTethersSender(port: MessagePort | null | undefined): SpaceTethersSender {
  let closed = false;
  const post = (payload: SpaceTethersPortPayload): void => {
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
      post({
        type: 'setSpaceTethers',
        ringKey: cleanKey,
        config: sanitizeSpaceTethersConfig(config),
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

export function isSpaceTethersPortMessage(raw: unknown): raw is SpaceTethersPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const port = own(raw, 'port');
  return (
    own(raw, SPACE_TETHERS_PORT_KEY) === true &&
    Boolean(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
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
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
        try {
          obs.error(err, { kind: 'render.space_tethers.set' });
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
      lastConfig = { ...lastConfig, enabled: false };
      pushToPass();
      return;
    }
    if (msgType === 'setReducedMotion') {
      const rm = own(raw, 'reducedMotion');
      if (typeof rm === 'boolean') {
        lastConfig = { ...lastConfig, reducedMotion: rm };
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
    if (msgType !== 'setSpaceTethers') return;
    const cleanKey = normalizeRingKey(own(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
    lastConfig = sanitizeSpaceTethersConfig(own(raw, 'config'));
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
      if (isSpaceTethersPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesSpaceTethers) : [];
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

export const attachRenderBridge = attachSpaceTethersRenderBridge;
