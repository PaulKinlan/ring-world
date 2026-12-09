// Zero-`@arcward/core` MessagePort render-worker bridge for `?flags=ecology` (#1807):
// Transfers a dedicated `MessagePort` into `apps/web/src/workers/render.ts` (auto-discovered via
// `#1644` `render-bridges.ts` `import.meta.glob`) so the main-thread `?flags=ecology` coordinator
// (`apps/web/src/ecology/boot.ts`) streams live seasonal phase, producer/consumer vitality,
// disturbance damage, wetness, and `prefers-reduced-motion` directly to `EcologyPass`.
// Inert with zero overhead and zero draws when `?flags=ecology` is off.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const ECOLOGY_PORT_FLAG = '__arcwardEcologyPort';

export interface EcologyPortMessage {
  readonly __arcwardEcologyPort: true;
  readonly port: MessagePort;
}

export interface EcologyFieldRenderState {
  readonly totalProducer?: number;
  readonly totalConsumer?: number;
  readonly damage?: number;
  readonly growthScale?: number;
  readonly wetnessScale?: number;
  readonly seasonPhaseDeg?: number;
}

export type EcologyPortPayload =
  | {
      readonly type: 'setState';
      readonly ringKey: RingKey;
      readonly state: EcologyFieldRenderState;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
      readonly deactivate?: boolean;
    };

export interface EcologyPassTaker {
  setActive(active: boolean): void;
  setEcologyState(state: EcologyFieldRenderState | null): void;
  setReducedMotion(reduced: boolean): void;
}

export interface EcologyRenderSender {
  send(ringKey: RingKey, state: EcologyFieldRenderState, reducedMotion?: boolean): void;
  clear(ringKey?: RingKey, deactivate?: boolean): void;
  close(): void;
}

const takesEcology = (pass: RenderPass): pass is RenderPass & EcologyPassTaker =>
  typeof (pass as Partial<EcologyPassTaker>).setActive === 'function' &&
  typeof (pass as Partial<EcologyPassTaker>).setEcologyState === 'function' &&
  typeof (pass as Partial<EcologyPassTaker>).setReducedMotion === 'function';

function finiteNonNeg(value: unknown, max = 1_000_000): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(0, Math.min(max, value));
  return clamped === 0 ? 0 : clamped;
}

function finiteAngleDeg(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (Math.abs(value) <= 1_000_000) return value === 0 ? 0 : value;
  const wrapped = ((value % 360) + 360) % 360;
  if (!Number.isFinite(wrapped)) return 0;
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Validates and sanitizes an incoming ecology telemetry snapshot from `MessagePort`.
 * Returns `null` when no valid finite numeric fields exist.
 */
export function sanitizeEcologyFieldState(raw: unknown): EcologyFieldRenderState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const totalProducer = finiteNonNeg(rec.totalProducer);
  const totalConsumer = finiteNonNeg(rec.totalConsumer);
  const damage = finiteNonNeg(rec.damage, 1);
  const growthScale = finiteNonNeg(rec.growthScale);
  const wetnessScale = finiteNonNeg(rec.wetnessScale);
  const seasonPhaseDeg = finiteAngleDeg(rec.seasonPhaseDeg);

  if (
    totalProducer === undefined &&
    totalConsumer === undefined &&
    damage === undefined &&
    growthScale === undefined &&
    wetnessScale === undefined &&
    seasonPhaseDeg === undefined
  ) {
    return null;
  }

  return {
    ...(totalProducer !== undefined ? { totalProducer } : {}),
    ...(totalConsumer !== undefined ? { totalConsumer } : {}),
    ...(damage !== undefined ? { damage } : {}),
    ...(growthScale !== undefined ? { growthScale } : {}),
    ...(wetnessScale !== undefined ? { wetnessScale } : {}),
    ...(seasonPhaseDeg !== undefined ? { seasonPhaseDeg } : {}),
  };
}

/** Type guard for the private pre/post-init ecology MessagePort handoff message. */
export function isEcologyPortMessage(value: unknown): value is EcologyPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec[ECOLOGY_PORT_FLAG] !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createEcologyRenderSender(port: MessagePort): EcologyRenderSender {
  let closed = false;
  const post = (payload: EcologyPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, state: EcologyFieldRenderState, reducedMotion?: boolean): void {
      const sanitized = sanitizeEcologyFieldState(state);
      if (!sanitized) return;
      post(
        reducedMotion !== undefined
          ? {
              type: 'setState',
              ringKey: rk,
              state: sanitized,
              reducedMotion: Boolean(reducedMotion),
            }
          : { type: 'setState', ringKey: rk, state: sanitized },
      );
    },
    clear(rk?: RingKey, deactivate?: boolean): void {
      post({
        type: 'clear',
        ...(rk !== undefined ? { ringKey: rk } : {}),
        ...(deactivate !== undefined ? { deactivate: Boolean(deactivate) } : {}),
      });
    },
    close(): void {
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

/**
 * Composes an ecology `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts` via `render-bridges.ts`). Strictly dormant with zero
 * overhead when `?flags=ecology` is off (no port arrives, no `EcologyPass` registered).
 */
export function attachEcologyRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let deactivated = false;
  let latestReducedMotion: boolean | undefined;
  let latestState: {
    readonly ringKey: RingKey;
    readonly state: EcologyFieldRenderState;
  } | null = null;
  let takers: EcologyPassTaker[] = [];

  const pushToTakers = (
    active: boolean,
    state: EcologyFieldRenderState | null,
    reducedMotion?: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setActive(active);
        if (reducedMotion !== undefined) {
          taker.setReducedMotion(reducedMotion);
        }
        taker.setEcologyState(state);
      } catch (err) {
        obs.error(err, { kind: 'render.ecology.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (deactivated) {
      pushToTakers(false, null, latestReducedMotion);
      return;
    }
    if (latestState !== null && (activeRingKey === null || latestState.ringKey === activeRingKey)) {
      pushToTakers(true, latestState.state, latestReducedMotion);
    } else {
      pushToTakers(true, null, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<EcologyPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (data.ringKey !== undefined && typeof data.ringKey !== 'string') return;
      const matchesLatest = data.ringKey === undefined || latestState?.ringKey === data.ringKey;
      const matchesActive =
        data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey;
      if (matchesLatest) {
        latestState = null;
      }
      if (data.deactivate === true && matchesActive) {
        deactivated = true;
      }
      if (matchesActive) {
        pushToTakers(!deactivated, null, latestReducedMotion);
      }
      return;
    }

    if (data.type === 'setState' && typeof data.ringKey === 'string') {
      const clean = sanitizeEcologyFieldState(data.state);
      if (!clean) return;
      deactivated = false;
      latestState = { ringKey: data.ringKey, state: clean };
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(true, clean, latestReducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore removeEventListener failures on detached ports.
      }
      try {
        activePort.close();
      } catch {
        // Ignore close errors on already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    try {
      port.start?.();
    } catch {
      // Ignore start() errors on custom/stub MessagePorts.
    }
  };

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!ev || !isEcologyPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesEcology) : [];
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
