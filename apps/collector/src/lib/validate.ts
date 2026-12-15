import type { ObsBatch, ObsContext, ObsRecord } from '@arcward/core';
import { hasControlChars, MAX_ADDRESS_LEN } from './privacy.ts';

/** At most this many records in one batch (a 64 KB batch of tiny records). */
export const MAX_RECORDS = 2000;
/**
 * A Worker invocation may write at most 250 Analytics Engine data points. In production
 * `hist` and `count` records past this many in one batch are stored in D1 instead, so no
 * record is lost.
 */
export const MAX_ANALYTICS_RECORDS = 250;
const MAX_NAME = 128;
const MAX_CTX = 256;
const MAX_ERROR_MSG = 16_384;
const MAX_ERROR_STACK = 32_768;
const MAX_ERROR_SRC = 4096;
const MAX_REPORT_URL = 4096;
const MAX_REPORT_UA = 1024;

export type Check<T> = { ok: true; value: T } | { ok: false; error: string };

const THREAD = /^(main|render|sim|audio|gen\d{1,3})$/;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !v.includes('\0');
}
function cleanToken(v: unknown, max: number): v is string {
  // `hasControlChars` rejects all bytes `< 0x20` (including `\0`) and `0x7f` in a single scan.
  return typeof v === 'string' && v.length <= max && !hasControlChars(v);
}
function isNonBlank(s: string): boolean {
  if (s.length === 0) return false;
  const c = s.charCodeAt(0);
  // Restrict fast path to printable ASCII so non-ASCII Unicode whitespace (\u00a0, \u3000, \ufeff) falls through to trim().
  return (c > 0x20 && c < 0x7f) || s.trim().length > 0;
}
function isValidThread(th: unknown): th is string {
  if (th === 'main' || th === 'render' || th === 'sim' || th === 'audio') return true;
  return typeof th === 'string' && th.length <= 16 && THREAD.test(th);
}
function num(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function nonNegNum(v: unknown): v is number {
  return num(v) && v >= 0;
}

/** Checks that `data` is an `ObsBatch` (core `obs.ts`) within the collector's limits. */
export function checkBatch(data: unknown): Check<ObsBatch> {
  if (!isObj(data)) return { ok: false, error: 'batch is not an object' };
  if (own(data, 'v') !== 1) return { ok: false, error: 'unsupported batch version' };
  const ctx = own(data, 'ctx');
  if (!isObj(ctx)) return { ok: false, error: 'ctx missing' };
  if (!cleanToken(own(ctx, 'build'), MAX_CTX)) return { ok: false, error: 'ctx.build invalid' };
  if (!cleanToken(own(ctx, 'gen'), MAX_CTX)) return { ok: false, error: 'ctx.gen invalid' };
  if (!cleanToken(own(ctx, 'gpu'), MAX_CTX)) return { ok: false, error: 'ctx.gpu invalid' };
  const session = own(ctx, 'session');
  if (!cleanToken(session, MAX_CTX)) return { ok: false, error: 'ctx.session invalid' };
  const address = own(ctx, 'address');
  if (!cleanToken(address, MAX_ADDRESS_LEN)) {
    return { ok: false, error: 'ctx.address invalid' };
  }
  const quality = own(ctx, 'quality');
  if (quality !== 'low' && quality !== 'high') {
    return { ok: false, error: 'ctx.quality invalid' };
  }
  if (!isNonBlank(session)) {
    return { ok: false, error: 'ctx.session empty' };
  }
  const records = own(data, 'records');
  if (!Array.isArray(records)) return { ok: false, error: 'records missing' };
  if (records.length > MAX_RECORDS) return { ok: false, error: 'too many records' };
  for (let i = 0; i < records.length; i++) {
    const error = checkRecord(records[i]);
    if (error) return { ok: false, error: `records[${i}]: ${error}` };
  }
  return { ok: true, value: data as unknown as ObsBatch };
}

function checkRecord(r: unknown): string | null {
  if (!isObj(r)) return 'not an object';
  if (!isValidThread(own(r, 'th'))) return 'th invalid';
  const kind = own(r, 'k');
  switch (kind) {
    case 'span': {
      const name = own(r, 'n');
      if (!cleanToken(name, MAX_NAME) || !isNonBlank(name)) return 'n invalid';
      return num(own(r, 't0')) && nonNegNum(own(r, 'd')) ? null : 't0 or d invalid';
    }
    case 'hist': {
      const name = own(r, 'n');
      if (!cleanToken(name, MAX_NAME) || !isNonBlank(name)) return 'n invalid';
      if (!num(own(r, 't'))) return 't invalid';
      const count = own(r, 'count');
      if (!nonNegNum(count) || !Number.isSafeInteger(count)) return 'count invalid';
      if (!nonNegNum(own(r, 'p50'))) return 'p50 invalid';
      if (!nonNegNum(own(r, 'p95'))) return 'p95 invalid';
      if (!nonNegNum(own(r, 'p99'))) return 'p99 invalid';
      if (!nonNegNum(own(r, 'max'))) return 'max invalid';
      return null;
    }
    case 'count': {
      const name = own(r, 'n');
      if (!cleanToken(name, MAX_NAME) || !isNonBlank(name)) return 'n invalid';
      return num(own(r, 't')) && num(own(r, 'v')) ? null : 't or v invalid';
    }
    case 'event': {
      const name = own(r, 'n');
      if (!cleanToken(name, MAX_NAME) || !isNonBlank(name)) return 'n invalid';
      if (!num(own(r, 't'))) return 't invalid';
      const d = own(r, 'd');
      return d === undefined || isObj(d) ? null : 'd invalid';
    }
    case 'error': {
      if (!num(own(r, 't'))) return 't invalid';
      if (!str(own(r, 'msg'), MAX_ERROR_MSG)) return 'msg invalid';
      const stack = own(r, 'stack');
      if (stack !== undefined && !str(stack, MAX_ERROR_STACK)) return 'stack invalid';
      const src = own(r, 'src');
      if (src !== undefined && !str(src, MAX_ERROR_SRC)) return 'src invalid';
      const d = own(r, 'd');
      return d === undefined || isObj(d) ? null : 'd invalid';
    }
    default:
      return 'unknown kind';
  }
}

/** One Reporting API report as delivered to a `Reporting-Endpoints` endpoint. */
export interface BrowserReport {
  type: string;
  url: string;
  age?: number;
  user_agent?: string;
  body: Record<string, unknown> | null;
}

/** Checks an `application/reports+json` delivery: an array of reports. */
export function checkReports(data: unknown): Check<BrowserReport[]> {
  if (!Array.isArray(data)) return { ok: false, error: 'reports delivery is not an array' };
  if (data.length > 100) return { ok: false, error: 'too many reports' };
  for (let i = 0; i < data.length; i++) {
    const r = data[i] as unknown;
    if (!isObj(r)) return { ok: false, error: `reports[${i}] is not an object` };
    const type = own(r, 'type');
    if (!str(type, 64) || type.trim().length === 0 || hasControlChars(type)) {
      return { ok: false, error: `reports[${i}].type` };
    }
    const url = own(r, 'url');
    if (!str(url, MAX_REPORT_URL) || hasControlChars(url)) {
      return { ok: false, error: `reports[${i}].url` };
    }
    const ua = own(r, 'user_agent');
    if (ua !== undefined && (!str(ua, MAX_REPORT_UA) || hasControlChars(ua))) {
      return { ok: false, error: `reports[${i}].user_agent` };
    }
    const age = own(r, 'age');
    if (age !== undefined && !nonNegNum(age)) {
      return { ok: false, error: `reports[${i}].age` };
    }
    const body = own(r, 'body');
    if (body !== null && body !== undefined && !isObj(body)) {
      return { ok: false, error: `reports[${i}].body` };
    }
  }
  return { ok: true, value: data as BrowserReport[] };
}

export type { ObsContext, ObsRecord };
