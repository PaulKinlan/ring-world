// Console output. In development everything, grouped per delivery; otherwise errors only,
// which is all that remains when telemetry is off (plan section 10).
import type { ObsRecord } from '@arcward/core';
import type { Sink } from '../sink.ts';

export function consoleSink(mode: 'all' | 'errors' = 'all', out: Console = console): Sink {
  return {
    name: 'console',
    write(records) {
      let rest: ObsRecord[] | undefined;
      for (const r of records) {
        if (r.k === 'error') {
          out.error(`[${r.th}] ${r.msg}`, ...(r.stack ? [`\n${r.stack}`] : []), r.d ?? '');
        } else if (mode === 'all') {
          if (!rest) rest = [];
          rest.push(r);
        }
      }
      if (!rest) return;
      const th = rest[0]?.th ?? '?';
      out.groupCollapsed(`obs ${th}: ${rest.length} records`);
      for (const r of rest) {
        switch (r.k) {
          case 'event':
            out.info(`event ${r.n}`, r.d ?? '');
            break;
          case 'span':
            out.debug(`span ${r.n} ${r.d.toFixed(3)} ms`);
            break;
          case 'hist':
            out.debug(
              `hist ${r.n} n=${r.count} p50=${r.p50.toFixed(2)} p95=${r.p95.toFixed(2)} p99=${r.p99.toFixed(2)} max=${r.max.toFixed(2)} ms`,
            );
            break;
          case 'count':
            out.debug(`count ${r.n} ${r.v}`);
            break;
        }
      }
      out.groupEnd();
    },
  };
}
