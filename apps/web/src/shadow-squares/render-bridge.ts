// Main-thread <-> Render-worker MessagePort bridge for `?flags=shadow-squares` (Refs #736, #2831).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SHADOW_SQUARES_PORT_KEY = '__arcwardShadowSquaresPort';

export interface ShadowSquaresConfigInput {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly intensity?: number;
  readonly wireGlintGain?: number;
  readonly twilightGain?: number;
  readonly underground?: boolean;
  readonly surfaceHeightM?: number | null;
  readonly enclosure?: number;
}

export interface ShadowSquaresPortMessage {
  readonly __arcwardShadowSquaresPort: true;
  readonly port: MessagePort;
}

export type ShadowSquaresPortPayload =
  | {
      readonly type: 'setShadowSquares';
      readonly ringKey: RingKey;
      readonly config: ShadowSquaresConfigInput;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface ShadowSquaresPassTaker extends RenderPass {
  setEnabled(enabled: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setIntensity?(intensity: number): void;
  setWireGlintGain?(gain: number): void;
  setTwilightGain?(gain: number): void;
  setUnderground?(underground: boolean): void;
  setCaveContext?(surfaceHeightM: number | null, enclosure?: number): void;
}

export interface ShadowSquaresSender {
  send(key: RingKey, config: ShadowSquaresConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesShadowSquares(pass: RenderPass): pass is ShadowSquaresPassTaker {
  const candidate = pass as Partial<ShadowSquaresPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'shadow-squares' && typeof candidate.setEnabled === 'function'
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

/** Sanitizes config values matching `ShadowSquaresPass` bounds (`[0, 2]` gains, cave context). */
export function sanitizeShadowSquaresConfig(raw: unknown): Required<ShadowSquaresConfigInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      enabled: true,
      reducedMotion: false,
      intensity: 1,
      wireGlintGain: 1,
      twilightGain: 1,
      underground: false,
      surfaceHeightM: null,
      enclosure: 0,
    };
  }
  const c = raw as Partial<ShadowSquaresConfigInput>;
  return {
    enabled: c.enabled !== false,
    reducedMotion: Boolean(c.reducedMotion),
    intensity: clampFinite(c.intensity, 0, 2, 1),
    wireGlintGain: clampFinite(c.wireGlintGain, 0, 2, 1),
    twilightGain: clampFinite(c.twilightGain, 0, 2, 1),
    underground: Boolean(c.underground),
    surfaceHeightM:
      typeof c.surfaceHeightM === 'number' && Number.isFinite(c.surfaceHeightM)
        ? c.surfaceHeightM
        : null,
    enclosure: clampFinite(c.enclosure, 0, 1, 0),
  };
}

export function createShadowSquaresSender(port: MessagePort): ShadowSquaresSender {
  let closed = false;
  const post = (payload: ShadowSquaresPortPayload): void => {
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
        type: 'setShadowSquares',
        ringKey: key,
        config: sanitizeShadowSquaresConfig(config),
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

function isShadowSquaresPortMessage(raw: unknown): raw is ShadowSquaresPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<ShadowSquaresPortMessage>;
  return (
    Object.hasOwn(candidate, SHADOW_SQUARES_PORT_KEY) &&
    candidate.__arcwardShadowSquaresPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=shadow-squares`,
 * syncing `enabled`, `reducedMotion`, intensity gains, and cave culling onto `ShadowSquaresPass`.
 */
export function attachShadowSquaresRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: ShadowSquaresPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: Required<ShadowSquaresConfigInput> = sanitizeShadowSquaresConfig(null);
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastConfig.reducedMotion);
        taker.setIntensity?.(lastConfig.intensity);
        taker.setWireGlintGain?.(lastConfig.wireGlintGain);
        taker.setTwilightGain?.(lastConfig.twilightGain);
        taker.setUnderground?.(lastConfig.underground);
        taker.setCaveContext?.(lastConfig.surfaceHeightM, lastConfig.enclosure);
        if (lastRingKey !== null && activeRingKey !== null && lastRingKey !== activeRingKey) {
          taker.setEnabled(false);
        } else {
          taker.setEnabled(lastConfig.enabled);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.shadow_squares.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<ShadowSquaresPortPayload> | null | undefined;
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
    if (raw.type !== 'setShadowSquares') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
    lastConfig = sanitizeShadowSquaresConfig(raw.config);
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
    if (isShadowSquaresPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesShadowSquares) : [];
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

export const attachRenderBridge = attachShadowSquaresRenderBridge;
