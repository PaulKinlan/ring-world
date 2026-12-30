import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env, R2Bucket } from '../env.ts';
import { json, methodNotAllowed, noContent, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { validBlueprint } from './validate.ts';

const base = '/_/blueprints';
const maxFiles = 100;
const maxBytes = 64 * 1024;
const owners = new RateLimiter(20, 1);
const ips = new RateLimiter(80, 4);
type Bucket = R2Bucket & { delete(key: string): Promise<void> };
type FileRow = { object_key: string };
type Metadata = { id: string; tags: string; partCount: number; updatedAt: number };
const missing = () => json({ error: 'not found' }, 404);
const unavailable = () => json({ error: 'library unavailable' }, 503);

export function isBlueprintPath(pathname: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

async function list(db: D1Database, owner: string) {
  const rows = await db
    .prepare(`SELECT id, tags, part_count AS partCount, updated_at AS updatedAt
    FROM blueprints WHERE owner = ? ORDER BY updated_at DESC, id`)
    .bind(owner)
    .all<Metadata>();
  return json({ blueprints: rows.results.map((row) => ({ ...row, tags: JSON.parse(row.tags) })) });
}

async function put(request: Request, db: D1Database, bucket: Bucket, owner: string, id: string) {
  let value: unknown;
  try {
    value = JSON.parse(await readLimited(request, maxBytes));
  } catch (error) {
    return json({ error: 'invalid body' }, error instanceof TooLarge ? 413 : 400);
  }
  if (!validBlueprint(value)) return json({ error: 'invalid blueprint' }, 400);
  const file = JSON.stringify(value);
  if (new TextEncoder().encode(file).byteLength > maxBytes)
    return json({ error: 'file too large' }, 413);

  // Never mutate a published object. D1 batch serializes the previous-key lookup,
  // quota check and pointer swap, even for concurrent replacements of the same id.
  const key = `blueprints/${crypto.randomUUID()}`;
  await bucket.put(key, file);
  const lookup = db
    .prepare('SELECT object_key FROM blueprints WHERE owner = ? AND id = ?')
    .bind(owner, id);
  const [prior, saved] = await db
    .batch<FileRow>([
      lookup,
      db
        .prepare(`INSERT INTO blueprints (owner, id, object_key, tags, part_count, updated_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM blueprints WHERE owner = ? AND id <> ?) < ?
      ON CONFLICT(owner, id) DO UPDATE SET object_key = excluded.object_key,
        tags = excluded.tags, part_count = excluded.part_count, updated_at = excluded.updated_at
      RETURNING object_key`)
        .bind(
          owner,
          id,
          key,
          JSON.stringify(value.tags ?? []),
          value.parts.length,
          Date.now(),
          owner,
          id,
          maxFiles,
        ),
    ])
    .catch(() => []);
  if (!saved?.success) {
    // A failed response need not mean rollback. Only reclaim if D1 can confirm
    // this version isn't live; leave it private if the database is unavailable.
    const current = await lookup.first<FileRow>();
    if (current?.object_key !== key) await bucket.delete(key);
    return unavailable();
  }
  if (!saved.results.length) {
    await bucket.delete(key);
    return json({ error: 'library full' }, 409);
  }
  const old = prior?.results[0];
  if (old) await bucket.delete(old.object_key);
  return noContent();
}

export async function handleBlueprints(
  request: Request,
  env: Env & { BLUEPRINTS_BUCKET?: Bucket },
): Promise<Response> {
  const url = new URL(request.url);
  const flags = new Set(url.searchParams.getAll('flags').join(',').split(','));
  if (!['sidekick', 'sidekick-build'].every((f) => flags.has(f) && !flags.has(`no-${f}`)))
    return missing();
  if (!isBlueprintPath(url.pathname)) return missing();
  const id = url.pathname.slice(base.length + 1);
  if (url.pathname !== base && !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return missing();
  const write = request.method !== 'GET';
  if (write && (!id || !['PUT', 'DELETE'].includes(request.method))) {
    return methodNotAllowed(id ? 'GET, PUT, DELETE' : 'GET');
  }
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) return json({ error: 'forbidden' }, 403);
  const identity = await resolveServerIdentity(request, env);
  if (!identity.ok) return json({ error: identity.code }, identity.status);
  if (identity.setCookie) return json({ error: 'identity required' }, 401);
  const owner = identity.playerId;
  const db = env.WORLD_DB ?? env.OBS_DB;
  const bucket = env.BLUEPRINTS_BUCKET;
  if (!bucket) return unavailable();
  try {
    if (!id) return await list(db, owner);
    if (write) {
      const now = Date.now();
      const ip = clientIpRateKey(request);
      const limit = await checkDualRateLimit({
        identityMemory: tokenBucketQuota(owners, owner, now),
        ipMemory: tokenBucketQuota(ips, ip, now),
        identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `blueprints:id:${owner}` },
        ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `blueprints:ip:${ip}` },
      });
      if (!limit.allowed) return json({ error: 'rate limited' }, 429);
      if (request.method === 'PUT') return await put(request, db, bucket, owner, id);
      const deleted = await db
        .prepare('DELETE FROM blueprints WHERE owner = ? AND id = ? RETURNING object_key')
        .bind(owner, id)
        .first<FileRow>();
      if (!deleted) return missing();
      await bucket.delete(deleted.object_key);
      return noContent();
    }
    const lookup = db
      .prepare('SELECT object_key FROM blueprints WHERE owner = ? AND id = ?')
      .bind(owner, id);
    const row = await lookup.first<FileRow>();
    if (!row) return missing();
    let object = await bucket.get(row.object_key);
    if (!object) {
      // Another device may have replaced or deleted this version after lookup.
      // Follow a changed pointer once, always under the same owner and id.
      const current = await lookup.first<FileRow>();
      if (!current) return missing();
      if (current.object_key === row.object_key) return unavailable();
      object = await bucket.get(current.object_key);
      if (!object) return unavailable();
    }
    return new Response(await object.arrayBuffer(), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return unavailable();
  }
}
