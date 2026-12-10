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

/** Upper bounds protecting the render worker against oversized or corrupted MessagePort payloads. */
export const MAX_LORE_BRIDGE_ITEMS = 256;
export const MAX_LORE_BRIDGE_CONCEPTS = 24;
export const MAX_LORE_BRIDGE_ITEM_CONCEPTS = 16;

const VALID_LORE_BRIDGE_CONCEPTS = new Set<string>([
  'water',
  'station',
  'rim',
  'plates',
  'sun',
  'breach',
  'spinward',
  'antispin',
  'north',
  'south',
  'depth',
  'foundation',
  'danger',
  'repair',
  'machine',
  'garden',
  'sea',
  'river',
  'vault',
  'gate',
  'signal',
  'origin',
  'fall',
  'quiet',
]);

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

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function sanitizeBridgeItem(raw: unknown): LoreInscriptionRenderItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    !Object.hasOwn(r, 'siteId') ||
    typeof r.siteId !== 'string' ||
    r.siteId.length === 0 ||
    r.siteId.length > 128
  ) {
    return null;
  }
  if (!Object.hasOwn(r, 'pos') || !r.pos || typeof r.pos !== 'object' || Array.isArray(r.pos)) {
    return null;
  }
  const p = r.pos as Record<string, unknown>;
  if (
    !Object.hasOwn(p, 'ts0') ||
    !Object.hasOwn(p, 's') ||
    !Object.hasOwn(p, 'u') ||
    !Object.hasOwn(p, 'h') ||
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  if (!Object.hasOwn(r, 'concepts') || !Array.isArray(r.concepts)) return null;
  const concepts: LoreConceptId[] = [];
  for (let i = 0; i < r.concepts.length && concepts.length < MAX_LORE_BRIDGE_ITEM_CONCEPTS; i++) {
    const c = r.concepts[i];
    if (typeof c === 'string' && VALID_LORE_BRIDGE_CONCEPTS.has(c)) {
      concepts.push(c as LoreConceptId);
    }
  }
  if (concepts.length === 0) return null;

  return {
    siteId: r.siteId,
    pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
    concepts,
    ...(Object.hasOwn(r, 'normal') && isFiniteVec3(r.normal)
      ? { normal: [r.normal[0], r.normal[1], r.normal[2]] as const }
      : {}),
    ...(Object.hasOwn(r, 'tangent') && isFiniteVec3(r.tangent)
      ? { tangent: [r.tangent[0], r.tangent[1], r.tangent[2]] as const }
      : {}),
    ...(Object.hasOwn(r, 'glyphSizeM') &&
    typeof r.glyphSizeM === 'number' &&
    Number.isFinite(r.glyphSizeM) &&
    r.glyphSizeM > 0
      ? { glyphSizeM: r.glyphSizeM }
      : {}),
    ...(Object.hasOwn(r, 'depthHalfM') &&
    typeof r.depthHalfM === 'number' &&
    Number.isFinite(r.depthHalfM) &&
    r.depthHalfM > 0
      ? { depthHalfM: r.depthHalfM }
      : {}),
    ...(Object.hasOwn(r, 'weathering') &&
    typeof r.weathering === 'number' &&
    Number.isFinite(r.weathering)
      ? { weathering: r.weathering }
      : {}),
    ...(Object.hasOwn(r, 'inlayRgb') && isFiniteVec3(r.inlayRgb)
      ? { inlayRgb: [r.inlayRgb[0], r.inlayRgb[1], r.inlayRgb[2]] as const }
      : {}),
  };
}

function sanitizeBridgeItems(rawItems: readonly unknown[]): LoreInscriptionRenderItem[] {
  const out: LoreInscriptionRenderItem[] = [];
  for (let i = 0; i < rawItems.length && out.length < MAX_LORE_BRIDGE_ITEMS; i++) {
    const clean = sanitizeBridgeItem(rawItems[i]);
    if (clean) out.push(clean);
  }
  return out;
}

function sanitizeBridgeConcepts(rawConcepts: readonly unknown[]): LoreConceptId[] {
  const seen = new Set<LoreConceptId>();
  const lim = Math.min(rawConcepts.length, MAX_LORE_BRIDGE_CONCEPTS * 4);
  for (let i = 0; i < lim && seen.size < MAX_LORE_BRIDGE_CONCEPTS; i++) {
    const c = rawConcepts[i];
    if (typeof c === 'string' && VALID_LORE_BRIDGE_CONCEPTS.has(c)) {
      seen.add(c as LoreConceptId);
    }
  }
  return Array.from(seen);
}

/** Type guard for the private pre/post-init lore-inscriptions MessagePort handoff message. */
export function isLoreInscriptionsPortMessage(
  value: unknown,
): value is LoreInscriptionsPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (
    !Object.hasOwn(rec, LORE_INSCRIPTIONS_PORT_FLAG) ||
    rec[LORE_INSCRIPTIONS_PORT_FLAG] !== true
  ) {
    return false;
  }
  if (!Object.hasOwn(rec, 'port')) return false;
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
        try {
          obs.error(err, { kind: 'render.lore-inscriptions.set' });
        } catch {
          // Never abort remaining render passes on telemetry failure.
        }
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
    const rawData: unknown = ev?.data;
    if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return;
    const data = rawData as Record<string, unknown>;
    if (!Object.hasOwn(data, 'type')) return;
    if (data.type === 'clear') {
      const hasRk = Object.hasOwn(data, 'ringKey') && data.ringKey !== undefined;
      if (hasRk && typeof data.ringKey !== 'string') return;
      const rk = hasRk ? (data.ringKey as RingKey) : undefined;
      if (rk === undefined || latestState?.ringKey === rk) {
        latestState = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushToTakers(null, true);
      }
      return;
    }
    if (
      data.type === 'setState' &&
      Object.hasOwn(data, 'ringKey') &&
      typeof data.ringKey === 'string' &&
      Object.hasOwn(data, 'state') &&
      data.state &&
      typeof data.state === 'object' &&
      !Array.isArray(data.state)
    ) {
      const st = data.state as Record<string, unknown>;
      if (
        !Object.hasOwn(st, 'items') ||
        !Array.isArray(st.items) ||
        !Object.hasOwn(st, 'decodedConcepts') ||
        !Array.isArray(st.decodedConcepts)
      ) {
        return;
      }
      const rk = data.ringKey as RingKey;
      const rawHistory = Object.hasOwn(st, 'history') ? st.history : undefined;
      const validExplicitHistory =
        rawHistory === null || (typeof rawHistory === 'object' && !Array.isArray(rawHistory));
      const hasExplicitHistory = rawHistory !== undefined && validExplicitHistory;
      const preservedHistory = hasExplicitHistory
        ? ((rawHistory as LoreRingHistoryRenderSpec | null) ?? null)
        : latestState?.ringKey === rk
          ? latestState.history
          : null;
      latestState = {
        ringKey: rk,
        history: preservedHistory,
        items: sanitizeBridgeItems(st.items),
        decodedConcepts: sanitizeBridgeConcepts(st.decodedConcepts),
        reducedMotion: Object.hasOwn(st, 'reducedMotion') ? Boolean(st.reducedMotion) : false,
      };
      if (activeRingKey === null || rk === activeRingKey) {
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
