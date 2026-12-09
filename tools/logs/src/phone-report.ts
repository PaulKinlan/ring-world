// `pnpm logs phone-report [run-id]`: the latest (or the named) phone report, as a table to
// paste into a pull request (task bench-phone-report, issue #380). The report is the
// `bench.phone` event the page at /bench/phone/ sends (apps/web/src/bench/phone/summary.ts);
// its fields are read defensively here, since this tool may not import the web app.
import { time } from './format.ts';
import type { EventRow } from './queries.ts';

export const PHONE_EVENT = 'bench.phone';
/** How many recent reports to search for a named run. */
export const PHONE_SEARCH_LIMIT = 200;

type Data = Record<string, unknown>;

const obj = (v: unknown): Data =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {};
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const ms = (v: unknown): string => (num(v) === undefined ? '?' : `${num(v)} ms`);

function mdCell(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');
}

/** The report to show: the named run, else the newest. Rows are newest first. */
export function pickPhoneReport(rows: readonly EventRow[], run?: string): EventRow | undefined {
  if (!Array.isArray(rows)) return undefined;
  const reports = rows.filter((r) => r?.name === PHONE_EVENT);
  if (!run) return reports[0];
  return reports.find((r) => str(obj(r.data).run) === run);
}

/** The report as a two-column table. */
export function formatPhoneReport(row: EventRow | undefined, run?: string): string {
  if (!row) {
    return run
      ? `No phone report with run id ${run}. Try a longer --since.`
      : 'No phone reports yet. Open https://arcward.app/bench/phone/ on the phone.';
  }
  const d = obj(row.data);
  const c = obj(d.canvas);
  const a = obj(d.adapter);
  const over = num(d.over20);
  const adapter = [...new Set([a.vendor, a.architecture, a.device, a.description].map(str))]
    .filter(Boolean)
    .join(' · ');
  const features = Array.isArray(d.features) ? d.features.map(str).join(', ') : '';
  const errors = Array.isArray(d.errors) ? d.errors.map(str) : [];
  const rows: Array<[string, string]> = [
    ['run', `${str(d.run) || '?'}  (${time(row.t)} UTC, build ${row.build ?? '?'})`],
    [
      'scene',
      `${str(d.scene)} at ${str(d.address)}, ${num(d.durationS) ?? '?'} s, quality ${str(d.quality)}`,
    ],
    [
      'fps',
      `${num(d.fps) ?? '?'} at the median, ${num(d.avgFps) ?? '?'} overall (${num(d.frames) ?? '?'} frames in ${num(d.measuredS) ?? '?'} s)`,
    ],
    ['frame interval', `p50 ${ms(d.p50)}, p95 ${ms(d.p95)}, worst ${ms(d.worst)}`],
    [
      'over 20 ms',
      over === undefined
        ? '?'
        : `~${Math.round(over * 1000) / 10}% of ${num(d.frames) ?? '?'} frames (estimated from 5 s windows)`,
    ],
    [
      'canvas',
      `${num(c.width) ?? '?'}x${num(c.height) ?? '?'} px (css ${num(c.cssWidth) ?? '?'}x${num(c.cssHeight) ?? '?'}, scale ${num(c.dpr) ?? '?'}, screen dpr ${num(c.rawDpr) ?? '?'})`,
    ],
    ['adapter', adapter || 'not reported'],
    ['features', features || 'none'],
    ['gpu pass times', d.timestamps === true ? 'available' : 'not available (no timestamp-query)'],
    [
      'grants',
      `fullscreen ${str(d.fullscreen) || '?'}, wake lock ${str(d.wakeLock) || '?'}, orientation lock ${str(d.orientationLock) || '?'}`,
    ],
    ['first frame', num(d.firstFrameMs) === undefined ? 'not seen' : ms(d.firstFrameMs)],
    ['errors', errors.length > 0 ? errors.join(' | ') : 'none'],
    ['session', str(row.session) || '?'],
  ];
  const w = Math.max(...rows.map(([k]) => k.length));
  return [
    '| | |',
    '|---|---|',
    ...rows.map(([k, v]) => `| ${mdCell(k).padEnd(w)} | ${mdCell(v)} |`),
  ].join('\n');
}
