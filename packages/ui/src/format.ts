// Number formatting for the overlay. Pure, so it is tested in Node.

let groupLazy: Intl.NumberFormat | undefined;
let sig3Lazy: Intl.NumberFormat | undefined;

function addCommas(s: string): string {
  const dot = s.indexOf('.');
  const intEnd = dot === -1 ? s.length : dot;
  const start = s[0] === '-' ? 1 : 0;
  if (intEnd - start <= 3) return s;
  let out = s.slice(0, start);
  const first = (intEnd - start) % 3 || 3;
  let i = start + first;
  out += s.slice(start, i);
  for (; i < intEnd; i += 3) out += `,${s.slice(i, i + 3)}`;
  return dot === -1 ? out : out + s.slice(dot);
}

/** Integer grouped with thousands separators (avoids eager Intl ICU init on startup). */
function groupInt(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const rounded = Math.round(v) + 0;
  if (Math.abs(rounded) < 1e15) {
    return addCommas(String(rounded === 0 ? 0 : rounded));
  }
  groupLazy ??= new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
  const formatted = groupLazy.format(rounded);
  return formatted === '-0' ? '0' : formatted;
}

/**
 * Three significant figures, grouped: 1.23, 45.6, 953,000.
 * Operates on ECMAScript's shortest decimal `String(abs)` with half-away-from-zero rounding
 * to match `Intl.NumberFormat('en', { maximumSignificantDigits: 3 })` without paying
 * eager ICU initialization at module load.
 */
function sig(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs < 1e-4 || abs >= 1e15) {
    sig3Lazy ??= new Intl.NumberFormat('en', { maximumSignificantDigits: 3 });
    const formatted = sig3Lazy.format(v);
    return formatted === '-0' ? '0' : formatted;
  }
  const neg = v < 0 ? '-' : '';
  const raw = String(abs);
  const dot = raw.indexOf('.');
  const intPart = dot === -1 ? raw : raw.slice(0, dot);
  const fracPart = dot === -1 ? '' : raw.slice(dot + 1);
  const digits = (intPart === '0' ? '' : intPart) + fracPart;
  let first = 0;
  while (first < digits.length && digits[first] === '0') first++;
  const sigDigits = intPart === '0' ? digits.slice(first) : digits;
  if (sigDigits.length <= 3) return addCommas(neg + raw);

  const leadCount = intPart === '0' ? -first : intPart.length;
  let d0 = Number(sigDigits[0]);
  let d1 = Number(sigDigits[1]);
  let d2 = Number(sigDigits[2]);
  let expShift = 0;
  if (Number(sigDigits[3]) >= 5) {
    if (++d2 === 10) {
      d2 = 0;
      if (++d1 === 10) {
        d1 = 0;
        if (++d0 === 10) {
          d0 = 1;
          expShift = 1;
        }
      }
    }
  }
  const totalIntDigits = leadCount + expShift;
  let len = 3;
  if (totalIntDigits < 3 && d2 === 0) {
    len = 2;
    if (totalIntDigits < 2 && d1 === 0) len = 1;
  }
  const d = [d0, d1, d2];
  let out: string;
  if (totalIntDigits >= len) {
    out = `${d.slice(0, len).join('')}${'0'.repeat(totalIntDigits - len)}`;
  } else if (totalIntDigits > 0) {
    out = `${d.slice(0, totalIntDigits).join('')}.${d.slice(totalIntDigits, len).join('')}`;
  } else {
    out = `0.${'0'.repeat(-totalIntDigits)}${d.slice(0, len).join('')}`;
  }
  return addCommas(neg + out);
}

/** A length in metres with sensible units: m, km, million km. */
export function formatLength(m: number): string {
  if (!Number.isFinite(m)) return '—';
  const val = m === 0 ? 0 : m;
  const a = Math.abs(val);
  if (a < 1000) return `${sig(val)} m`;
  if (a < 1e9) return `${sig(val / 1000)} km`;
  return `${sig(val / 1e9)} million km`;
}

/** A duration in seconds: 45 s, 90 min, 30 h, 12 days. */
export function formatDuration(s: number): string {
  if (!Number.isFinite(s)) return '—';
  const val = s === 0 ? 0 : s;
  const a = Math.abs(val);
  if (a < 120) return `${sig(val)} s`;
  if (a < 2 * 3600) return `${sig(val / 60)} min`;
  if (a < 3 * 86400) return `${sig(val / 3600)} h`;
  return `${sig(val / 86400)} days`;
}

/** Gravity in g, two decimals at most. */
export function formatGravity(g: number): string {
  if (!Number.isFinite(g)) return '—';
  if (Math.abs(g) >= 1e15) return `${sig(g)} g`;
  const rounded = Number(g.toFixed(2)) + 0;
  return `${rounded === 0 ? 0 : rounded} g`;
}

/** A time scale: ×1, ×250, ×100,000; 0 (or non-finite / negative) is "paused". */
export function formatScale(x: number): string {
  if (!Number.isFinite(x) || x <= 0) return 'paused';
  return `×${x < 10 ? Number(x.toFixed(1)) + 0 : groupInt(x)}`;
}

/** Fraction of the local day as a 24-hour clock, e.g. 0.5 → "12:00". */
export function formatDayClock(fraction: number): string {
  if (!Number.isFinite(fraction)) return '00:00';
  const f = ((fraction % 1) + 1) % 1;
  const minutes = Math.round(f * 24 * 60) % (24 * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Milliseconds with one or two decimals. */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const val = ms === 0 ? 0 : ms;
  const a = Math.abs(val);
  if (a >= 1e9) return `${sig(val)} ms`;
  const fixed = a < 10 ? val.toFixed(2) : val.toFixed(1);
  return `${fixed === '-0.00' || fixed === '-0.0' ? fixed.slice(1) : fixed} ms`;
}

/** Bytes as MB or GB. */
export function formatBytes(b: number): string {
  if (!Number.isFinite(b)) return '—';
  const clamped = Math.max(0, b);
  if (clamped < 1e9) return `${(clamped / 1e6).toFixed(clamped < 1e7 ? 1 : 0)} MB`;
  if (clamped >= 1e21) return `${sig(clamped / 1e9)} GB`;
  return `${(clamped / 1e9).toFixed(2)} GB`;
}

/** Speed slider position (0..5, log10) to a time scale, snapped to 1, 2.5 and 5 steps. */
export function sliderToScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  const clamped = Math.min(5, Math.max(0, v));
  const x = 10 ** clamped;
  const p = 10 ** Math.floor(Math.log10(x) + 1e-9);
  const m = x / p;
  const snapped = m < 1.75 ? 1 : m < 3.75 ? 2.5 : m < 7.5 ? 5 : 10;
  return Math.min(100_000, Math.max(1, snapped * p));
}

/** The slider position for a time scale (inverse of sliderToScale, for scale >= 1). */
export function scaleToSlider(x: number): number {
  if (!Number.isFinite(x) || x <= 1) return 0;
  return Math.min(5, Math.max(0, Math.log10(x)));
}
