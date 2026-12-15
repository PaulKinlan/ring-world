/** Returns Cloudflare's POP cache (`caches.default`) when available, or `null` in Node tests. */
export function getEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: CacheStorage & { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

/** Deterministic 64-bit dual-FNV-1a hex digest for HTTP weak ETags (zero WebCrypto overhead). */
export function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x84222325;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code + i) & 0xff;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function stripWeakPrefix(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2).trim() : trimmed;
}

/** RFC 9110 weak ETag comparison for `If-None-Match` (`*` or comma-separated entity-tags). */
export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;
  const target = stripWeakPrefix(etag);
  for (const part of trimmed.split(',')) {
    if (stripWeakPrefix(part) === target) return true;
  }
  return false;
}

/** Matches a POP cache entry for `GET`/`HEAD`, returning `304` on matching `If-None-Match`. */
export async function matchEdgeCacheResponse(
  cache: Cache | null,
  cacheKey: Request | null,
  request: Request,
  buildNotModifiedHeaders?: (etag: string, hit: Response) => HeadersInit,
): Promise<Response | null> {
  if (!cache || !cacheKey) return null;
  try {
    const hit = await cache.match(cacheKey);
    if (!hit) return null;
    if (buildNotModifiedHeaders) {
      const hitEtag = hit.headers.get('ETag');
      if (hitEtag && matchesEtag(request.headers.get('If-None-Match'), hitEtag)) {
        void hit.body?.cancel().catch(() => {});
        return new Response(null, { status: 304, headers: buildNotModifiedHeaders(hitEtag, hit) });
      }
    }
    if (request.method === 'HEAD') {
      void hit.body?.cancel().catch(() => {});
      return new Response(null, {
        status: hit.status,
        statusText: hit.statusText,
        headers: hit.headers,
      });
    }
    return hit;
  } catch {
    return null;
  }
}

/** Writes a `GET` response to Cloudflare's POP cache, ignoring test/quota errors. */
export async function putEdgeCacheResponse(
  cache: Cache | null,
  cacheKey: Request | null,
  response: Response,
): Promise<void> {
  if (!cache || !cacheKey) return;
  try {
    await cache.put(cacheKey, response);
  } catch {
    // Ignore cache write errors in tests or quota-constrained environments.
  }
}

export interface JsonEdgeCacheOptions {
  readonly cache: Cache | null;
  readonly cacheKey: Request | null;
  readonly cacheControl: string;
  readonly etagSeed: string;
  readonly bodyJson: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** Caches a JSON `200` in Cloudflare POP cache and responds with `200`, `HEAD`, or `304` (`ETag`). */
export async function respondJsonWithEdgeCache(
  request: Request,
  opts: JsonEdgeCacheOptions,
): Promise<Response> {
  const etag = `W/"${opts.etagSeed}"`;
  const baseHeaders = { 'Cache-Control': opts.cacheControl, ETag: etag, ...opts.headers };
  const fullHeaders = { 'Content-Type': 'application/json; charset=utf-8', ...baseHeaders };
  const isNotModified = matchesEtag(request.headers.get('If-None-Match'), etag);
  const isHead = request.method === 'HEAD';
  if (isNotModified || isHead) {
    await putEdgeCacheResponse(
      opts.cache,
      opts.cacheKey,
      new Response(opts.bodyJson, { status: 200, headers: fullHeaders }),
    );
    return isNotModified
      ? new Response(null, { status: 304, headers: baseHeaders })
      : new Response(null, { status: 200, headers: fullHeaders });
  }
  const res200 = new Response(opts.bodyJson, { status: 200, headers: fullHeaders });
  await putEdgeCacheResponse(opts.cache, opts.cacheKey, res200.clone());
  return res200;
}
