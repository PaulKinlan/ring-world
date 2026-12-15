// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=world-markings` (#172):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// coordinator can push projected decal batches directly into `WorldMarkingsPass.setMarkings(...)`
// without modifying `@arcward/core`'s MainToRender message union. Replays the latest batch on
// device recovery (`onPasses`) and clears/isolates markings across ring switches (`onRing`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type {
  MarkingPigmentId,
  MarkingStampId,
  WorldMarkingRenderItem as RenderItem,
  RenderWorkerHooks,
} from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { VisibleWorldMarking } from '@arcward/sim';

export type WorldMarkingRenderItem = RenderItem & { readonly ownedByLocal?: boolean };

export function toRenderItem(
  v: VisibleWorldMarking,
  ownedByLocal: boolean,
): WorldMarkingRenderItem {
  return {
    ...(ownedByLocal ? { ownedByLocal: true } : {}),
    id: v.record.id,
    pos: v.record.pos,
    normal: v.record.normal,
    tangent: v.record.tangent,
    radiusM: v.record.radiusM,
    stampId: v.record.stampId,
    pigment: v.record.pigment,
    weathering: v.weathering,
    sheltered: v.record.sheltered,
  };
}

export const MAX_WORLD_MARKING_RENDER_ITEMS = 64;

const STAMP_ID_SET: ReadonlySet<string> = new Set<MarkingStampId>([
  'handprint',
  'arrow',
  'water-tally',
  'camp-tally',
  'danger-tally',
  'arch-motif',
  'eclipse-motif',
  'flora-silhouette',
  'glyph-water',
  'glyph-station',
  'glyph-passage',
  'glyph-plates',
  'glyph-foundation',
  'glyph-shelter',
  'glyph-danger',
  'glyph-star',
]);

const PIGMENT_ID_SET: ReadonlySet<string> = new Set<MarkingPigmentId>([
  'ochre',
  'chalk',
  'charcoal',
  'copper-oxide',
  'iron-red',
  'spore-ink',
]);

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  if (
    !Object.hasOwn(raw, 'ts0') ||
    !Object.hasOwn(raw, 's') ||
    !Object.hasOwn(raw, 'u') ||
    !Object.hasOwn(raw, 'h')
  ) {
    return null;
  }
  const r = raw as Partial<RingPos>;
  if (
    typeof r.ts0 !== 'number' ||
    !Number.isFinite(r.ts0) ||
    typeof r.s !== 'number' ||
    !Number.isFinite(r.s) ||
    typeof r.u !== 'number' ||
    !Number.isFinite(r.u) ||
    typeof r.h !== 'number' ||
    !Number.isFinite(r.h)
  ) {
    return null;
  }
  return { ts0: r.ts0, s: r.s, u: r.u, h: r.h };
}

function sanitizeUnitVec3(raw: unknown): readonly [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const [x, y, z] = raw;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-6)) return null;
  return [x / len, y / len, z / len];
}

/** Validates and clamps World Marking render items crossing the MessagePort boundary. */
export function sanitizeWorldMarkingRenderItems(
  raw: unknown,
  maxItems = MAX_WORLD_MARKING_RENDER_ITEMS,
): WorldMarkingRenderItem[] {
  if (!Array.isArray(raw) || !Number.isFinite(maxItems) || maxItems <= 0) return [];
  const cap = Math.floor(maxItems);
  const out: WorldMarkingRenderItem[] = [];
  for (let i = 0; i < raw.length && out.length < cap; i++) {
    const entry = raw[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    if (
      !Object.hasOwn(entry, 'id') ||
      !Object.hasOwn(entry, 'pos') ||
      !Object.hasOwn(entry, 'normal') ||
      !Object.hasOwn(entry, 'tangent') ||
      !Object.hasOwn(entry, 'stampId') ||
      !Object.hasOwn(entry, 'pigment')
    ) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const rawId = rec.id;
    if (typeof rawId !== 'string' || rawId.length === 0) continue;
    const id = rawId.length > 64 ? rawId.slice(0, 64) : rawId;
    const pos = sanitizeRingPos(rec.pos);
    const normal = sanitizeUnitVec3(rec.normal);
    const tangent = sanitizeUnitVec3(rec.tangent);
    if (!pos || !normal || !tangent) continue;
    const rawStamp = rec.stampId;
    const rawPigment = rec.pigment;
    if (typeof rawStamp !== 'string' || !STAMP_ID_SET.has(rawStamp)) continue;
    if (typeof rawPigment !== 'string' || !PIGMENT_ID_SET.has(rawPigment)) continue;
    const rawRadius = Object.hasOwn(rec, 'radiusM') ? rec.radiusM : undefined;
    const radiusM =
      typeof rawRadius === 'number' && Number.isFinite(rawRadius)
        ? Math.max(0.1, Math.min(2.5, rawRadius))
        : 0.6;
    const rawWeathering = Object.hasOwn(rec, 'weathering') ? rec.weathering : undefined;
    const weathering =
      typeof rawWeathering === 'number' && Number.isFinite(rawWeathering)
        ? Math.max(0, Math.min(1, rawWeathering))
        : 0;
    const rawSheltered = Object.hasOwn(rec, 'sheltered') ? rec.sheltered : undefined;
    const sheltered = typeof rawSheltered === 'boolean' ? rawSheltered : false;

    out.push({
      ...(Object.hasOwn(rec, 'ownedByLocal') && rec.ownedByLocal === true
        ? { ownedByLocal: true }
        : {}),
      id,
      pos,
      normal,
      tangent,
      radiusM,
      stampId: rawStamp as MarkingStampId,
      pigment: rawPigment as MarkingPigmentId,
      weathering,
      sheltered,
    });
  }
  return out;
}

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
  if (!Object.hasOwn(value, '__arcwardWorldMarkingsPort') || !Object.hasOwn(value, 'port')) {
    return false;
  }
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
      post({
        type: 'setMarkings',
        ringKey: rk,
        items: sanitizeWorldMarkingRenderItems(items),
      });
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
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'type')) {
      return;
    }
    if (data.type === 'clear') {
      const hasRingKey = Object.hasOwn(data, 'ringKey');
      const rk = hasRingKey ? data.ringKey : undefined;
      if (rk !== undefined && typeof rk !== 'string') return;
      if (rk === undefined || latestBatch?.ringKey === rk) {
        latestBatch = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushToTakers([]);
      }
      return;
    }
    if (
      data.type === 'setMarkings' &&
      Object.hasOwn(data, 'ringKey') &&
      Object.hasOwn(data, 'items') &&
      typeof data.ringKey === 'string' &&
      Array.isArray(data.items)
    ) {
      const cleanItems = sanitizeWorldMarkingRenderItems(data.items);
      latestBatch = { ringKey: data.ringKey, items: cleanItems };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(cleanItems);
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
