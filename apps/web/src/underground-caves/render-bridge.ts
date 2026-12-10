// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=underground-caves` (#1111):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// underground-caves flag can stream live `(surfaceHeightM, enclosure)` context into
// `UndergroundCavesPass.setCaveContext` without modifying `@arcward/core` or `workers/render.ts`.
// Matches strictly `UndergroundCavesPass` (never `CavesLightingPass`), replays active state on
// WebGPU device recovery (`onPasses`), and resets cleanly on ring swap or clear.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const MAX_UNDERGROUND_CAVES_RING_KEY_CHARS = 256;

export interface UndergroundCavesRenderState {
  readonly surfaceHeightM: number | null;
  readonly enclosure: number;
}

export interface UndergroundCavesPortMessage {
  readonly __arcwardUndergroundCavesPort: true;
  readonly port: MessagePort;
}

export type UndergroundCavesPortPayload =
  | {
      readonly type: 'setState';
      readonly ringKey: RingKey;
      readonly state: UndergroundCavesRenderState;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface UndergroundCavesPassTaker {
  readonly name?: string;
  setCaveContext(surfaceHeightM: number | null, enclosure?: number): void;
}

export interface UndergroundCavesSender {
  send(specOrKey: RingSpec | RingKey, state: UndergroundCavesRenderState): void;
  clear(specOrKey?: RingSpec | RingKey): void;
  close(): void;
}

/**
 * Matches only `UndergroundCavesPass` (`name === 'underground-caves'`, `setCaveContext`, no `setShafts`)
 * so active `CavesLightingPass` instances never double-receive cave context updates.
 */
const takesUndergroundCaves = (pass: RenderPass): pass is RenderPass & UndergroundCavesPassTaker =>
  !!pass &&
  typeof pass === 'object' &&
  pass.name === 'underground-caves' &&
  typeof (pass as Partial<UndergroundCavesPassTaker>).setCaveContext === 'function' &&
  typeof (pass as { setShafts?: unknown }).setShafts !== 'function';

function normalizeRingKey(raw: unknown): RingKey {
  if (typeof raw !== 'string') return '';
  if (raw.length === 0 || raw.length > MAX_UNDERGROUND_CAVES_RING_KEY_CHARS) return '';
  return raw;
}

/** Sanitizes terrain surface height and clamped `[0, 1]` cave enclosure values. */
export function sanitizeUndergroundCavesState(
  raw: Partial<UndergroundCavesRenderState> | null | undefined,
): UndergroundCavesRenderState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { surfaceHeightM: null, enclosure: 0 };
  }
  const rawSurface = Object.hasOwn(raw, 'surfaceHeightM') ? raw.surfaceHeightM : undefined;
  const surfaceHeightM =
    typeof rawSurface === 'number' && Number.isFinite(rawSurface)
      ? rawSurface === 0
        ? 0
        : rawSurface
      : null;
  const rawEnclosure = Object.hasOwn(raw, 'enclosure') ? raw.enclosure : undefined;
  const rawClamped =
    typeof rawEnclosure === 'number' && Number.isFinite(rawEnclosure)
      ? Math.max(0, Math.min(1, rawEnclosure))
      : 0;
  const enclosure = rawClamped === 0 ? 0 : rawClamped;
  return { surfaceHeightM, enclosure };
}

/** Type guard for the private pre/post-init underground-caves MessagePort handoff message. */
export function isUndergroundCavesPortMessage(
  value: unknown,
): value is UndergroundCavesPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (!Object.hasOwn(value, '__arcwardUndergroundCavesPort') || !Object.hasOwn(value, 'port')) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardUndergroundCavesPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

function toRingKey(specOrKey: RingSpec | RingKey | null | undefined): RingKey {
  if (typeof specOrKey === 'string') return normalizeRingKey(specOrKey);
  if (!specOrKey || typeof specOrKey !== 'object' || Array.isArray(specOrKey)) return '';
  try {
    return normalizeRingKey(ringKey(specOrKey));
  } catch {
    return '';
  }
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createUndergroundCavesSender(
  port: MessagePort | null | undefined,
): UndergroundCavesSender {
  let closed = false;
  let lastSent: {
    readonly ringKey: RingKey;
    readonly surfaceHeightM: number | null;
    readonly enclosure: number;
  } | null = null;

  const post = (payload: UndergroundCavesPortPayload): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };

  return {
    send(specOrKey: RingSpec | RingKey, rawState: UndergroundCavesRenderState): void {
      const rk = toRingKey(specOrKey);
      if (!rk) return;
      const state = sanitizeUndergroundCavesState(rawState);
      if (
        lastSent &&
        lastSent.ringKey === rk &&
        lastSent.surfaceHeightM === state.surfaceHeightM &&
        lastSent.enclosure === state.enclosure
      ) {
        return;
      }
      lastSent = { ringKey: rk, surfaceHeightM: state.surfaceHeightM, enclosure: state.enclosure };
      post({ type: 'setState', ringKey: rk, state });
    },
    clear(specOrKey?: RingSpec | RingKey): void {
      const rk = specOrKey === undefined ? undefined : toRingKey(specOrKey);
      if (rk === undefined || lastSent?.ringKey === rk) {
        lastSent = null;
      }
      post(rk ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      lastSent = null;
      try {
        port?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

/**
 * Composes an underground-caves `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Auto-discovered via `render-bridges.ts`; inert when
 * `?flags=underground-caves` is off.
 */
export function attachUndergroundCavesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestState: {
    readonly ringKey: RingKey;
    readonly state: UndergroundCavesRenderState;
  } | null = null;
  let takers: UndergroundCavesPassTaker[] = [];

  const pushToTakers = (state: UndergroundCavesRenderState | null): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        if (!state) {
          taker.setCaveContext(null, 0);
        } else {
          taker.setCaveContext(state.surfaceHeightM, state.enclosure);
        }
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.underground-caves.set' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestState !== null && (activeRingKey === null || latestState.ringKey === activeRingKey)) {
      pushToTakers(latestState.state);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<UndergroundCavesPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'type')) {
      return;
    }
    if (data.type === 'clear') {
      const rkRaw = Object.hasOwn(data, 'ringKey') ? data.ringKey : undefined;
      if (rkRaw !== undefined) {
        const cleanRk = normalizeRingKey(rkRaw);
        if (!cleanRk) return;
        if (latestState?.ringKey === cleanRk) {
          latestState = null;
        }
        if (activeRingKey === null || cleanRk === activeRingKey) {
          pushToTakers(null);
        }
        return;
      }
      latestState = null;
      pushToTakers(null);
      return;
    }
    if (
      data.type === 'setState' &&
      Object.hasOwn(data, 'ringKey') &&
      Object.hasOwn(data, 'state')
    ) {
      const cleanRk = normalizeRingKey(data.ringKey);
      if (!cleanRk || !data.state || typeof data.state !== 'object' || Array.isArray(data.state)) {
        return;
      }
      const clean = sanitizeUndergroundCavesState(data.state);
      if (activeRingKey !== null && cleanRk !== activeRingKey) {
        return;
      }
      latestState = { ringKey: cleanRk, state: clean };
      pushToTakers(clean);
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isUndergroundCavesPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  return {
    onInit(init) {
      try {
        safeBase.onInit?.(init);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onRing(spec: RingSpec) {
      const rawKey = toRingKey(spec);
      const nextKey = rawKey || null;
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        latestState = null;
        pushToTakers(null);
      }
      try {
        safeBase.onRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      const rawKey = toRingKey(ring);
      activeRingKey = rawKey || null;
      takers = Array.isArray(passes) ? passes.filter(takesUndergroundCaves) : [];
      replayActive();
      try {
        safeBase.onPasses?.(passes, ring);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}
