// Batches for the collector: at most OBS_MAX_BATCH_BYTES of JSON each (plan section 10).
import { OBS_MAX_BATCH_BYTES, type ObsBatch, type ObsContext, type ObsRecord } from '@arcward/core';

/** UTF-8 length of a string without allocating a buffer. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        n += 4;
        i++;
      } else {
        n += 3;
      }
    } else n += 3;
  }
  return n;
}

/** Slices `s` to at most `max` UTF-16 code units without splitting a surrogate pair. */
function sliceSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const end =
    max > 0 && s.charCodeAt(max - 1) >= 0xd800 && s.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return s.slice(0, end);
}

/** A record too big for any batch on its own loses its bulk rather than being lost. */
function shrink(r: ObsRecord): ObsRecord {
  if (r.k === 'error') {
    const msg = sliceSafe(typeof r.msg === 'string' ? r.msg : String(r.msg ?? ''), 500);
    const out: ObsRecord = { k: 'error', th: r.th, t: r.t, msg };
    if (typeof r.stack === 'string' && r.stack.length > 0) out.stack = sliceSafe(r.stack, 4000);
    if (typeof r.src === 'string' && r.src.length > 0) out.src = sliceSafe(r.src, 500);
    out.d = { truncated: true };
    return out;
  }
  if (r.k === 'event') {
    const n = sliceSafe(typeof r.n === 'string' ? r.n : String(r.n ?? ''), 200);
    return { k: 'event', n, th: r.th, t: r.t, d: { truncated: true } };
  }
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

export interface NextBatchResult {
  /** First ObsBatch JSON body of at most `maxBytes`, or undefined if none fit. */
  body: string | undefined;
  /** Number of leading input records consumed (emitted in `body` or dropped before the cut). */
  consumed: number;
  /** Records dropped within the consumed prefix. */
  dropped: number;
}

function batchEnvelope(ctx: ObsContext): { head: string; tail: string; base: number } {
  const head = `{"v":1,"ctx":${safeJson(ctx) ?? '{}'},"records":[`;
  const tail = ']}';
  return { head, tail, base: utf8Length(head) + utf8Length(tail) };
}

function fitRecord(
  rec: ObsRecord,
  base: number,
  maxBytes: number,
): { json: string; len: number } | undefined {
  // A record whose data cannot be serialised (cycles) or is too big loses its data.
  let json = safeJson(rec);
  let len = json === undefined ? Number.POSITIVE_INFINITY : utf8Length(json);
  if (json === undefined || base + len > maxBytes) {
    json = safeJson(shrink(rec));
    len = json === undefined ? Number.POSITIVE_INFINITY : utf8Length(json);
    if (json === undefined || base + len > maxBytes) return undefined;
  }
  return { json, len };
}

/** Builds only the first ObsBatch JSON body from the front of `records`. */
export function takeNextBatch(
  ctx: ObsContext,
  records: readonly ObsRecord[],
  maxBytes: number = OBS_MAX_BATCH_BYTES,
): NextBatchResult {
  if (!Array.isArray(records)) {
    return { body: undefined, consumed: 0, dropped: 0 };
  }
  const { head, tail, base } = batchEnvelope(ctx);
  if (!(base < maxBytes)) {
    return { body: undefined, consumed: records.length, dropped: records.length };
  }
  const parts: string[] = [];
  let size = base;
  let dropped = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || typeof rec !== 'object') {
      dropped++;
      continue;
    }
    const fitted = fitRecord(rec, base, maxBytes);
    if (!fitted) {
      dropped++;
      continue;
    }
    const sep = parts.length > 0 ? 1 : 0;
    if (size + sep + fitted.len > maxBytes) {
      return { body: head + parts.join(',') + tail, consumed: i, dropped };
    }
    size += sep + fitted.len;
    parts.push(fitted.json);
  }
  return {
    body: parts.length > 0 ? head + parts.join(',') + tail : undefined,
    consumed: records.length,
    dropped,
  };
}

/** Splits records into ObsBatch JSON bodies of at most `maxBytes` each, in order. */
export function splitBatches(
  ctx: ObsContext,
  records: readonly ObsRecord[],
  maxBytes: number = OBS_MAX_BATCH_BYTES,
): SplitResult {
  if (!Array.isArray(records)) {
    return { bodies: [], covers: [], dropped: 0 };
  }
  const { head, tail, base } = batchEnvelope(ctx);
  if (!(base < maxBytes)) {
    return { bodies: [], covers: [], dropped: records.length };
  }
  const bodies: string[] = [];
  const covers: number[] = [];
  let dropped = 0;
  let parts: string[] = [];
  let size = base;
  let consumed = 0;
  let lastCut = 0;
  for (const rec of records) {
    consumed++;
    if (!rec || typeof rec !== 'object') {
      dropped++;
      continue;
    }
    const fitted = fitRecord(rec, base, maxBytes);
    if (!fitted) {
      dropped++;
      continue;
    }
    const sep = parts.length > 0 ? 1 : 0;
    if (size + sep + fitted.len > maxBytes) {
      bodies.push(head + parts.join(',') + tail);
      covers.push(consumed - 1 - lastCut);
      lastCut = consumed - 1;
      parts = [];
      size = base;
    }
    size += (parts.length > 0 ? 1 : 0) + fitted.len;
    parts.push(fitted.json);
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
