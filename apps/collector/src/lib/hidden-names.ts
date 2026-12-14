// Shared lookup helpers for moderator-hidden typed ring names (`moderation_hidden_names`, #5914, #5929).
import type { Env } from '../env.ts';

/** Resolves the D1 database that stores `moderation_hidden_names`. */
export function moderationDb(
  env?: Partial<Pick<Env, 'WORLD_DB' | 'OBS_DB'>> | null,
): D1Database | null {
  return env?.WORLD_DB ?? env?.OBS_DB ?? null;
}

function isMissingHiddenTableError(err: unknown): boolean {
  return /no such table/i.test(err instanceof Error ? err.message : String(err));
}

/** Returns true if any candidate ring key or typed ring name was hidden by a moderator. */
export async function isHiddenRingName(
  db: D1Database | null | undefined,
  ...candidates: readonly (string | null | undefined)[]
): Promise<boolean> {
  if (!db) return false;
  const cleaned: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const norm = candidate.trim().toLowerCase();
    if (norm && !cleaned.includes(norm)) cleaned.push(norm);
  }
  if (cleaned.length === 0) return false;
  try {
    for (const key of cleaned) {
      const row = await db
        .prepare(
          'SELECT 1 AS found FROM moderation_hidden_names WHERE ring_key = ?1 OR name = ?1 LIMIT 1',
        )
        .bind(key)
        .first<{ found: number }>();
      if (row) return true;
    }
    return false;
  } catch (err) {
    if (isMissingHiddenTableError(err)) return false;
    throw err;
  }
}

/** Loads all hidden `ring_key` entries for public list/directory filtering. */
export async function loadHiddenRingKeys(db: D1Database | null | undefined): Promise<Set<string>> {
  if (!db) return new Set();
  try {
    const res = await db
      .prepare('SELECT ring_key FROM moderation_hidden_names WHERE name = ring_key')
      .all<{ ring_key: string }>();
    return new Set((res.results ?? []).map((r) => r.ring_key));
  } catch (err) {
    if (isMissingHiddenTableError(err)) return new Set();
    throw err;
  }
}
