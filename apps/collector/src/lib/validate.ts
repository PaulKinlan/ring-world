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

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !v.includes('\0');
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
  if (data.v !== 1) return { ok: false, error: 'unsupported batch version' };
  const ctx = data.ctx;
  if (!isObj(ctx)) return { ok: false, error: 'ctx missing' };
  for (const key of ['build', 'gen', 'gpu', 'session'] as const) {
    if (!str(ctx[key], MAX_CTX)) return { ok: false, error: `ctx.${key} invalid` };
  }
  if (!str(ctx.address, MAX_ADDRESS_LEN)) return { ok: false, error: 'ctx.address invalid' };
  if (ctx.quality !== 'low' && ctx.quality !== 'high') {
    return { ok: false, error: 'ctx.quality invalid' };
  }
  if ((ctx.session as string).length === 0) return { ok: false, error: 'ctx.session empty' };
  if (!Array.isArray(data.records)) return { ok: false, error: 'records missing' };
  if (data.records.length > MAX_RECORDS) return { ok: false, error: 'too many records' };
  for (let i = 0; i < data.records.length; i++) {
    const error = checkRecord(data.records[i]);
    if (error) return { ok: false, error: `records[${i}]: ${error}` };
  }
  return { ok: true, value: data as unknown as ObsBatch };
}

function checkRecord(r: unknown): string | null {
  if (!isObj(r)) return 'not an object';
  if (!str(r.th, 16) || !THREAD.test(r.th)) return 'th invalid';
  switch (r.k) {
    case 'span':
      if (!str(r.n, MAX_NAME)) return 'n invalid';
      return num(r.t0) && nonNegNum(r.d) ? null : 't0 or d invalid';
    case 'hist':
      if (!str(r.n, MAX_NAME)) return 'n invalid';
      if (!num(r.t)) return 't invalid';
      if (!nonNegNum(r.count) || !Number.isSafeInteger(r.count)) return 'count invalid';
      for (const f of ['p50', 'p95', 'p99', 'max'] as const) {
        if (!nonNegNum(r[f])) return `${f} invalid`;
      }
      return null;
    case 'count':
      if (!str(r.n, MAX_NAME)) return 'n invalid';
      return num(r.t) && num(r.v) ? null : 't or v invalid';
    case 'event':
      if (!str(r.n, MAX_NAME)) return 'n invalid';
      if (!num(r.t)) return 't invalid';
      return r.d === undefined || isObj(r.d) ? null : 'd invalid';
    case 'error':
      if (!num(r.t)) return 't invalid';
      if (!str(r.msg, MAX_ERROR_MSG)) return 'msg invalid';
      if (r.stack !== undefined && !str(r.stack, MAX_ERROR_STACK)) return 'stack invalid';
      if (r.src !== undefined && !str(r.src, MAX_ERROR_SRC)) return 'src invalid';
      return r.d === undefined || isObj(r.d) ? null : 'd invalid';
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
    if (!str(r.type, 64) || r.type.trim().length === 0 || hasControlChars(r.type)) {
      return { ok: false, error: `reports[${i}].type` };
    }
    if (!str(r.url, MAX_REPORT_URL)) return { ok: false, error: `reports[${i}].url` };
    if (r.user_agent !== undefined && !str(r.user_agent, MAX_REPORT_UA)) {
      return { ok: false, error: `reports[${i}].user_agent` };
    }
    if (r.age !== undefined && !nonNegNum(r.age)) {
      return { ok: false, error: `reports[${i}].age` };
    }
    if (r.body !== null && r.body !== undefined && !isObj(r.body)) {
      return { ok: false, error: `reports[${i}].body` };
    }
  }
  return { ok: true, value: data as BrowserReport[] };
}

export type { ObsContext, ObsRecord };
