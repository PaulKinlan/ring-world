// Batches for the collector: at most OBS_MAX_BATCH_BYTES of JSON each (plan section 10).
import { OBS_MAX_BATCH_BYTES, type ObsBatch, type ObsContext, type ObsRecord } from '@arcward/core';

/** UTF-8 length of a string without allocating a buffer. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** A record too big for any batch on its own loses its bulk rather than being lost. */
function shrink(r: ObsRecord): ObsRecord {
  if (r.k === 'error') {
    const out: ObsRecord = { k: 'error', th: r.th, t: r.t, msg: r.msg.slice(0, 500) };
    if (r.stack) out.stack = r.stack.slice(0, 4000);
    if (r.src) out.src = r.src;
    out.d = { truncated: true };
    return out;
  }
  if (r.k === 'event') return { k: 'event', n: r.n, th: r.th, t: r.t, d: { truncated: true } };
  return r;
}

/** JSON that never throws: bigints become strings, cycles and other failures give undefined. */
export function safeJson(v: unknown): string | undefined {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
  } catch {
    return undefined;
  }
}

export interface SplitResult {
  /** JSON bodies, each an ObsBatch of at most `maxBytes`. */
  bodies: string[];
  /** For each body, how many input records it covers (including dropped ones before it). */
  covers: number[];
  /** Records that could not fit even when shrunk. */
  dropped: number;
}

/** Splits records into ObsBatch JSON bodies of at most `maxBytes` each, in order. */
export function splitBatches(
  ctx: ObsContext,
  records: readonly ObsRecord[],
  maxBytes: number = OBS_MAX_BATCH_BYTES,
): SplitResult {
  const head = `{"v":1,"ctx":${safeJson(ctx) ?? '{}'},"records":[`;
  const tail = ']}';
  const base = utf8Length(head) + utf8Length(tail);
  const bodies: string[] = [];
  const covers: number[] = [];
  let dropped = 0;
  let parts: string[] = [];
  let size = base;
  let consumed = 0;
  let lastCut = 0;
  for (const rec of records) {
    consumed++;
    // A record whose data cannot be serialised (cycles) or is too big loses its data.
    let json = safeJson(rec);
    let len = json === undefined ? Number.POSITIVE_INFINITY : utf8Length(json);
    if (json === undefined || base + len > maxBytes) {
      json = safeJson(shrink(rec));
      len = json === undefined ? Number.POSITIVE_INFINITY : utf8Length(json);
      if (json === undefined || base + len > maxBytes) {
        dropped++;
        continue;
      }
    }
    const sep = parts.length > 0 ? 1 : 0;
    if (size + sep + len > maxBytes) {
      bodies.push(head + parts.join(',') + tail);
      covers.push(consumed - 1 - lastCut);
      lastCut = consumed - 1;
      parts = [];
      size = base;
    }
    size += (parts.length > 0 ? 1 : 0) + len;
    parts.push(json);
  }
  if (parts.length > 0) {
    bodies.push(head + parts.join(',') + tail);
    covers.push(consumed - lastCut);
  }
  return { bodies, covers, dropped };
}

/** Parses a body back; for tests and the dev tools. */
export function parseBatch(body: string): ObsBatch {
  return JSON.parse(body) as ObsBatch;
}
