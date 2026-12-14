import type { Env } from '../env.ts';
import {
  noStoreJson,
  noStoreMethodNotAllowed,
  type ShardSocketAttachment,
  safeSend,
} from '../presence-do/shard-helpers.ts';
import { type DoStateLike, type DoWebSocketLike, regionShardDoId } from '../presence-do/types.ts';
import { WORLD_MAX_REGION_COORD } from '../routes/world-validate.ts';

export const REGION_CHANGE_PATH = '/internal/region-changed';
export const MAX_REGION_NOTICE_CHUNKS = 32;
export type RegionStore = 'ops' | 'edits' | 'echo';

export interface RegionChunkCoord {
  readonly chunkX: number;
  readonly chunkY: number;
  readonly chunkZ: number;
}

interface RegionChange {
  rs: number;
  ru: number;
  store: RegionStore;
  seq: number;
  agent: boolean;
  chunk?: RegionChunkCoord;
}

interface WindowBatch {
  readonly stores: Map<RegionStore, number>;
  readonly chunks: Map<string, RegionChunkCoord>;
  chunksTruncated: boolean;
}

function normCoord(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function isCoordInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= WORLD_MAX_REGION_COORD;
}

function parseRegionChunk(raw: unknown): RegionChunkCoord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const cx = Object.hasOwn(r, 'chunkX') ? r.chunkX : undefined;
  const cy = Object.hasOwn(r, 'chunkY') ? r.chunkY : undefined;
  const cz = Object.hasOwn(r, 'chunkZ') ? r.chunkZ : undefined;
  if (!isCoordInt(cx) || !isCoordInt(cy) || !isCoordInt(cz)) return null;
  return { chunkX: normCoord(cx), chunkY: normCoord(cy), chunkZ: normCoord(cz) };
}

/** Schedule only after commit. An unavailable shard must never turn a successful write into a retry. */
export async function notifyRegionChanged(
  env: Env,
  ringKey: string,
  rs: number,
  ru: number,
  store: RegionStore,
  seq: number,
  authorKind: string,
  chunk?: RegionChunkCoord,
): Promise<void> {
  const shards = env.REGION_SHARD_DO;
  if (!shards) return;
  try {
    // Workers' request-scoped equivalent of ctx.waitUntil. Load only in workerd:
    // the same routes also run in Node with no Workers module or shard binding.
    // @ts-expect-error The collector uses minimal local bindings, not workers-types.
    const { waitUntil }: ExecutionContext = await import('cloudflare:workers');
    const stub = shards.get(shards.idFromName(regionShardDoId(ringKey, rs, ru, 0)));
    const safeChunk = store === 'edits' && chunk !== undefined ? parseRegionChunk(chunk) : null;
    const change: RegionChange = {
      rs,
      ru,
      store,
      seq,
      agent: authorKind === 'agent',
      ...(safeChunk ? { chunk: safeChunk } : {}),
    };
    waitUntil(
      stub
        .fetch(`https://shard${REGION_CHANGE_PATH}`, {
          method: 'POST',
          body: JSON.stringify(change),
        })
        .catch(() => undefined),
    );
  } catch {
    // Best effort; the client's fallback sync still reads the authoritative stores.
  }
}

function createWindowBatch(): WindowBatch {
  return { stores: new Map(), chunks: new Map(), chunksTruncated: false };
}

function recordWindowChange(
  batch: WindowBatch,
  store: RegionStore,
  seq: number,
  chunk: RegionChunkCoord | null,
): void {
  batch.stores.set(store, Math.max(seq, batch.stores.get(store) ?? 0));
  if (store !== 'edits' || !chunk) return;
  const key = `${chunk.chunkX},${chunk.chunkY},${chunk.chunkZ}`;
  if (batch.chunks.has(key)) return;
  if (batch.chunks.size < MAX_REGION_NOTICE_CHUNKS) {
    batch.chunks.set(key, chunk);
  } else {
    batch.chunksTruncated = true;
  }
}

function clearWindowBatch(batch: WindowBatch): void {
  batch.stores.clear();
  batch.chunks.clear();
  batch.chunksTruncated = false;
}

// seq is a hint, not a shared read cursor: each store has its own sequence.
function encode(rs: number, ru: number, batch: WindowBatch) {
  if (!batch.stores.size) return null;
  const hasEdits = batch.stores.has('edits');
  const chunks = hasEdits && batch.chunks.size > 0 ? [...batch.chunks.values()] : null;
  return JSON.stringify({
    type: 'region_changed',
    rs,
    ru,
    stores: [...batch.stores.keys()],
    seq: Math.max(...batch.stores.values()),
    ...(chunks ? { chunks } : {}),
    ...(hasEdits && batch.chunksTruncated ? { chunksTruncated: true } : {}),
  });
}

/** Per-shard leading edge plus one trailing flush. Internal fetches stay open until
 * delivery, so hibernation needs neither a periodic timer nor the agent TTL alarm. */
export function createRegionNotifier(
  state: DoStateLike,
  now: () => number,
  attachment: (ws: DoWebSocketLike) => ShardSocketAttachment | null,
) {
  let nextNoticeMs = 0;
  let pending: Promise<void> | undefined;
  const changes = createWindowBatch();
  const humanChanges = createWindowBatch();

  function flush(rs: number, ru: number) {
    pending = undefined;
    nextNoticeMs = now() + 250;
    const all = encode(rs, ru, changes);
    const humans = encode(rs, ru, humanChanges);
    clearWindowBatch(changes);
    clearWindowBatch(humanChanges);
    for (const ws of state.getWebSockets()) {
      const viewer = attachment(ws);
      if (!viewer) continue;
      const notice = viewer.hideAgents ? humans : all;
      if (notice) safeSend(ws, notice);
    }
  }

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');
    const change = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      !change ||
      typeof change !== 'object' ||
      Array.isArray(change) ||
      !isCoordInt(change.rs) ||
      !isCoordInt(change.ru) ||
      typeof change.seq !== 'number' ||
      !Number.isSafeInteger(change.seq) ||
      change.seq <= 0 ||
      typeof change.agent !== 'boolean' ||
      (change.store !== 'ops' && change.store !== 'edits' && change.store !== 'echo')
    ) {
      return noStoreJson({ error: 'invalid change' }, 400);
    }
    let chunk: RegionChunkCoord | null = null;
    if (Object.hasOwn(change, 'chunk') && change.chunk !== undefined) {
      if (change.store !== 'edits') {
        return noStoreJson({ error: 'invalid change' }, 400);
      }
      chunk = parseRegionChunk(change.chunk);
      if (!chunk) {
        return noStoreJson({ error: 'invalid change' }, 400);
      }
    }
    const rs = normCoord(change.rs);
    const ru = normCoord(change.ru);
    const { store, seq, agent } = change;
    recordWindowChange(changes, store, seq, chunk);
    if (!agent) recordWindowChange(humanChanges, store, seq, chunk);
    if (!pending) {
      const delay = nextNoticeMs - now();
      if (delay <= 0) flush(rs, ru);
      else
        pending = new Promise<void>((resolve) => setTimeout(resolve, delay)).then(() =>
          flush(rs, ru),
        );
    }
    await pending;
    return new Response(null, { status: 204 });
  };
}
