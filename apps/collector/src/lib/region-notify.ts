import type { Env } from '../env.ts';
import { regionShardDoId } from '../presence-do/types.ts';

export const REGION_CHANGE_PATH = '/internal/region-changed';
export type RegionStore = 'ops' | 'edits' | 'echo';
export interface RegionChange {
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
