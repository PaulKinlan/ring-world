// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=world-markings` (#172):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// coordinator can push projected decal batches directly into `WorldMarkingsPass.setMarkings(...)`
// without modifying `@arcward/core`'s MainToRender message union. Replays the latest batch on
// device recovery (`onPasses`) and clears/isolates markings across ring switches (`onRing`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks, WorldMarkingRenderItem } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export type { WorldMarkingRenderItem };

export interface WorldMarkingsPortMessage {
  readonly __arcwardWorldMarkingsPort: true;
  readonly port: MessagePort;
}

export type WorldMarkingsPortPayload =
  | {
      readonly type: 'setMarkings';
      readonly ringKey: RingKey;
      readonly items: readonly WorldMarkingRenderItem[];
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface MarkingsPassTaker {
  setMarkings(items: readonly WorldMarkingRenderItem[]): void;
}

export interface WorldMarkingsSender {
  send(ringKey: RingKey, items: readonly WorldMarkingRenderItem[]): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesMarkings = (pass: RenderPass): pass is RenderPass & MarkingsPassTaker =>
  typeof (pass as Partial<MarkingsPassTaker>).setMarkings === 'function';

/** Type guard for the private pre/post-init world-markings MessagePort handoff message. */
export function isWorldMarkingsPortMessage(value: unknown): value is WorldMarkingsPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardWorldMarkingsPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createWorldMarkingsSender(port: MessagePort): WorldMarkingsSender {
  let closed = false;
  const post = (payload: WorldMarkingsPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, items: readonly WorldMarkingRenderItem[]): void {
      post({ type: 'setMarkings', ringKey: rk, items });
    },
    clear(rk?: RingKey): void {
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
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
 * Composes a world-markings `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=world-markings`
 * is off (no port arrives, no pass accepts `setMarkings`).
 */
export function attachWorldMarkingsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly items: readonly WorldMarkingRenderItem[];
  } | null = null;
  let takers: MarkingsPassTaker[] = [];

  const pushToTakers = (items: readonly WorldMarkingRenderItem[]): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setMarkings(items);
      } catch (err) {
        obs.error(err, { kind: 'render.world-markings.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.items);
    } else {
      pushToTakers([]);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<WorldMarkingsPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (data.ringKey !== undefined && typeof data.ringKey !== 'string') return;
      if (data.ringKey === undefined || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers([]);
      }
      return;
    }
    if (
      data.type === 'setMarkings' &&
      typeof data.ringKey === 'string' &&
      Array.isArray(data.items)
    ) {
      latestBatch = { ringKey: data.ringKey, items: data.items };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(data.items);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore removeEventListener errors on detached ports.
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
    if (!ev || !isWorldMarkingsPortMessage(ev.data)) return;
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
      takers = Array.isArray(passes) ? passes.filter(takesMarkings) : [];
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
