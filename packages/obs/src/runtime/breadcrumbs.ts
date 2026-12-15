import type { ObsRecord, ThreadId } from '@arcward/core';
import { scrubText, scrubUrl } from '../scrub.ts';
import { safeJson, utf8Length } from './batch.ts';

export const BREADCRUMB_CAPACITY = 25;
export const BREADCRUMB_MAX_ENTRY_CHARS = 120;
export const BREADCRUMB_MAX_BYTES = 1536;

const DEFAULT_MAX_DATA_BYTES = 4096;
const URL_IN_TEXT_RE = /\b(?:https?|wss?):\/\/[^\s"'<>]+/gi;

export const IGNORED_BREADCRUMB_EVENTS: ReadonlySet<string> = new Set(['obs.start', 'loaf']);

export interface Breadcrumb {
  readonly t: number;
  readonly th: ThreadId;
  readonly n: string;
  readonly d?: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function truncateSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max > 1 ? max - 1 : 0;
  if (end > 0) {
    const code = s.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return end > 0 ? `${s.slice(0, end)}…` : '';
}

function scrubField(raw: string, maxChars = BREADCRUMB_MAX_ENTRY_CHARS): string {
  const withoutUrls = raw.replace(URL_IN_TEXT_RE, (m) => scrubUrl(m));
  return truncateSafe(scrubText(withoutUrls), maxChars);
}

function formatDataSummary(data: Record<string, unknown> | undefined): string | undefined {
  if (!isPlainObject(data)) return undefined;
  const parts: string[] = [];
  let rawChars = 0;
  for (const [k, v] of Object.entries(data)) {
    if (k === 'replay' || v === undefined || typeof v === 'function' || typeof v === 'symbol') {
      continue;
    }
    const val =
      typeof v === 'string'
        ? v
        : typeof v === 'number' || typeof v === 'boolean'
          ? String(v)
          : safeJson(v);
    if (val === undefined) continue;
    const part = `${k}=${val}`;
    parts.push(part);
    rawChars += part.length;
    if (rawChars > BREADCRUMB_MAX_ENTRY_CHARS * 4) break;
  }
  if (parts.length === 0) return undefined;
  const scrubbed = scrubField(parts.join(', '), BREADCRUMB_MAX_ENTRY_CHARS);
  return scrubbed.length > 0 ? scrubbed : undefined;
}

export class BreadcrumbRing {
  private readonly capacity: number;
  private readonly buf: Array<Breadcrumb | undefined>;
  private start = 0;
  private len = 0;

  constructor(capacity = BREADCRUMB_CAPACITY) {
    this.capacity = Math.max(1, capacity | 0);
    this.buf = new Array<Breadcrumb | undefined>(this.capacity);
  }

  get size(): number {
    return this.len;
  }

  push(record: Extract<ObsRecord, { k: 'event' }>): void {
    if (!record || typeof record.n !== 'string' || record.n.length === 0) return;
    if (IGNORED_BREADCRUMB_EVENTS.has(record.n)) return;
    const n = scrubField(record.n);
    if (n.length === 0) return;
    const d = formatDataSummary(record.d);
    const t = Number.isFinite(record.t) ? record.t : 0;
    const entry: Breadcrumb = { t, th: record.th, n, ...(d === undefined ? {} : { d }) };
    if (this.len < this.capacity) {
      this.buf[(this.start + this.len) % this.capacity] = entry;
      this.len++;
      return;
    }
    this.buf[this.start] = entry;
    this.start = (this.start + 1) % this.capacity;
  }

  snapshot(maxBytes = BREADCRUMB_MAX_BYTES): Breadcrumb[] {
    if (this.len === 0 || maxBytes < 2) return [];
    const out: Breadcrumb[] = [];
    let totalBytes = 2;
    for (let i = this.len - 1; i >= 0; i--) {
      const entry = this.buf[(this.start + i) % this.capacity];
      if (!entry) continue;
      const json = safeJson(entry);
      if (json === undefined) continue;
      const sep = out.length > 0 ? 1 : 0;
      const entryBytes = utf8Length(json);
      if (totalBytes + sep + entryBytes > maxBytes) break;
      totalBytes += sep + entryBytes;
      out.push(entry);
    }
    out.reverse();
    return out;
  }

  clear(): void {
    this.buf.fill(undefined);
    this.start = 0;
    this.len = 0;
  }
}

export function attachBreadcrumbsToErrorData(
  existingData: Record<string, unknown> | undefined,
  ring: BreadcrumbRing,
  maxTotalBytes = DEFAULT_MAX_DATA_BYTES,
): Record<string, unknown> | undefined {
  if (ring.size === 0) return existingData;
  if (existingData !== undefined && !isPlainObject(existingData)) return existingData;
  if (existingData && Object.hasOwn(existingData, 'breadcrumbs')) return existingData;
  const baseJson = safeJson(existingData ?? {});
  if (baseJson === undefined) return existingData;
  const baseBytes = utf8Length(baseJson);
  const overhead = baseBytes === 2 ? 14 : 15;
  const budget = Math.min(BREADCRUMB_MAX_BYTES, maxTotalBytes - baseBytes - overhead);
  if (budget < 2) return existingData;
  const crumbs = ring.snapshot(budget);
  while (crumbs.length > 0) {
    const nextData: Record<string, unknown> = existingData
      ? { ...existingData, breadcrumbs: crumbs }
      : { breadcrumbs: crumbs };
    const encoded = safeJson(nextData);
    if (encoded !== undefined && utf8Length(encoded) <= maxTotalBytes) {
      return nextData;
    }
    crumbs.shift();
  }
  return existingData;
}
