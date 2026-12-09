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
    for (const r of reports) obs.event(`report.${r.type}`, reportData(r));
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
      // Ignore disconnect errors.
    }
  };
}

function safeString(v: unknown): string {
  try {
    return String(v);
  } catch {
    return '';
  }
}

/** The useful, privacy-safe fields of a report body (docs/design/32: the page URL goes). */
export function reportData(r: Report): Record<string, unknown> {
  if (!r || typeof r !== 'object') return {};
  const body = (r.body as unknown as Record<string, unknown> | null) ?? {};
  let entriesObj: Record<string, unknown> = {};
  if (body && typeof body === 'object') {
    if (typeof (body as { toJSON?: () => unknown }).toJSON === 'function') {
      try {
        const json = (body as { toJSON: () => unknown }).toJSON();
        entriesObj = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
      } catch {
        entriesObj = {};
      }
    } else {
      entriesObj = body;
    }
  }
  const d: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entriesObj)) {
    if (v === null || v === undefined) continue;
    if (k === 'sourceFile' || k === 'blockedURL' || k === 'documentURL' || k === 'url') {
      d[k] = scrubUrl(safeString(v));
    } else if (typeof v === 'string') {
      d[k] = scrubText(v);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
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
    if (now < loafWindow || now - loafWindow > 60_000) {
      loafWindow = now;
      loafEvents = 0;
    }
    if (loafEvents++ >= LOAF_EVENTS_PER_MIN) return;
    const l = e as PerformanceEntry & {
      blockingDuration?: number;
      scripts?: Array<{ sourceURL?: string; invoker?: string; duration: number }>;
    };
    const top = [...(l.scripts ?? [])].sort((a, b) => b.duration - a.duration).slice(0, 3);
    obs.event('loaf', {
      start: Math.round(performance.timeOrigin + e.startTime),
      ms: Math.round(e.duration),
      blockingMs: Math.round(l.blockingDuration ?? 0),
      scripts: top.map((s) => ({
        src: scrubUrl(s.sourceURL ?? ''),
        invoker: scrubText(s.invoker ?? ''),
        ms: Math.round(s.duration),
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
    obs.count('resource.bytes', (e as PerformanceResourceTiming).transferSize ?? 0);
  });
  watch('navigation', (e) => {
    const n = e as PerformanceNavigationTiming;
    obs.event('navigation', {
      type: n.type,
      ttfbMs: Math.round(n.responseStart),
      dclMs: Math.round(n.domContentLoadedEventEnd),
      loadMs: Math.round(n.loadEventEnd),
      bytes: n.transferSize,
    });
  });
  return () => {
    for (const po of observers) {
      try {
        po.disconnect();
      } catch {
        // Ignore observer disconnect errors during teardown.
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
      target.removeEventListener?.('error', onError);
    } catch {
      // Ignore listener teardown errors.
    }
    try {
      target.removeEventListener?.('unhandledrejection', onRejection);
    } catch {
      // Ignore listener teardown errors.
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
      Promise.resolve(p.measureUserAgentSpecificMemory?.()).then(
        (m) => {
          if (!stopped && m && typeof m.bytes === 'number') obs.gauge('mem.ua.bytes', m.bytes);
        },
        () => {},
      );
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
