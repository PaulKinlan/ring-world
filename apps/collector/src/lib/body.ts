const UTF8_DECODER = new TextDecoder();

/** Thrown when a request body is larger than the limit. */
export class TooLarge extends Error {}

/** Safely parses `request.url`, returning `null` instead of throwing on malformed URLs. */
export function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

/**
 * Reads a request body as raw bytes, failing fast once it passes `limit` bytes, whatever
 * Content-Length claims.
 */
export async function readLimitedBytes(request: Request, limit: number): Promise<Uint8Array> {
  if (!request) return new Uint8Array(0);
  if (!Number.isFinite(limit) || limit < 0) throw new TooLarge();
  const safeLimit = limit;
  const declared = Number(request.headers?.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > safeLimit) {
    await request.body?.cancel().catch(() => {});
    throw new TooLarge();
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value) continue;
      size += value.byteLength;
      if (size > safeLimit) {
        await reader.cancel().catch(() => {});
        throw new TooLarge();
      }
      chunks.push(value);
    }
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  if (chunks.length === 1) return chunks[0] as Uint8Array;
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}

/**
 * Reads a request body as text, failing fast once it passes `limit` bytes, whatever
 * Content-Length claims.
 */
export async function readLimited(request: Request, limit: number): Promise<string> {
  if (!request) return '';
  const all = await readLimitedBytes(request, limit);
  return all.byteLength === 0 ? '' : UTF8_DECODER.decode(all);
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function methodNotAllowed(allow = 'GET, HEAD'): Response {
  return new Response(JSON.stringify({ error: 'method not allowed' }), {
    status: 405,
    headers: {
      Allow: allow,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function noContent(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
