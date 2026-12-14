// Shared lookup & masking helpers for moderator-hidden typed ring names (`moderation_hidden_names`, #5914, #5929).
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

function stripCardTitleQuery(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '/_/og/card.png') parsed.searchParams.delete('v');
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

export interface MaskableOgMeta {
  readonly title: string;
  readonly canonicalUrl: string;
  readonly imageUrl: string;
  readonly fallbackImageUrl: string;
  readonly verifiedName: string | null;
}

/**
 * Masks a moderator-hidden ring name (`moderation_hidden_names`, #5929) from OG/Twitter preview
 * metadata while preserving habitat geometry, lighting descriptors, and safe image fallback.
 */
export function maskHiddenOgMeta<T extends MaskableOgMeta>(meta: T): T {
  if (!meta.verifiedName) return meta;
  const prefix = `${meta.verifiedName} — `;
  const title = meta.title.startsWith(prefix) ? meta.title.slice(prefix.length) : meta.title;
  let canonicalUrl = meta.canonicalUrl;
  try {
    const parsed = new URL(meta.canonicalUrl);
    if (parsed.pathname.startsWith('/r/') || parsed.pathname.startsWith('/w/')) {
      canonicalUrl = `${parsed.origin}/`;
    }
  } catch {
    canonicalUrl = 'https://arcward.app/';
  }
  return {
    ...meta,
    title,
    canonicalUrl,
    imageUrl: stripCardTitleQuery(meta.imageUrl),
    fallbackImageUrl: stripCardTitleQuery(meta.fallbackImageUrl),
    verifiedName: null,
  };
}

export interface MaskableDayAtlasDocument {
  readonly ring: {
    readonly name: string;
    readonly kind: string;
    readonly ringKey: string;
    readonly address: string;
  };
}

/** Masks a Ring of the Day gallery document when its ring name is in `moderation_hidden_names`. */
export async function maskHiddenDayAtlas<T extends MaskableDayAtlasDocument>(
  db: D1Database | null | undefined,
  date: string,
  document: T,
): Promise<{ readonly masked: boolean; readonly document: T }> {
  if (!(await isHiddenRingName(db, document.ring.ringKey, document.ring.name))) {
    return { masked: false, document };
  }
  return {
    masked: true,
    document: {
      ...document,
      ring: {
        ...document.ring,
        name: `Ring of ${date}`,
        address: `/day/${date}`,
      },
    },
  };
}
