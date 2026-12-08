// Number formatting for the overlay. Pure, so it is tested in Node.

const group = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

const sig3 = new Intl.NumberFormat('en', { maximumSignificantDigits: 3 });

/** Three significant figures, grouped: 1.23, 45.6, 953,000. */
function sig(v: number): string {
  return sig3.format(v);
}

/** A length in metres with sensible units: m, km, million km. */
export function formatLength(m: number): string {
  const a = Math.abs(m);
  if (a < 1000) return `${sig(m)} m`;
  if (a < 1e9) return `${sig(m / 1000)} km`;
  return `${sig(m / 1e9)} million km`;
}

/** A duration in seconds: 45 s, 90 min, 30 h, 12 days. */
export function formatDuration(s: number): string {
  const a = Math.abs(s);
  if (a < 120) return `${sig(s)} s`;
  if (a < 2 * 3600) return `${sig(s / 60)} min`;
  if (a < 3 * 86400) return `${sig(s / 3600)} h`;
  return `${sig(s / 86400)} days`;
}

/** Gravity in g, two decimals at most. */
export function formatGravity(g: number): string {
  return `${Number(g.toFixed(2))} g`;
}

/** A time scale: ×1, ×250, ×100,000; 0 is "paused". */
export function formatScale(x: number): string {
  if (x === 0) return 'paused';
  return `×${x < 10 ? Number(x.toFixed(1)) : group.format(Math.round(x))}`;
}

/** Fraction of the local day as a 24-hour clock, e.g. 0.5 → "12:00". */
export function formatDayClock(fraction: number): string {
  const f = ((fraction % 1) + 1) % 1;
  const minutes = Math.round(f * 24 * 60) % (24 * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Milliseconds with one or two decimals. */
export function formatMs(ms: number): string {
  return `${ms < 10 ? ms.toFixed(2) : ms.toFixed(1)} ms`;
}

/** Bytes as MB or GB. */
export function formatBytes(b: number): string {
  if (b < 1e9) return `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
  return `${(b / 1e9).toFixed(2)} GB`;
}

/** Speed slider position (0..5, log10) to a time scale, snapped to 1, 2.5 and 5 steps. */
export function sliderToScale(v: number): number {
  const x = 10 ** v;
  const p = 10 ** Math.floor(Math.log10(x) + 1e-9);
  const m = x / p;
  const snapped = m < 1.75 ? 1 : m < 3.75 ? 2.5 : m < 7.5 ? 5 : 10;
  return Math.min(100_000, Math.max(1, snapped * p));
}

/** The slider position for a time scale (inverse of sliderToScale, for scale >= 1). */
export function scaleToSlider(x: number): number {
  return Math.min(5, Math.max(0, Math.log10(Math.max(1, x))));
}
