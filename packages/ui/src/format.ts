// Number formatting for the overlay. Pure, so it is tested in Node.
// On `'en'`, avoids eager `Intl.NumberFormat` construction so bare-`/` cold boot pays 0 ICU init;
// on non-English locales, lazily caches `Intl.NumberFormat` per `(locale, style)` and reads unit
// labels from the active i18n message catalog (design 63, #5245).
import { getActiveLocale, type SupportedLocale, tForLocale } from './i18n/index.ts';

let sig3Lazy: Intl.NumberFormat | undefined;

type IntlStyle = 'sig3' | 'int' | 'dec1' | 'dec2' | 'fixed1' | 'fixed2';

const INTL_OPTIONS: Readonly<Record<IntlStyle, Intl.NumberFormatOptions>> = {
  sig3: { maximumSignificantDigits: 3 },
  int: { maximumFractionDigits: 0 },
  dec1: { maximumFractionDigits: 1 },
  dec2: { maximumFractionDigits: 2 },
  fixed1: { minimumFractionDigits: 1, maximumFractionDigits: 1 },
  fixed2: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
};

const intlCache = new Map<string, Intl.NumberFormat>();

function getIntlFormatter(locale: SupportedLocale, style: IntlStyle): Intl.NumberFormat {
  const key = `${locale}|${style}`;
  let fmt = intlCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, INTL_OPTIONS[style]);
    intlCache.set(key, fmt);
  }
  return fmt;
}

function formatIntlNumber(v: number, locale: SupportedLocale, style: IntlStyle): string {
  const safe = v === 0 ? 0 : v;
  return getIntlFormatter(locale, style).format(safe);
}

function normalizeLocale(locale?: SupportedLocale): SupportedLocale {
  return locale ?? getActiveLocale();
}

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
  if (Number.isFinite(v) && Math.abs(v) < 1e15) {
    const r = Math.round(v);
    return addCommas(String(r === 0 ? 0 : r));
  }
  return v.toExponential(2);
}

/**
 * Three significant figures, grouped: 1.23, 45.6, 953,000.
 * Operates on ECMAScript's shortest decimal `String(abs)` with half-away-from-zero rounding
 * to match `Intl.NumberFormat('en', { maximumSignificantDigits: 3 })` without paying
 * eager ICU initialization at module load.
 */
function sig(v: number): string {
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e15) return v.toExponential(2);
  if (!Number.isFinite(v) || abs < 1e-4) {
    sig3Lazy ??= new Intl.NumberFormat('en', { maximumSignificantDigits: 3 });
    return sig3Lazy.format(v);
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

function sigLocale(v: number, locale: SupportedLocale): string {
  if (locale === 'en') return sig(v);
  if (v === 0) return formatIntlNumber(0, locale, 'sig3');
  if (Math.abs(v) >= 1e15) return v.toExponential(2);
  return formatIntlNumber(v, locale, 'sig3');
}

/** A length in metres with sensible units: m, km, million km. */
export function formatLength(m: number, locale?: SupportedLocale): string {
  if (!Number.isFinite(m)) return '—';
  const loc = normalizeLocale(locale);
  const a = Math.abs(m);
  if (loc === 'en') {
    if (a < 1000) return `${sig(m)} m`;
    if (a < 1e9) return `${sig(m / 1000)} km`;
    return `${sig(m / 1e9)} million km`;
  }
  if (a < 1000) return `${sigLocale(m, loc)} ${tForLocale(loc, 'unit.m')}`;
  if (a < 1e9) return `${sigLocale(m / 1000, loc)} ${tForLocale(loc, 'unit.km')}`;
  return `${sigLocale(m / 1e9, loc)} ${tForLocale(loc, 'unit.millionKm')}`;
}

/** A duration in seconds: 45 s, 90 min, 30 h, 12 days. */
export function formatDuration(s: number, locale?: SupportedLocale): string {
  if (!Number.isFinite(s)) return '—';
  const loc = normalizeLocale(locale);
  const a = Math.abs(s);
  if (loc === 'en') {
    if (a < 120) return `${sig(s)} s`;
    if (a < 2 * 3600) return `${sig(s / 60)} min`;
    if (a < 3 * 86400) return `${sig(s / 3600)} h`;
    return `${sig(s / 86400)} days`;
  }
  if (a < 120) return `${sigLocale(s, loc)} ${tForLocale(loc, 'unit.s')}`;
  if (a < 2 * 3600) return `${sigLocale(s / 60, loc)} ${tForLocale(loc, 'unit.min')}`;
  if (a < 3 * 86400) return `${sigLocale(s / 3600, loc)} ${tForLocale(loc, 'unit.h')}`;
  return `${sigLocale(s / 86400, loc)} ${tForLocale(loc, 'unit.days')}`;
}

/** Gravity in g, two decimals at most. */
export function formatGravity(g: number, locale?: SupportedLocale): string {
  if (!Number.isFinite(g)) return '—';
  const loc = normalizeLocale(locale);
  const unit = loc === 'en' ? 'g' : tForLocale(loc, 'unit.g');
  if (Math.abs(g) >= 1e15) return `${g.toExponential(2)} ${unit}`;
  const rounded = Number(g.toFixed(2));
  const safe = rounded === 0 ? 0 : rounded;
  if (loc === 'en') return `${safe} g`;
  return `${formatIntlNumber(safe, loc, 'dec2')} ${unit}`;
}

/** A time scale: ×1, ×250, ×100,000; 0 (or non-finite / negative) is "paused". */
export function formatScale(x: number, locale?: SupportedLocale): string {
  const loc = normalizeLocale(locale);
  if (!Number.isFinite(x) || x <= 0)
    return loc === 'en' ? 'paused' : tForLocale(loc, 'scale.paused');
  if (loc === 'en') return `×${x < 10 ? Number(x.toFixed(1)) : groupInt(x)}`;
  if (Math.abs(x) >= 1e15) return `×${x.toExponential(2)}`;
  if (x < 10) {
    const r = Number(x.toFixed(1));
    return `×${formatIntlNumber(r === 0 ? 0 : r, loc, 'dec1')}`;
  }
  const r = Math.round(x);
  return `×${formatIntlNumber(r === 0 ? 0 : r, loc, 'int')}`;
}

/** Fraction of the local day as a 24-hour clock, e.g. 0.5 → "12:00". */
export function formatDayClock(fraction: number, _locale?: SupportedLocale): string {
  if (!Number.isFinite(fraction)) return '00:00';
  const f =
    fraction >= 0 && fraction < 1 ? (fraction === 0 ? 0 : fraction) : ((fraction % 1) + 1) % 1;
  const minutes = Math.round(f * 24 * 60) % (24 * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Milliseconds with one or two decimals. */
export function formatMs(ms: number, locale?: SupportedLocale): string {
  if (!Number.isFinite(ms)) return '—';
  const loc = normalizeLocale(locale);
  const unit = loc === 'en' ? 'ms' : tForLocale(loc, 'unit.ms');
  const safe = ms === 0 ? 0 : ms;
  if (Math.abs(safe) >= 1e15) return `${safe.toExponential(2)} ${unit}`;
  const isSmall = Math.abs(safe) < 10;
  if (loc === 'en') {
    const formatted = isSmall ? safe.toFixed(2) : safe.toFixed(1);
    if (formatted === '-0.00') return '0.00 ms';
    if (formatted === '-0.0') return '0.0 ms';
    return `${formatted} ms`;
  }
  const rounded = Number(isSmall ? safe.toFixed(2) : safe.toFixed(1));
  const clean = rounded === 0 ? 0 : rounded;
  return `${formatIntlNumber(clean, loc, isSmall ? 'fixed2' : 'fixed1')} ${unit}`;
}

/** Bytes as MB or GB. */
export function formatBytes(b: number, locale?: SupportedLocale): string {
  if (!Number.isFinite(b)) return '—';
  const loc = normalizeLocale(locale);
  const clamped = Math.max(0, b);
  if (loc === 'en') {
    if (clamped < 1e9) return `${(clamped / 1e6).toFixed(clamped < 1e7 ? 1 : 0)} MB`;
    if (clamped >= 1e15) return `${(clamped / 1e9).toExponential(2)} GB`;
    return `${(clamped / 1e9).toFixed(2)} GB`;
  }
  if (clamped < 1e9) {
    const mb = clamped / 1e6;
    const style: IntlStyle = clamped < 1e7 ? 'fixed1' : 'int';
    return `${formatIntlNumber(mb, loc, style)} ${tForLocale(loc, 'unit.mb')}`;
  }
  if (clamped >= 1e15) return `${(clamped / 1e9).toExponential(2)} ${tForLocale(loc, 'unit.gb')}`;
  return `${formatIntlNumber(clamped / 1e9, loc, 'fixed2')} ${tForLocale(loc, 'unit.gb')}`;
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
  const pos = Math.min(5, Math.max(0, Math.log10(x)));
  return pos === 0 ? 0 : pos;
}
