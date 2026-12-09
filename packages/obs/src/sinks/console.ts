// Console output. In development everything, grouped per delivery; otherwise errors only,
// which is all that remains when telemetry is off (plan section 10).
import type { ObsRecord } from '@arcward/core';
import type { Sink } from '../sink.ts';

function fmtFixed(v: number, digits: number): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '0';
}

export function consoleSink(mode: 'all' | 'errors' = 'all', out: Console = console): Sink {
  const target = out ?? console;
  return {
    name: 'console',
    write(records) {
      if (!Array.isArray(records) || records.length === 0) return;
      let rest: ObsRecord[] | undefined;
      for (const r of records) {
        if (!r || typeof r !== 'object') continue;
        if (r.k === 'error') {
          target.error(`[${r.th}] ${r.msg}`, ...(r.stack ? [`\n${r.stack}`] : []), r.d ?? '');
        } else if (mode === 'all') {
          if (!rest) rest = [];
          rest.push(r);
        }
      }
      if (!rest) return;
      const th = rest[0]?.th ?? '?';
      target.groupCollapsed(`obs ${th}: ${rest.length} records`);
      try {
        for (const r of rest) {
          switch (r.k) {
            case 'event':
              target.info(`event ${r.n}`, r.d ?? '');
              break;
            case 'span':
              target.debug(`span ${r.n} ${fmtFixed(r.d, 3)} ms`);
              break;
            case 'hist':
              target.debug(
                `hist ${r.n} n=${r.count} p50=${fmtFixed(r.p50, 2)} p95=${fmtFixed(r.p95, 2)} p99=${fmtFixed(r.p99, 2)} max=${fmtFixed(r.max, 2)} ms`,
              );
              break;
            case 'count':
              target.debug(`count ${r.n} ${r.v}`);
              break;
          }
        }
      } finally {
        target.groupEnd();
      }
    },
  };
}
