// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=lore-decoder` (#1801, #1353):
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`#1644`) so the main-thread
// lore-decoder coordinator streams seed-deterministic glyph history, nearby site inscriptions,
// decoded concepts, and reduced-motion state into `InscriptionPass` with zero default-page cost.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

/** Fixed 24 ring-engineering concepts matching `packages/render/src/inscriptions/types.ts`. */
export type LoreConceptId =
  | 'water'
  | 'station'
  | 'rim'
  | 'plates'
  | 'sun'
  | 'breach'
  | 'spinward'
  | 'antispin'
  | 'north'
  | 'south'
  | 'depth'
  | 'foundation'
  | 'danger'
  | 'repair'
  | 'machine'
  | 'garden'
  | 'sea'
  | 'river'
  | 'vault'
  | 'gate'
  | 'signal'
  | 'origin'
  | 'fall'
  | 'quiet';

export type LoreBuilderStyleFamily = 'monolith' | 'lattice' | 'terraced' | 'radial';

/** Structural stroke match for `GlyphStroke` in `packages/render/src/inscriptions/types.ts`. */
export type LoreGlyphStroke =
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | {
      readonly kind: 'arc';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly startRad: number;
      readonly endRad: number;
    }
  | {
      readonly kind: 'dot';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    };

export interface LoreBuilderGlyphRenderSpec {
  readonly concept: LoreConceptId;
  readonly strokes: readonly LoreGlyphStroke[];
}

/** Structural match for `RingHistoryRenderSpec` in `packages/render/src/inscriptions/types.ts`. */
export interface LoreRingHistoryRenderSpec {
  readonly styleFamily: LoreBuilderStyleFamily;
  readonly glyphs: Readonly<Record<LoreConceptId, LoreBuilderGlyphRenderSpec>>;
}

/** Structural match for `InscriptionRenderItem` in `packages/render/src/inscriptions/types.ts`. */
export interface LoreInscriptionRenderItem {
  readonly siteId: string;
  readonly pos: RingPos;
  readonly concepts: readonly LoreConceptId[];
  readonly normal?: readonly [number, number, number];
  readonly tangent?: readonly [number, number, number];
  readonly glyphSizeM?: number;
  readonly depthHalfM?: number;
  readonly weathering?: number;
  readonly inlayRgb?: readonly [number, number, number];
}

export interface LoreInscriptionsRenderState {
  /** Omit (`undefined`) on incremental updates for the same ring to keep the SDF atlas cached. */
  readonly history?: LoreRingHistoryRenderSpec | null;
  readonly items: readonly LoreInscriptionRenderItem[];
  readonly decodedConcepts: readonly LoreConceptId[];
  readonly reducedMotion?: boolean;
}

export const LORE_INSCRIPTIONS_PORT_FLAG = '__arcwardLoreInscriptionsPort';

export interface LoreInscriptionsPortMessage {
  readonly __arcwardLoreInscriptionsPort: true;
  readonly port: MessagePort;
}

export type LoreInscriptionsPortPayload =
  | {
      readonly type: 'setState';
      readonly ringKey: RingKey;
      readonly state: LoreInscriptionsRenderState;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface LoreInscriptionsPassTaker {
  setRingHistory(history: LoreRingHistoryRenderSpec | null): void;
  setInscriptions(items: readonly LoreInscriptionRenderItem[]): void;
  setDecodedConcepts(concepts: Iterable<LoreConceptId | string>): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface LoreInscriptionsSender {
  send(ringKey: RingKey, state: LoreInscriptionsRenderState): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

interface CachedRingRenderState {
  readonly ringKey: RingKey;
  readonly history: LoreRingHistoryRenderSpec | null;
  readonly items: readonly LoreInscriptionRenderItem[];
  readonly decodedConcepts: readonly LoreConceptId[];
  readonly reducedMotion: boolean;
}

const takesLoreInscriptions = (pass: RenderPass): pass is RenderPass & LoreInscriptionsPassTaker =>
  typeof (pass as Partial<LoreInscriptionsPassTaker>).setRingHistory === 'function' &&
  typeof (pass as Partial<LoreInscriptionsPassTaker>).setInscriptions === 'function' &&
  typeof (pass as Partial<LoreInscriptionsPassTaker>).setDecodedConcepts === 'function';

/** Type guard for the private pre/post-init lore-inscriptions MessagePort handoff message. */
export function isLoreInscriptionsPortMessage(
  value: unknown,
): value is LoreInscriptionsPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec[LORE_INSCRIPTIONS_PORT_FLAG] !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createLoreInscriptionsSender(port: MessagePort): LoreInscriptionsSender {
  let closed = false;
  const post = (payload: LoreInscriptionsPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, state: LoreInscriptionsRenderState): void {
      post({ type: 'setState', ringKey: rk, state });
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
 * Composes a lore-inscriptions `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=lore-decoder` is off.
 */
export function attachLoreInscriptionsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestState: CachedRingRenderState | null = null;
  let takers: LoreInscriptionsPassTaker[] = [];
  const syncedRingByTaker = new WeakMap<LoreInscriptionsPassTaker, RingKey>();
  const syncedHistoryByTaker = new WeakMap<
    LoreInscriptionsPassTaker,
    LoreRingHistoryRenderSpec | null
  >();

  const pushToTakers = (state: CachedRingRenderState | null, explicitHistory: boolean): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        if (!state) {
          syncedRingByTaker.delete(taker);
          syncedHistoryByTaker.delete(taker);
          taker.setRingHistory(null);
          taker.setInscriptions([]);
          taker.setDecodedConcepts([]);
          taker.setReducedMotion?.(false);
          continue;
        }
        const sameRing = syncedRingByTaker.get(taker) === state.ringKey;
        const sameHistory = syncedHistoryByTaker.get(taker) === state.history;
        if (!sameRing || (explicitHistory && !sameHistory)) {
          taker.setRingHistory(state.history);
          syncedRingByTaker.set(taker, state.ringKey);
          syncedHistoryByTaker.set(taker, state.history);
        }
        taker.setInscriptions(state.items);
        taker.setDecodedConcepts(state.decodedConcepts);
        taker.setReducedMotion?.(state.reducedMotion);
      } catch (err) {
        obs.error(err, { kind: 'render.lore-inscriptions.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestState !== null && (activeRingKey === null || latestState.ringKey === activeRingKey)) {
      pushToTakers(latestState, true);
    } else {
      pushToTakers(null, true);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<LoreInscriptionsPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (data.ringKey !== undefined && typeof data.ringKey !== 'string') return;
      if (data.ringKey === undefined || latestState?.ringKey === data.ringKey) {
        latestState = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null, true);
      }
      return;
    }
    if (
      data.type === 'setState' &&
      typeof data.ringKey === 'string' &&
      data.state &&
      typeof data.state === 'object' &&
      Array.isArray(data.state.items) &&
      Array.isArray(data.state.decodedConcepts)
    ) {
      const rawHistory = data.state.history;
      const validExplicitHistory =
        rawHistory === null || (typeof rawHistory === 'object' && !Array.isArray(rawHistory));
      const hasExplicitHistory = rawHistory !== undefined && validExplicitHistory;
      const preservedHistory = hasExplicitHistory
        ? (rawHistory ?? null)
        : latestState?.ringKey === data.ringKey
          ? latestState.history
          : null;
      latestState = {
        ringKey: data.ringKey,
        history: preservedHistory,
        items: data.state.items,
        decodedConcepts: data.state.decodedConcepts,
        reducedMotion: Boolean(data.state.reducedMotion),
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(latestState, hasExplicitHistory);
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!ev || !isLoreInscriptionsPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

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
      takers = Array.isArray(passes) ? passes.filter(takesLoreInscriptions) : [];
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
