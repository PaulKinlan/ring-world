import type { Env } from '../env.ts';
import {
  noStoreJson,
  noStoreMethodNotAllowed,
  type ShardSocketAttachment,
  safeSend,
} from '../presence-do/shard-helpers.ts';
import { type DoStateLike, type DoWebSocketLike, regionShardDoId } from '../presence-do/types.ts';

export const REGION_CHANGE_PATH = '/internal/region-changed';
export type RegionStore = 'ops' | 'edits' | 'echo';
interface RegionChange {
  rs: number;
  ru: number;
  store: RegionStore;
  seq: number;
  agent: boolean;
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
): Promise<void> {
  const shards = env.REGION_SHARD_DO;
  if (!shards) return;
  try {
    // Workers' request-scoped equivalent of ctx.waitUntil. Load only in workerd:
    // the same routes also run in Node with no Workers module or shard binding.
    // @ts-expect-error The collector uses minimal local bindings, not workers-types.
    const { waitUntil }: ExecutionContext = await import('cloudflare:workers');
    const stub = shards.get(shards.idFromName(regionShardDoId(ringKey, rs, ru, 0)));
    const change: RegionChange = { rs, ru, store, seq, agent: authorKind === 'agent' };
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

// seq is a hint, not a shared read cursor: each store has its own sequence.
function encode(rs: number, ru: number, changes: Map<RegionStore, number>) {
  if (!changes.size) return null;
  return JSON.stringify({
    type: 'region_changed',
    rs,
    ru,
    stores: [...changes.keys()],
    seq: Math.max(...changes.values()),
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
  const changes = new Map<RegionStore, number>();
  const humanChanges = new Map<RegionStore, number>();

  function flush(rs: number, ru: number) {
    pending = undefined;
    nextNoticeMs = now() + 250;
    const all = encode(rs, ru, changes);
    const humans = encode(rs, ru, humanChanges);
    changes.clear();
    humanChanges.clear();
    for (const ws of state.getWebSockets()) {
      const viewer = attachment(ws);
      if (!viewer) continue;
      const notice = viewer.hideAgents ? humans : all;
      if (notice) safeSend(ws, notice);
    }
  }

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');
    const change = (await request.json().catch(() => null)) as RegionChange | null;
    if (
      !change ||
      !Number.isSafeInteger(change.rs) ||
      !Number.isSafeInteger(change.ru) ||
      !Number.isSafeInteger(change.seq) ||
      change.seq <= 0 ||
      typeof change.agent !== 'boolean' ||
      !['ops', 'edits', 'echo'].includes(change.store)
    ) {
      return noStoreJson({ error: 'invalid change' }, 400);
    }
    const { rs, ru, store, seq, agent } = change;
    changes.set(store, Math.max(seq, changes.get(store) ?? 0));
    if (!agent) humanChanges.set(store, Math.max(seq, humanChanges.get(store) ?? 0));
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
