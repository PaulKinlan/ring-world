// Browser-native DOM resource load and PerformanceResourceTiming HTTP >= 400 error hooks
// (Wave 36 Slice 2a, #5506). Never monkey-patches console.*, fetch, or XMLHttpRequest.
import { OBS_ENDPOINT, REPORTS_ENDPOINT } from '@arcward/core';
import { obs } from '../recorder.ts';
import { scrubText, scrubUrl } from '../scrub.ts';

/** Maximum resource load or HTTP error events emitted per minute per hook. */
export const RESOURCE_ERROR_EVENTS_PER_MIN = 20;

const WINDOW_MS = 60_000;
const MAX_SEEN_KEYS = 512;
const MAX_INITIATOR_CHARS = 32;
const RESOURCE_TAGS = new Set(['script', 'link', 'img', 'audio', 'video']);

interface ElementLike {
  tagName?: unknown;
  src?: unknown;
  href?: unknown;
  currentSrc?: unknown;
  getAttribute?: (name: string) => string | null;
}

function readNowMs(): number {
  try {
    const p = (globalThis as { performance?: { now?: () => number } }).performance;
    if (typeof p?.now === 'function') {
      const v = p.now();
      if (Number.isFinite(v)) return v;
    }
  } catch {
    // Fall back to Date.now() when performance.now() is restricted.
  }
  return Date.now();
}

function createWindowedDeduper(limit = RESOURCE_ERROR_EVENTS_PER_MIN): (key: string) => boolean {
  const seen = new Set<string>();
  let windowStart = Number.NEGATIVE_INFINITY;
  let windowCount = 0;
  return (key: string): boolean => {
    if (seen.has(key)) return false;
    const now = readNowMs();
    if (!Number.isFinite(windowStart) || now < windowStart || now - windowStart >= WINDOW_MS) {
      windowStart = now;
      windowCount = 0;
    }
    if (windowCount >= limit) return false;
    windowCount++;
    if (seen.size >= MAX_SEEN_KEYS) seen.clear();
    seen.add(key);
    return true;
  };
}

function isScriptErrorEvent(ev: Event): boolean {
  if (typeof ErrorEvent === 'function' && ev instanceof ErrorEvent) return true;
  const raw = ev as unknown as Record<string, unknown>;
  try {
    return raw.target === globalThis && ('error' in raw || 'lineno' in raw || 'message' in raw);
  } catch {
    return false;
  }
}

function readStrProp(el: ElementLike, key: 'src' | 'href' | 'currentSrc'): string {
  try {
    const val = el[key];
    return typeof val === 'string' ? val.trim() : '';
  } catch {
    return '';
  }
}

function readAttr(el: ElementLike, name: 'src' | 'href'): string {
  try {
    if (typeof el.getAttribute === 'function') {
      const val = el.getAttribute(name);
      return typeof val === 'string' ? val.trim() : '';
    }
  } catch {
    // Ignore DOM attribute getter errors on exotic elements.
  }
  return '';
}

function readTargetUrl(el: ElementLike, tag: string): string {
  if (tag === 'link') return readStrProp(el, 'href') || readAttr(el, 'href');
  return readStrProp(el, 'currentSrc') || readStrProp(el, 'src') || readAttr(el, 'src');
}

function scrubResourceUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return scrubUrl(`https://arcward.local${trimmed}`);
  }
  if (trimmed.startsWith('//')) {
    return scrubUrl(`https:${trimmed}`);
  }
  const hash = trimmed.indexOf('#');
  return scrubUrl(hash >= 0 ? trimmed.slice(0, hash) : trimmed);
}

function isTelemetryEndpointPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/{2,}/g, '/');
  return (
    normalized === OBS_ENDPOINT ||
    normalized.startsWith(`${OBS_ENDPOINT}/`) ||
    normalized === REPORTS_ENDPOINT ||
    normalized.startsWith(`${REPORTS_ENDPOINT}/`)
  );
}

function defaultReadOrigin(): string | null {
  try {
    const origin = (globalThis as { location?: { origin?: unknown } }).location?.origin;
    return typeof origin === 'string' && origin.length > 0 && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * Capture-phase DOM `error` listener handler for failed `<script>`, `<link>`, `<img>`,
 * `<audio>`, and `<video>` elements, ignoring JS `ErrorEvent` instances so script errors
 * are never double-counted.
 */
export function createResourceLoadErrorHandler(): (ev: Event) => void {
  const allow = createWindowedDeduper(RESOURCE_ERROR_EVENTS_PER_MIN);
  return (ev: Event): void => {
    if (!ev || typeof ev !== 'object' || isScriptErrorEvent(ev)) return;
    let rawTarget: unknown;
    try {
      rawTarget = (ev as { target?: unknown }).target;
    } catch {
      return;
    }
    if (!rawTarget || typeof rawTarget !== 'object') return;
    const el = rawTarget as ElementLike;
    const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
    if (!RESOURCE_TAGS.has(tag)) return;
    const rawUrl = readTargetUrl(el, tag);
    if (rawUrl.length === 0) return;
    const url = scrubResourceUrl(rawUrl);
    if (url.length === 0 || !allow(url)) return;
    obs.event('resource.load_error', { tag, url });
    obs.count('resource.load_error', 1);
  };
}

/**
 * Handler invoked inside `observePerformance`'s `resource` observer for same-origin
 * `PerformanceResourceTiming` entries with `responseStatus >= 400`, excluding `/_/obs`
 * and `/_/reports` to prevent recursive collector failure storms.
 */
export function createResourceHttpErrorHandler(
  readOrigin: () => string | null = defaultReadOrigin,
): (entry: PerformanceEntry) => void {
  const allow = createWindowedDeduper(RESOURCE_ERROR_EVENTS_PER_MIN);
  return (entry: PerformanceEntry): void => {
    if (!entry || typeof entry !== 'object') return;
    const r = entry as PerformanceResourceTiming & { responseStatus?: unknown };
    const rawStatus = r.responseStatus;
    if (typeof rawStatus !== 'number' || !Number.isFinite(rawStatus) || rawStatus < 400) return;
    const status = Math.trunc(rawStatus);
    const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (rawName.length === 0) return;

    let parsed: URL;
    try {
      parsed = new URL(rawName);
    } catch {
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

    let pageOrigin: string | null = null;
    try {
      pageOrigin = readOrigin();
    } catch {
      pageOrigin = null;
    }
    if (!pageOrigin || pageOrigin === 'null' || parsed.origin !== pageOrigin) return;
    if (isTelemetryEndpointPath(parsed.pathname)) return;

    const path = scrubUrl(rawName);
    if (path.length === 0 || isTelemetryEndpointPath(path)) return;
    if (!allow(`${status}:${path}`)) return;

    const rawInitiator = typeof r.initiatorType === 'string' ? r.initiatorType.trim() : '';
    const initiator = scrubText(rawInitiator).slice(0, MAX_INITIATOR_CHARS);
    const ms =
      typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration >= 0
        ? Math.round(entry.duration)
        : 0;
    obs.event('resource.http_error', { status, path, initiator, ms });
    obs.count('resource.http_error', 1);
  };
}
