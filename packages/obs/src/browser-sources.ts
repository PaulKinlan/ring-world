// What the main-thread hub observes in the page (plan section 10): browser reports,
// performance entries, page errors, memory, and Chrome Crash Reporting diagnostic tags (#4796).
// Each source is guarded, so a browser without one simply skips it.
import { telemetryEnabled } from './consent.ts';
import { obs } from './recorder.ts';
import { scrubText, scrubUrl } from './scrub.ts';

/** Most slow-frame events per minute; the histogram counts all of them. */
const LOAF_EVENTS_PER_MIN = 20;
const MEMORY_EVERY_MS = 60_000;

/** Default fixed byte buffer requested from `window.crashReport.initialize(bytes)`. */
const DEFAULT_CRASH_REPORT_BYTES = 1024;
const MIN_CRASH_REPORT_BYTES = 256;
const MAX_CRASH_REPORT_BYTES = 4096;
/** Hard cap on distinct low-cardinality diagnostic keys written to `window.crashReport`. */
const MAX_CRASH_REPORT_KEYS = 16;
const MAX_CRASH_REPORT_VALUE_CHARS = 64;
const CRASH_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]{0,31}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

type Stop = () => void;

interface CrashReportContextLike {
  initialize?: (length: number) => Promise<void> | void;
  set?: (key: string, value: string) => void;
  delete?: (key: string) => void;
}

export interface CrashReportOptions {
  /** Override telemetry consent check (defaults to `telemetryEnabled()`, honoring `Sec-GPC: 1`). */
  telemetry?: boolean;
  /** Fixed byte budget passed to `window.crashReport.initialize(bytes)` (clamped to 256..4096). */
  bufferBytes?: number;
}

let crashTarget: CrashReportContextLike | null = null;
let crashState: 'idle' | 'initializing' | 'ready' | 'disabled' = 'idle';
let crashInitPromise: Promise<boolean> | null = null;
const crashApplied = new Map<string, string>();
const crashPending = new Map<string, string>();

function readCrashReportGlobal(): CrashReportContextLike | null {
  try {
    const cr = (globalThis as { crashReport?: unknown }).crashReport;
    if (!cr || typeof cr !== 'object') return null;
    const typed = cr as CrashReportContextLike;
    if (typeof typed.set !== 'function') return null;
    return typed;
  } catch {
    return null;
  }
}

function syncCrashTarget(cr: CrashReportContextLike | null): void {
  if (cr !== crashTarget) {
    crashTarget = cr;
    crashState = 'idle';
    crashInitPromise = null;
    crashApplied.clear();
    crashPending.clear();
  }
}

function isCrashReportPermitted(opts?: CrashReportOptions): boolean {
  if (opts && typeof opts.telemetry === 'boolean') return opts.telemetry;
  return telemetryEnabled();
}

function sanitizeCrashKey(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (!CRASH_KEY_RE.test(trimmed) || RESERVED_KEYS.has(trimmed)) return null;
  return trimmed;
}

function sanitizeCrashValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let raw: string;
  if (typeof value === 'string') {
    raw = value;
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    raw = String(value);
  } else if (typeof value === 'boolean') {
    raw = value ? 'true' : 'false';
  } else {
    return null;
  }
  const cleaned = scrubText(raw.trim()).replace(/[\r\n\t]+/g, ' ');
  if (cleaned.length === 0) return null;
  return cleaned.length > MAX_CRASH_REPORT_VALUE_CHARS
    ? cleaned.slice(0, MAX_CRASH_REPORT_VALUE_CHARS)
    : cleaned;
}

function hasCrashKeyCapacity(key: string): boolean {
  if (crashApplied.has(key) || crashPending.has(key)) return true;
  let count = crashApplied.size;
  for (const k of crashPending.keys()) {
    if (!crashApplied.has(k)) count++;
  }
  return count < MAX_CRASH_REPORT_KEYS;
}

function flushPendingCrashTags(cr: CrashReportContextLike): void {
  if (typeof cr.set !== 'function') {
    crashPending.clear();
    return;
  }
  for (const [k, v] of crashPending) {
    if (crashApplied.get(k) === v) continue;
    try {
      cr.set(k, v);
      crashApplied.set(k, v);
    } catch {
      // Ignore QuotaExceededError / InvalidStateError from browser crash-report buffer.
    }
  }
  crashPending.clear();
}

/** Resets local `window.crashReport` bookkeeping (for tests or clean page teardown). */
export function resetCrashReport(): void {
  crashTarget = null;
  crashState = 'idle';
  crashInitPromise = null;
  crashApplied.clear();
  crashPending.clear();
}

/**
 * Initializes the Chrome Crash Reporting Key-Value API (`window.crashReport.initialize`) and
 * writes optional low-cardinality diagnostic tags. Strictly a no-op when unsupported or when
 * telemetry is opted out (`?telemetry=off`, cookie, or `Sec-GPC: 1` / `globalPrivacyControl`).
 */
export function initCrashReport(
  initialTags?: Readonly<Record<string, string | number | boolean | null | undefined>>,
  opts?: CrashReportOptions,
): Promise<boolean> {
  const cr = readCrashReportGlobal();
  syncCrashTarget(cr);
  if (!isCrashReportPermitted(opts)) {
    crashState = 'disabled';
    crashPending.clear();
    return Promise.resolve(false);
  }
  if (!cr) return Promise.resolve(false);

  if (initialTags && typeof initialTags === 'object') {
    for (const [rawKey, rawVal] of Object.entries(initialTags)) {
      const k = sanitizeCrashKey(rawKey);
      const v = sanitizeCrashValue(rawVal);
      if (k !== null && v !== null && hasCrashKeyCapacity(k)) {
        if (crashApplied.get(k) !== v) crashPending.set(k, v);
      }
    }
  }

  if (crashState === 'ready') {
    flushPendingCrashTags(cr);
    return Promise.resolve(true);
  }
  if (crashState === 'initializing' && crashInitPromise) {
    return crashInitPromise;
  }
  if (crashState === 'disabled') {
    crashPending.clear();
    return Promise.resolve(false);
  }

  const rawBytes = opts?.bufferBytes;
  const bufferBytes =
    typeof rawBytes === 'number' && Number.isFinite(rawBytes)
      ? Math.max(MIN_CRASH_REPORT_BYTES, Math.min(MAX_CRASH_REPORT_BYTES, Math.round(rawBytes)))
      : DEFAULT_CRASH_REPORT_BYTES;

  if (typeof cr.initialize !== 'function') {
    crashState = 'ready';
    flushPendingCrashTags(cr);
    return Promise.resolve(true);
  }

  crashState = 'initializing';
  try {
    const res = cr.initialize(bufferBytes);
    if (res && typeof (res as Promise<void>).then === 'function') {
      const targetAtStart = cr;
      const p = Promise.resolve(res).then(
        () => {
          if (crashTarget !== targetAtStart) return false;
          if (!isCrashReportPermitted(opts)) {
            crashState = 'disabled';
            crashPending.clear();
            return false;
          }
          crashState = 'ready';
          flushPendingCrashTags(targetAtStart);
          return true;
        },
        () => {
          if (crashTarget === targetAtStart) {
            crashState = 'disabled';
            crashPending.clear();
          }
          return false;
        },
      );
      crashInitPromise = p;
      return p;
    }
    crashState = 'ready';
    flushPendingCrashTags(cr);
    return Promise.resolve(true);
  } catch {
    crashState = 'disabled';
    crashPending.clear();
    return Promise.resolve(false);
  }
}

/**
 * Sets one bounded, low-cardinality diagnostic key/value tag on `window.crashReport`.
 * Deduplicates unchanged values, queues while `initialize()` is pending, and stays a graceful
 * no-op when unsupported or telemetry is opted out (`Sec-GPC: 1` / `?telemetry=off`).
 */
export function setCrashReportTag(
  key: string,
  value: string | number | boolean | null | undefined,
  opts?: CrashReportOptions,
): boolean {
  const cr = readCrashReportGlobal();
  syncCrashTarget(cr);
  if (!isCrashReportPermitted(opts)) {
    crashState = 'disabled';
    crashPending.clear();
    return false;
  }
  if (!cr || crashState === 'disabled') return false;
  const k = sanitizeCrashKey(key);
  const v = sanitizeCrashValue(value);
  if (k === null || v === null || !hasCrashKeyCapacity(k)) return false;

  if (crashState === 'ready') {
    if (crashApplied.get(k) === v) return true;
    try {
      cr.set?.(k, v);
      crashApplied.set(k, v);
      return true;
    } catch {
      return false;
    }
  }

  if (crashState === 'initializing') {
    if (crashPending.get(k) === v || crashApplied.get(k) === v) return true;
    crashPending.set(k, v);
    return true;
  }

  // Lazy initialization if caller invokes `setCrashReportTag` directly without `initCrashReport`.
  if (typeof cr.initialize === 'function') {
    void initCrashReport({ [k]: v }, opts);
    return true;
  }
  crashState = 'ready';
  try {
    cr.set?.(k, v);
    crashApplied.set(k, v);
    return true;
  } catch {
    return false;
  }
}

/** Removes one diagnostic tag from `window.crashReport` when supported. */
export function deleteCrashReportTag(key: string): void {
  const cr = readCrashReportGlobal();
  syncCrashTarget(cr);
  const k = sanitizeCrashKey(key);
  if (k === null) return;
  crashPending.delete(k);
  crashApplied.delete(k);
  if (!cr || crashState !== 'ready' || typeof cr.delete !== 'function') return;
  try {
    cr.delete(k);
  } catch {
    // Ignore browser crash-report deletion errors.
  }
}

function readPageOrigin(): string | null {
  try {
    const origin = (globalThis as { location?: { origin?: unknown } }).location?.origin;
    if (typeof origin === 'string' && origin.length > 0 && origin !== 'null') return origin;
  } catch {
    // Sandboxed frames may disallow reading location.origin.
  }
  return null;
}

/**
 * Sanitizes a LoAF `sourceURL` to a same-origin path only (stripping query strings, fragments,
 * credentials, emails, and any cross-origin / extension / data / blob URLs).
 */
function sanitizeLoafScriptSource(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return scrubUrl(`https://arcward.local${trimmed}`);
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const pageOrigin = readPageOrigin();
    if (pageOrigin !== null && u.origin !== pageOrigin) return '';
    return scrubText(u.pathname);
  } catch {
    return '';
  }
}

/** Sanitizes a LoAF script `invoker`, stripping cross-origin URLs, queries, and PII. */
function sanitizeLoafInvoker(rawInvoker: unknown): string {
  if (typeof rawInvoker !== 'string') return '';
  const trimmed = rawInvoker.trim();
  if (trimmed.length === 0) return '';
  if (URL_SCHEME_RE.test(trimmed) || trimmed.startsWith('//')) {
    return sanitizeLoafScriptSource(trimmed);
  }
  return scrubText(trimmed);
}

function finiteNonNeg(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** Browser reports seen by the page: deprecations, interventions, policy violations. */
export function observeReports(): Stop {
  const RO = (globalThis as { ReportingObserver?: typeof ReportingObserver }).ReportingObserver;
  if (!RO) return () => {};
  const handle = (reports: Report[]) => {
    if (!Array.isArray(reports)) return;
    for (const r of reports) {
      if (!r || typeof r !== 'object' || typeof r.type !== 'string' || r.type.length === 0) {
        continue;
      }
      obs.event(`report.${r.type}`, reportData(r));
    }
  };
  let ro: ReportingObserver;
  try {
    ro = new RO((reports) => handle(reports), { buffered: true });
    ro.observe();
  } catch {
    return () => {};
  }
  return () => {
    try {
      handle(ro.takeRecords());
    } catch {
      // Ignore reporting observer teardown errors.
    }
    try {
      ro.disconnect();
    } catch {
      // Ignore reporting observer disconnect errors.
    }
  };
}

/** The useful, privacy-safe fields of a report body (docs/design/32: the page URL goes). */
export function reportData(r: Report): Record<string, unknown> {
  if (!r || typeof r !== 'object') return {};
  const body = (r.body as unknown as Record<string, unknown> | null) ?? {};
  const d: Record<string, unknown> = {};
  let rawEntries: [string, unknown][] = [];
  try {
    const obj =
      typeof (body as { toJSON?: () => unknown }).toJSON === 'function'
        ? ((body as { toJSON: () => Record<string, unknown> }).toJSON() ?? {})
        : body;
    if (obj && typeof obj === 'object') rawEntries = Object.entries(obj);
  } catch {
    return d;
  }
  for (const [k, v] of rawEntries) {
    if (v === null || v === undefined) continue;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (k === 'sourceFile' || k === 'blockedURL' || k === 'documentURL' || k === 'url') {
      d[k] = scrubUrl(String(v));
    } else if (typeof v === 'string') {
      d[k] = scrubText(v);
    } else if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') {
      d[k] = v;
    }
  }
  return d;
}

/** Long animation frames, long tasks, input latency, resources and navigation timing. */
export function observePerformance(): Stop {
  const PO = globalThis.PerformanceObserver;
  if (!PO) return () => {};
  const supported = new Set(PO.supportedEntryTypes ?? []);
  const observers: PerformanceObserver[] = [];
  const loaf = obs.hist('main.loaf');
  const loafStyle = obs.hist('main.loaf.style');
  const loafForcedStyle = obs.hist('main.loaf.forcedStyle');
  const longtask = obs.hist('main.longtask');
  const input = obs.hist('input.latency');
  const resource = obs.hist('resource.ms');
  let loafWindow = 0;
  let loafEvents = 0;

  const watch = (type: string, fn: (e: PerformanceEntry) => void, extra?: object) => {
    if (!supported.has(type)) return;
    try {
      const po = new PO((list) => {
        for (const e of list.getEntries()) fn(e);
      });
      po.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
      observers.push(po);
    } catch {
      // Ignore entry types whose observe options are unsupported in this engine.
    }
  };

  watch('long-animation-frame', (e) => {
    loaf.add(e.duration);
    const l = e as PerformanceEntry & {
      blockingDuration?: number;
      styleAndLayoutStart?: number;
      styleDuration?: number;
      forcedStyleDuration?: number;
      scripts?: Array<{
        sourceURL?: string;
        invoker?: string;
        invokerType?: string;
        duration: number;
        forcedStyleDuration?: number;
        forcedStyleAndLayoutDuration?: number;
      }>;
    };

    const rawStyleAndLayoutStart =
      typeof l.styleAndLayoutStart === 'number' &&
      Number.isFinite(l.styleAndLayoutStart) &&
      l.styleAndLayoutStart > 0
        ? l.styleAndLayoutStart
        : undefined;
    const directStyleDuration = finiteNonNeg(l.styleDuration);
    const derivedStyleDuration =
      directStyleDuration !== undefined
        ? directStyleDuration
        : rawStyleAndLayoutStart !== undefined &&
            Number.isFinite(e.startTime) &&
            Number.isFinite(e.duration)
          ? Math.max(0, e.startTime + e.duration - rawStyleAndLayoutStart)
          : undefined;

    const validScripts = Array.isArray(l.scripts)
      ? l.scripts.filter((s): s is NonNullable<typeof s> => s !== null && typeof s === 'object')
      : [];

    const directForcedStyle = finiteNonNeg(l.forcedStyleDuration);
    let scriptForcedSum = 0;
    let sawScriptForced = false;
    for (const s of validScripts) {
      const sf = finiteNonNeg(s.forcedStyleDuration ?? s.forcedStyleAndLayoutDuration);
      if (sf !== undefined) {
        sawScriptForced = true;
        scriptForcedSum += sf;
      }
    }
    const totalForcedStyle =
      directForcedStyle !== undefined
        ? directForcedStyle
        : sawScriptForced
          ? scriptForcedSum
          : undefined;

    if (derivedStyleDuration !== undefined && derivedStyleDuration > 0) {
      loafStyle.add(derivedStyleDuration);
    }
    if (totalForcedStyle !== undefined && totalForcedStyle > 0) {
      loafForcedStyle.add(totalForcedStyle);
    }

    const now = performance.now();
    if (now - loafWindow > 60_000) {
      loafWindow = now;
      loafEvents = 0;
    }
    if (loafEvents++ >= LOAF_EVENTS_PER_MIN) return;

    const top = validScripts
      .sort((a, b) => {
        const da = typeof a.duration === 'number' && Number.isFinite(a.duration) ? a.duration : 0;
        const db = typeof b.duration === 'number' && Number.isFinite(b.duration) ? b.duration : 0;
        return db - da;
      })
      .slice(0, 3);
    const epochStart = performance.timeOrigin + e.startTime;
    const payload: Record<string, unknown> = {
      start: Number.isFinite(epochStart) ? Math.round(epochStart) : 0,
      ms: Number.isFinite(e.duration) ? Math.round(e.duration) : 0,
      blockingMs: Number.isFinite(l.blockingDuration)
        ? Math.round(l.blockingDuration as number)
        : 0,
      ...(rawStyleAndLayoutStart !== undefined
        ? { styleAndLayoutStart: Math.round(rawStyleAndLayoutStart) }
        : {}),
      ...(derivedStyleDuration !== undefined
        ? { styleDuration: Math.round(derivedStyleDuration) }
        : {}),
      ...(totalForcedStyle !== undefined
        ? { forcedStyleDuration: Math.round(totalForcedStyle) }
        : {}),
      scripts: top.map((s) => {
        const sf = finiteNonNeg(s.forcedStyleDuration ?? s.forcedStyleAndLayoutDuration);
        const invokerType =
          typeof s.invokerType === 'string' && s.invokerType.trim().length > 0
            ? scrubText(s.invokerType.trim()).slice(0, 32)
            : undefined;
        return {
          src: sanitizeLoafScriptSource(s.sourceURL),
          invoker: sanitizeLoafInvoker(s.invoker),
          ms: Number.isFinite(s.duration) ? Math.round(s.duration) : 0,
          ...(sf !== undefined ? { forcedStyleDuration: Math.round(sf) } : {}),
          ...(invokerType !== undefined ? { invokerType } : {}),
        };
      }),
    };
    obs.event('loaf', payload);
  });
  watch('longtask', (e) => longtask.add(e.duration));
  watch(
    'event',
    (e) => {
      if ((e as PerformanceEntry & { interactionId?: number }).interactionId) input.add(e.duration);
    },
    { durationThreshold: 16 },
  );
  watch('resource', (e) => {
    resource.add(e.duration);
    const bytes = (e as PerformanceResourceTiming).transferSize;
    if (typeof bytes === 'number' && Number.isFinite(bytes)) obs.count('resource.bytes', bytes);
  });
  watch('navigation', (e) => {
    const n = e as PerformanceNavigationTiming;
    obs.event('navigation', {
      type: n.type,
      ttfbMs: Number.isFinite(n.responseStart) ? Math.round(n.responseStart) : 0,
      dclMs: Number.isFinite(n.domContentLoadedEventEnd)
        ? Math.round(n.domContentLoadedEventEnd)
        : 0,
      loadMs: Number.isFinite(n.loadEventEnd) ? Math.round(n.loadEventEnd) : 0,
      bytes:
        typeof n.transferSize === 'number' && Number.isFinite(n.transferSize) ? n.transferSize : 0,
    });
  });
  return () => {
    for (const po of observers) {
      try {
        po.disconnect();
      } catch {
        // Ignore disconnecting individual observers so siblings never leak.
      }
    }
  };
}

/** Script errors and rejected promises on the page itself. */
export function observePageErrors(target: EventTarget = globalThis): Stop {
  if (!target || typeof target.addEventListener !== 'function') return () => {};
  const onError = (ev: Event) => {
    const e = ev as ErrorEvent;
    obs.errorFrom(
      e.error ?? e.message,
      { line: e.lineno, col: e.colno, kind: 'uncaught' },
      e.filename,
    );
  };
  const onRejection = (ev: Event) => {
    obs.errorFrom((ev as PromiseRejectionEvent).reason, { kind: 'unhandledrejection' });
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    try {
      target.removeEventListener('error', onError);
    } catch {
      // Isolate removal error so unhandledrejection listener is still detached.
    }
    try {
      target.removeEventListener('unhandledrejection', onRejection);
    } catch {
      // Ignore teardown removal error.
    }
  };
}

/** `measureUserAgentSpecificMemory()` every minute, only where the page is isolated. */
export function observeMemory(): Stop {
  const p = performance as Performance & {
    measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
  };
  if (!globalThis.crossOriginIsolated || typeof p.measureUserAgentSpecificMemory !== 'function') {
    return () => {};
  }
  let stopped = false;
  const measure = () => {
    if (stopped) return;
    try {
      const pending = p.measureUserAgentSpecificMemory?.();
      if (typeof pending?.then === 'function') {
        pending.then(
          (m) => {
            if (!stopped && m && typeof m.bytes === 'number' && Number.isFinite(m.bytes)) {
              obs.gauge('mem.ua.bytes', m.bytes);
            }
          },
          () => {},
        );
      }
    } catch {
      // Ignore synchronous SecurityError / NotAllowedError from memory API.
    }
  };
  const id = setInterval(measure, MEMORY_EVERY_MS);
  (id as { unref?: () => void }).unref?.();
  return () => {
    stopped = true;
    clearInterval(id);
  };
}
