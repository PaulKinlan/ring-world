/** Thrown when a request body is larger than the limit. */
export class TooLarge extends Error {}

/**
 * Reads a request body as text, failing fast once it passes `limit` bytes, whatever
 * Content-Length claims.
 */
export async function readLimited(request: Request, limit: number): Promise<string> {
  if (!request) return '';
  if (!Number.isFinite(limit) || limit < 0) throw new TooLarge();
  const safeLimit = limit;
  const declared = Number(request.headers?.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > safeLimit) {
    await request.body?.cancel().catch(() => {});
    throw new TooLarge();
  }
  if (!request.body) return '';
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
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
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
