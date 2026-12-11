// Helpers for normalizing, bounding, and summarizing `window.crashReport` Reporting API tags
// and extended `long-animation-frame` (LoAF) style/forcedStyle/script attribution (#4796).
import { scrubJsonValue, scrubText, stripControlChars } from './privacy.ts';

export const MAX_CRASH_REPORT_TAGS = 32;
export const MAX_CRASH_TAG_KEY_CHARS = 64;
export const MAX_CRASH_TAG_VALUE_CHARS = 128;
export const MAX_LOAF_SCRIPTS = 8;

const CRASH_TAG_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export type CrashReportTagValue = string | number | boolean;
export type CrashReportTagMap = Record<string, CrashReportTagValue>;

export interface NormalizedLoafScript {
  readonly src: string | null;
  readonly invoker: string | null;
  readonly ms: number;
  readonly forcedStyleDuration: number | null;
}

export interface NormalizedLoafDetails {
  readonly ms: number;
  readonly styleDuration: number | null;
  readonly forcedStyleDuration: number | null;
  readonly blockingDuration: number | null;
  readonly scriptSource: string | null;
  readonly invoker: string | null;
  readonly scripts: readonly NormalizedLoafScript[];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNonNeg(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function cleanScalarTag(v: unknown): CrashReportTagValue | null {
  if (typeof v === 'string') {
    const clean = scrubText(stripControlChars(v).trim(), MAX_CRASH_TAG_VALUE_CHARS);
    return clean.length > 0 ? clean : null;
  }
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : null;
  }
  if (typeof v === 'boolean') {
    return v;
  }
  return null;
}

function cleanLoafText(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const clean = scrubText(stripControlChars(v).trim(), maxLen);
  return clean.length > 0 ? clean : null;
}

/**
 * Extracts bounded, prototype-safe `window.crashReport` key-value tags from a Reporting API
 * body (`body.crash_report_api` or `body.crash_report`, supporting both object and JSON-string forms).
 */
export function extractCrashReportTags(body: unknown): CrashReportTagMap | null {
  if (!isPlainRecord(body)) return null;
  let rawMap: unknown = Object.hasOwn(body, 'crash_report_api')
    ? body.crash_report_api
    : Object.hasOwn(body, 'crash_report')
      ? body.crash_report
      : undefined;

  if (typeof rawMap === 'string') {
    const trimmed = rawMap.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
      rawMap = JSON.parse(trimmed) as unknown;
    } catch {
      return null;
    }
  }
  if (!isPlainRecord(rawMap)) return null;

  const out: CrashReportTagMap = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    if (count >= MAX_CRASH_REPORT_TAGS) break;
    const key = stripControlChars(rawKey).trim();
    if (!key || FORBIDDEN_KEYS.has(key) || !CRASH_TAG_KEY_RE.test(key)) continue;
    const scalar = cleanScalarTag(rawVal);
    if (scalar === null) continue;
    out[key] = scalar;
    count++;
  }
  return count > 0 ? out : null;
}

/**
 * Scrubs a Reporting API `body`, normalizing stringified or object `crash_report_api` /
 * `crash_report` maps and preserving low-cardinality crash tags if an oversized stack exceeds `maxBytes`.
 */
export async function scrubCrashReportBody(
  body: Record<string, unknown> | null,
  maxBytes: number,
): Promise<string> {
  if (!body) return '{}';
  const utf8 = new TextEncoder();
  const normalizedTags = extractCrashReportTags(body);
  let scrubbed: unknown;
  try {
    scrubbed = await scrubJsonValue(body);
  } catch {
    return normalizedTags
      ? JSON.stringify({ crash_report_api: normalizedTags, truncated: true })
      : JSON.stringify({ truncated: true });
  }

  if (isPlainRecord(scrubbed) && normalizedTags) {
    if (Object.hasOwn(scrubbed, 'crash_report_api')) {
      scrubbed.crash_report_api = normalizedTags;
    } else if (Object.hasOwn(scrubbed, 'crash_report')) {
      scrubbed.crash_report = normalizedTags;
    }
  }

  let text: string | undefined;
  try {
    text = JSON.stringify(scrubbed);
  } catch {
    return JSON.stringify({ truncated: true });
  }
  if (text === undefined) return '{}';
  if (utf8.encode(text).byteLength <= maxBytes) return text;

  // Preserve essential crash summary & window.crashReport tags when a giant stack overflows maxBytes.
  if (isPlainRecord(scrubbed)) {
    const compact: Record<string, unknown> = {};
    if (Object.hasOwn(scrubbed, 'reason') && typeof scrubbed.reason === 'string') {
      compact.reason = scrubText(scrubbed.reason, 128);
    }
    if (Object.hasOwn(scrubbed, 'is_top_level')) {
      compact.is_top_level = scrubbed.is_top_level;
    }
    if (Object.hasOwn(scrubbed, 'page_visibility')) {
      compact.page_visibility = scrubbed.page_visibility;
    }
    if (normalizedTags) {
      compact.crash_report_api = normalizedTags;
    }
    if (Object.keys(compact).length > 0) {
      compact.truncated = true;
      const compactText = JSON.stringify(compact);
      if (utf8.encode(compactText).byteLength <= maxBytes) {
        return compactText;
      }
    }
  }
  return JSON.stringify({ truncated: true });
}

/** Extracts normalized extended LoAF durations and script attribution from `events.data_json`. */
export function extractLoafDetails(data: unknown): NormalizedLoafDetails {
  const obj = isPlainRecord(data) ? data : {};
  const ms = finiteNonNeg(obj.ms) ?? 0;
  const styleDuration = finiteNonNeg(obj.styleDuration);
  const forcedStyleDuration = finiteNonNeg(obj.forcedStyleDuration);
  const blockingDuration = finiteNonNeg(obj.blockingDuration ?? obj.block);

  const scripts: NormalizedLoafScript[] = [];
  if (Array.isArray(obj.scripts)) {
    for (let i = 0; i < obj.scripts.length && scripts.length < MAX_LOAF_SCRIPTS; i++) {
      const s = obj.scripts[i];
      if (!isPlainRecord(s)) continue;
      const src = cleanLoafText(s.src ?? s.scriptSource ?? s.sourceURL, 256);
      const invoker = cleanLoafText(s.invoker ?? s.invokerType, 128);
      const sMs = finiteNonNeg(s.ms ?? s.duration) ?? 0;
      const sForced = finiteNonNeg(s.forcedStyleDuration);
      if (!src && !invoker && sMs === 0 && sForced === null) continue;
      scripts.push({ src, invoker, ms: sMs, forcedStyleDuration: sForced });
    }
  }

  const top = scripts[0];
  const scriptSource = cleanLoafText(obj.scriptSource ?? obj.src, 256) ?? top?.src ?? null;
  const invoker = cleanLoafText(obj.invoker, 128) ?? top?.invoker ?? null;

  return {
    ms,
    styleDuration,
    forcedStyleDuration,
    blockingDuration,
    scriptSource,
    invoker,
    scripts,
  };
}

/** Trims excessive LoAF scripts arrays when serialized `loaf` data exceeds `maxBytes`. */
export function compactOversizedLoafEvent(scrubbed: unknown, maxBytes: number): unknown {
  if (!isPlainRecord(scrubbed)) return scrubbed;
  const out: Record<string, unknown> = {
    ...(Object.hasOwn(scrubbed, 'start') ? { start: scrubbed.start } : {}),
    ...(Object.hasOwn(scrubbed, 'ms') ? { ms: scrubbed.ms } : {}),
    ...(Object.hasOwn(scrubbed, 'block') ? { block: scrubbed.block } : {}),
    ...(Object.hasOwn(scrubbed, 'styleDuration') ? { styleDuration: scrubbed.styleDuration } : {}),
    ...(Object.hasOwn(scrubbed, 'forcedStyleDuration')
      ? { forcedStyleDuration: scrubbed.forcedStyleDuration }
      : {}),
    ...(Object.hasOwn(scrubbed, 'scriptSource') ? { scriptSource: scrubbed.scriptSource } : {}),
    ...(Object.hasOwn(scrubbed, 'invoker') ? { invoker: scrubbed.invoker } : {}),
  };
  const details = extractLoafDetails(scrubbed);
  if (details.scripts.length > 0) {
    out.scripts = details.scripts.slice(0, 4);
  }
  out.truncated = true;
  const json = JSON.stringify(out);
  return new TextEncoder().encode(json).byteLength <= maxBytes
    ? out
    : {
        ...(Object.hasOwn(out, 'ms') ? { ms: out.ms } : {}),
        ...(Object.hasOwn(out, 'styleDuration') ? { styleDuration: out.styleDuration } : {}),
        ...(Object.hasOwn(out, 'forcedStyleDuration')
          ? { forcedStyleDuration: out.forcedStyleDuration }
          : {}),
        truncated: true,
      };
}
