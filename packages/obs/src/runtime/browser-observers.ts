// Browser page observers (plan section 10): reports, performance/LoAF, page errors, and memory.
// Split into `runtime/` so boot-shell lazy-loads them after initial boot (`#5374`).
import { obs } from '../recorder.ts';
import { scrubText, scrubUrl } from '../scrub.ts';
import {
  createResourceHttpErrorHandler,
  createResourceLoadErrorHandler,
} from './resource-errors.ts';

/** Most slow-frame events per minute; the histogram counts all of them. */
const LOAF_EVENTS_PER_MIN = 20;
const MEMORY_EVERY_MS = 60_000;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

type Stop = () => void;

export interface BufferedPageErrorEvent {
  readonly kind: 'error' | 'resource-error' | 'unhandledrejection';
  readonly ev: Event;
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

    const rawSls = finiteNonNeg(l.styleAndLayoutStart);
    const rawStyleAndLayoutStart = rawSls !== undefined && rawSls > 0 ? rawSls : undefined;
    const derivedStyleDuration =
      finiteNonNeg(l.styleDuration) ??
      (rawStyleAndLayoutStart !== undefined &&
      Number.isFinite(e.startTime) &&
      Number.isFinite(e.duration)
        ? Math.max(0, e.startTime + e.duration - rawStyleAndLayoutStart)
        : undefined);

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
      .sort((a, b) => (finiteNonNeg(b.duration) ?? 0) - (finiteNonNeg(a.duration) ?? 0))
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
  const onResourceHttpError = createResourceHttpErrorHandler(readPageOrigin);
  watch('resource', (e) => {
    resource.add(e.duration);
    const bytes = (e as PerformanceResourceTiming).transferSize;
    if (typeof bytes === 'number' && Number.isFinite(bytes)) obs.count('resource.bytes', bytes);
    onResourceHttpError(e);
  });
  watch('navigation', (e) => {
    const n = e as PerformanceNavigationTiming;
    const roundFinite = (v: number) => (Number.isFinite(v) ? Math.round(v) : 0);
    obs.event('navigation', {
      type: n.type,
      ttfbMs: roundFinite(n.responseStart),
      dclMs: roundFinite(n.domContentLoadedEventEnd),
      loadMs: roundFinite(n.loadEventEnd),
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

/** Script, promise rejection, and capture-phase DOM resource errors on the page itself. */
export function observePageErrors(
  target: EventTarget = globalThis,
  buffered?: readonly BufferedPageErrorEvent[],
): Stop {
  if (!target || typeof target.addEventListener !== 'function') return () => {};
  const onError = (ev: Event) => {
    const e = ev as ErrorEvent;
    obs.errorFrom(
      e.error ?? e.message,
      { line: e.lineno, col: e.colno, kind: 'uncaught' },
      e.filename,
    );
  };
  const onResourceError = createResourceLoadErrorHandler();
  const onRejection = (ev: Event) =>
    obs.errorFrom((ev as PromiseRejectionEvent).reason, { kind: 'unhandledrejection' });
  const listeners: Array<readonly [string, EventListener, boolean]> = [
    ['error', onError, false],
    ['error', onResourceError, true],
    ['unhandledrejection', onRejection, false],
  ];
  for (const [t, fn, cap] of listeners) {
    if (cap) target.addEventListener(t, fn, true);
    else target.addEventListener(t, fn);
  }
  if (buffered && buffered.length > 0) {
    for (const item of buffered) {
      if (item.kind === 'error') onError(item.ev);
      else if (item.kind === 'resource-error') onResourceError(item.ev);
      else onRejection(item.ev);
    }
  }
  return () => {
    for (const [t, fn, cap] of listeners) {
      try {
        if (cap) target.removeEventListener(t, fn, true);
        else target.removeEventListener(t, fn);
      } catch {
        // Isolate removal errors so sibling listeners still detach.
      }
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
