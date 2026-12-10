// What the main-thread hub observes in the page (plan section 10): browser reports,
// performance entries, page errors, and memory. Each source is guarded, so a browser
// without one simply skips it.
import { obs } from './recorder.ts';
import { scrubText, scrubUrl } from './scrub.ts';

/** Most slow-frame events per minute; the histogram counts all of them. */
const LOAF_EVENTS_PER_MIN = 20;
const MEMORY_EVERY_MS = 60_000;

type Stop = () => void;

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
    const now = performance.now();
    if (now - loafWindow > 60_000) {
      loafWindow = now;
      loafEvents = 0;
    }
    if (loafEvents++ >= LOAF_EVENTS_PER_MIN) return;
    const l = e as PerformanceEntry & {
      blockingDuration?: number;
      scripts?: Array<{ sourceURL?: string; invoker?: string; duration: number }>;
    };
    const top = Array.isArray(l.scripts)
      ? l.scripts
          .filter((s): s is NonNullable<typeof s> => s !== null && typeof s === 'object')
          .sort((a, b) => {
            const da =
              typeof a.duration === 'number' && Number.isFinite(a.duration) ? a.duration : 0;
            const db =
              typeof b.duration === 'number' && Number.isFinite(b.duration) ? b.duration : 0;
            return db - da;
          })
          .slice(0, 3)
      : [];
    const epochStart = performance.timeOrigin + e.startTime;
    obs.event('loaf', {
      start: Number.isFinite(epochStart) ? Math.round(epochStart) : 0,
      ms: Number.isFinite(e.duration) ? Math.round(e.duration) : 0,
      blockingMs: Number.isFinite(l.blockingDuration)
        ? Math.round(l.blockingDuration as number)
        : 0,
      scripts: top.map((s) => ({
        src: scrubUrl(typeof s.sourceURL === 'string' ? s.sourceURL : ''),
        invoker: scrubText(typeof s.invoker === 'string' ? s.invoker : ''),
        ms: Number.isFinite(s.duration) ? Math.round(s.duration) : 0,
      })),
    });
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
