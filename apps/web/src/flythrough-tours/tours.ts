// 5 curated deterministic sightseeing flight paths around the Ringworld with smooth cubic
// Hermite + seam-safe `deltaPosS` interpolation, chapters, and #5106 hotkey guards (`Shift+Z`).
import { absS, deltaPosS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export const FLYTHROUGH_TOURS_FLAG = 'flythrough-tours';
export const FLYTHROUGH_TOGGLE_KEY = 'KeyZ';
export const FLYTHROUGH_SPEED_PRESETS = [0.5, 1, 2, 4] as const;

const TWO_PI = 2 * Math.PI;
const DEG = Math.PI / 180;

export interface FlythroughKeyframe {
  readonly uNormT: number; // 0..1 normalized tour timeline fraction
  readonly sFrac: number; // 0..1 fraction around ring circumference
  readonly uFrac: number; // -1..1 fraction of halfWidthM
  readonly hM: number; // altitude above ring datum, m
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly chapter: string;
}

export interface FlythroughTourSpec {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly durationS: number;
  readonly dayFraction: number;
  readonly keyframes: readonly FlythroughKeyframe[];
}

export interface FlythroughSample {
  readonly progress: number;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly chapter: string;
  readonly chapterIndex: number;
  readonly elapsedS: number;
}

export const CURATED_FLYTHROUGH_TOURS: readonly FlythroughTourSpec[] = [
  {
    id: 'amber-hollow-dawn',
    title: 'Amber Hollow Dawn Glide',
    summary: 'Gentle dawn skim down sunlit river valleys toward the awakening horizon.',
    durationS: 48,
    dayFraction: 0.27,
    keyframes: [
      {
        uNormT: 0,
        sFrac: 0.0,
        uFrac: 0.0,
        hM: 35,
        yawDeg: 0,
        pitchDeg: -4,
        chapter: 'Dawn breaks over Amber Hollow river terraces.',
      },
      {
        uNormT: 0.25,
        sFrac: 0.015,
        uFrac: 0.12,
        hM: 90,
        yawDeg: 18,
        pitchDeg: 2,
        chapter: 'Climbing above misty valley floodplains.',
      },
      {
        uNormT: 0.5,
        sFrac: 0.032,
        uFrac: -0.06,
        hM: 140,
        yawDeg: -14,
        pitchDeg: 6,
        chapter: 'Spinward sweep along terraced basalt benches.',
      },
      {
        uNormT: 0.75,
        sFrac: 0.048,
        uFrac: -0.18,
        hM: 75,
        yawDeg: -8,
        pitchDeg: -2,
        chapter: 'Descending into the sunlit coastal estuary.',
      },
      {
        uNormT: 1.0,
        sFrac: 0.06,
        uFrac: 0.0,
        hM: 45,
        yawDeg: 0,
        pitchDeg: 0,
        chapter: 'Settling along the quiet morning shore.',
      },
    ],
  },
  {
    id: 'great-arch-spire',
    title: 'Great Arch Spire Run',
    summary: 'High-altitude climb framing the opposite side of the Ringworld rising overhead.',
    durationS: 54,
    dayFraction: 0.44,
    keyframes: [
      {
        uNormT: 0,
        sFrac: 0.48,
        uFrac: 0.0,
        hM: 120,
        yawDeg: 0,
        pitchDeg: 12,
        chapter: 'Gazing spinward toward the rising world-ribbon.',
      },
      {
        uNormT: 0.25,
        sFrac: 0.495,
        uFrac: -0.15,
        hM: 650,
        yawDeg: 8,
        pitchDeg: 26,
        chapter: 'Climbing through thermal columns past cloud decks.',
      },
      {
        uNormT: 0.5,
        sFrac: 0.51,
        uFrac: 0.0,
        hM: 2200,
        yawDeg: 0,
        pitchDeg: 42,
        chapter: 'Mid-sky vantage across the gleaming orbital arch.',
      },
      {
        uNormT: 0.75,
        sFrac: 0.525,
        uFrac: 0.16,
        hM: 1100,
        yawDeg: -10,
        pitchDeg: 22,
        chapter: 'Banking back toward sunlit highland plateaus.',
      },
      {
        uNormT: 1.0,
        sFrac: 0.54,
        uFrac: 0.0,
        hM: 180,
        yawDeg: 0,
        pitchDeg: 8,
        chapter: 'Arch Spire Run complete over antipodal peaks.',
      },
    ],
  },
  {
    id: 'rimwall-canyon-skim',
    title: 'Rimwall Canyon Skim',
    summary: 'High-speed traverse skimming the sheer starboard containment cliff.',
    durationS: 44,
    dayFraction: 0.56,
    keyframes: [
      {
        uNormT: 0,
        sFrac: 0.07,
        uFrac: 0.72,
        hM: 420,
        yawDeg: 36,
        pitchDeg: -6,
        chapter: 'Approaching the starboard rimwall escarpment.',
      },
      {
        uNormT: 0.25,
        sFrac: 0.085,
        uFrac: 0.86,
        hM: 980,
        yawDeg: 14,
        pitchDeg: 4,
        chapter: 'Skimming terraced rimwall bastions above the valley.',
      },
      {
        uNormT: 0.5,
        sFrac: 0.105,
        uFrac: 0.89,
        hM: 1650,
        yawDeg: -10,
        pitchDeg: -8,
        chapter: 'Cresting the upper scrith containment ridge.',
      },
      {
        uNormT: 0.75,
        sFrac: 0.125,
        uFrac: 0.78,
        hM: 840,
        yawDeg: -28,
        pitchDeg: -10,
        chapter: 'Gliding down windswept alpine chutes.',
      },
      {
        uNormT: 1.0,
        sFrac: 0.14,
        uFrac: 0.62,
        hM: 320,
        yawDeg: 0,
        pitchDeg: -2,
        chapter: 'Rejoining the temperate lowland shelf.',
      },
    ],
  },
  {
    id: 'terminator-twilight',
    title: 'Terminator Twilight Crossing',
    summary: 'Crosses the dramatic sunset shadow wall into glowing starlit weather.',
    durationS: 50,
    dayFraction: 0.74,
    keyframes: [
      {
        uNormT: 0,
        sFrac: 0.71,
        uFrac: 0.15,
        hM: 190,
        yawDeg: 0,
        pitchDeg: 4,
        chapter: 'Trailing golden sunset light over calm basins.',
      },
      {
        uNormT: 0.25,
        sFrac: 0.73,
        uFrac: 0.05,
        hM: 420,
        yawDeg: 12,
        pitchDeg: 10,
        chapter: 'Entering crimson dusk along the penumbra band.',
      },
      {
        uNormT: 0.5,
        sFrac: 0.75,
        uFrac: -0.08,
        hM: 680,
        yawDeg: -6,
        pitchDeg: 16,
        chapter: 'Crossing the terminator wall into deep twilight.',
      },
      {
        uNormT: 0.75,
        sFrac: 0.77,
        uFrac: 0.1,
        hM: 340,
        yawDeg: -16,
        pitchDeg: 6,
        chapter: 'Night air settles while the far arch still gleams.',
      },
      {
        uNormT: 1.0,
        sFrac: 0.79,
        uFrac: 0.0,
        hM: 160,
        yawDeg: 0,
        pitchDeg: 2,
        chapter: 'Cruising quietly beneath the star-strewn night.',
      },
    ],
  },
  {
    id: 'shadow-square-eclipse',
    title: 'Shadow-Square Eclipse Watch',
    summary: 'Elevates above the noon meridian as orbital shadow-square umbra sweeps by.',
    durationS: 52,
    dayFraction: 0.02,
    keyframes: [
      {
        uNormT: 0,
        sFrac: 0.97,
        uFrac: 0.0,
        hM: 180,
        yawDeg: 180,
        pitchDeg: 18,
        chapter: 'Scanning across the midnight eclipse meridian.',
      },
      {
        uNormT: 0.25,
        sFrac: 0.99,
        uFrac: -0.22,
        hM: 760,
        yawDeg: 155,
        pitchDeg: 24,
        chapter: 'Rising smoothly toward the glowing eclipse corona.',
      },
      {
        uNormT: 0.5,
        sFrac: 0.01,
        uFrac: 0.0,
        hM: 1550,
        yawDeg: 180,
        pitchDeg: 32,
        chapter: 'Shadow-square totality frames the blazing arch.',
      },
      {
        uNormT: 0.75,
        sFrac: 0.03,
        uFrac: 0.22,
        hM: 720,
        yawDeg: -150,
        pitchDeg: 18,
        chapter: 'Tracking the luminous egress band across the plains.',
      },
      {
        uNormT: 1.0,
        sFrac: 0.05,
        uFrac: 0.0,
        hM: 150,
        yawDeg: 0,
        pitchDeg: 4,
        chapter: 'Returning smoothly toward morning light.',
      },
    ],
  },
];

function safeFinite(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : fallback;
}

/** Clamps normalized tour progress cleanly to `[0, 1]`. */
export function clampTourProgress(p: number): number {
  if (typeof p !== 'number' || !Number.isFinite(p)) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return p;
}

/** Clamps flythrough speed multiplier cleanly into `[0.25, 4]`. */
export function clampFlythroughSpeed(speed: number): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return 1;
  if (speed <= 0.25) return 0.25;
  if (speed >= 4) return 4;
  return speed;
}

/** Wraps signed angle delta into `[-pi, pi)`. */
export function wrapSignedAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  const wrapped = floorMod(rad + Math.PI, TWO_PI) - Math.PI;
  return wrapped === 0 ? 0 : wrapped;
}

function cubicHermite(p0: number, m0: number, p1: number, m1: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
}

/**
 * Evaluates a curated sightseeing tour deterministically at `progress` (`[0, 1]`) using smooth
 * cubic Hermite interpolation, ring-seam `deltaPosS` wrapping, and shortest-arc yaw interpolation.
 * Zero banned `Math.*`/`**`/`Date`.
 */
export function sampleFlythroughTour(
  tour: FlythroughTourSpec,
  spec: RingSpec,
  progress: number,
): FlythroughSample {
  const safeProgress = clampTourProgress(progress);
  const c =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 1;
  const halfW = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
  const kf = tour.keyframes;
  const n = kf.length;
  if (n === 0) {
    return {
      progress: safeProgress,
      pos: { ts0: 0, s: 0, u: 0, h: 40 },
      look: [0, 0],
      chapter: tour.summary,
      chapterIndex: 0,
      elapsedS: safeProgress * tour.durationS,
    };
  }
  if (n === 1) {
    const k = kf[0];
    if (!k) {
      return {
        progress: safeProgress,
        pos: { ts0: 0, s: 0, u: 0, h: 40 },
        look: [0, 0],
        chapter: tour.summary,
        chapterIndex: 0,
        elapsedS: safeProgress * tour.durationS,
      };
    }
    return {
      progress: safeProgress,
      pos: fromAbsS(floorMod(k.sFrac, 1) * c, c, k.uFrac * halfW, k.hM),
      look: [k.yawDeg * DEG, k.pitchDeg * DEG],
      chapter: k.chapter,
      chapterIndex: 0,
      elapsedS: safeProgress * tour.durationS,
    };
  }

  let seg = n - 2;
  for (let i = 0; i < n - 1; i++) {
    const next = kf[i + 1];
    if (next && safeProgress <= next.uNormT) {
      seg = i;
      break;
    }
  }

  const k0 = kf[seg] ?? kf[0];
  const k1 = kf[seg + 1] ?? k0;
  if (!k0 || !k1) {
    return {
      progress: safeProgress,
      pos: { ts0: 0, s: 0, u: 0, h: 40 },
      look: [0, 0],
      chapter: tour.summary,
      chapterIndex: 0,
      elapsedS: safeProgress * tour.durationS,
    };
  }
  const kPrev = kf[Math.max(0, seg - 1)] ?? k0;
  const kNext = kf[Math.min(n - 1, seg + 2)] ?? k1;
  const span = safeFinite(k1.uNormT - k0.uNormT, 1);
  const localT = span > 0 ? clampTourProgress((safeProgress - k0.uNormT) / span) : 0;

  const pPrev = fromAbsS(floorMod(kPrev.sFrac, 1) * c, c, kPrev.uFrac * halfW, kPrev.hM);
  const p0 = fromAbsS(floorMod(k0.sFrac, 1) * c, c, k0.uFrac * halfW, k0.hM);
  const p1 = fromAbsS(floorMod(k1.sFrac, 1) * c, c, k1.uFrac * halfW, k1.hM);
  const pNext = fromAbsS(floorMod(kNext.sFrac, 1) * c, c, kNext.uFrac * halfW, kNext.hM);

  const ds01 = deltaPosS(p0, p1, c);
  const dsPrev1 = deltaPosS(pPrev, p1, c);
  const ds0Next = deltaPosS(p0, pNext, c);
  const ms0 = seg === 0 ? ds01 : 0.5 * dsPrev1;
  const ms1 = seg === n - 2 ? ds01 : 0.5 * ds0Next;
  const sOffset = cubicHermite(0, ms0, ds01, ms1, localT);

  const mu0 = seg === 0 ? p1.u - p0.u : 0.5 * (p1.u - pPrev.u);
  const mu1 = seg === n - 2 ? p1.u - p0.u : 0.5 * (pNext.u - p0.u);
  const u = Math.min(halfW, Math.max(-halfW, cubicHermite(p0.u, mu0, p1.u, mu1, localT)));

  const mh0 = seg === 0 ? p1.h - p0.h : 0.5 * (p1.h - pPrev.h);
  const mh1 = seg === n - 2 ? p1.h - p0.h : 0.5 * (pNext.h - p0.h);
  const h = Math.max(2, cubicHermite(p0.h, mh0, p1.h, mh1, localT));

  const absS0 = safeFinite(absS(p0), 0);
  const pos = fromAbsS(floorMod(absS0 + sOffset, c), c, u, h);

  const y0 = k0.yawDeg * DEG;
  const y1 = y0 + wrapSignedAngleRad(k1.yawDeg * DEG - y0);
  const pitch0 = k0.pitchDeg * DEG;
  const pitch1 = k1.pitchDeg * DEG;
  const smoothU = localT * localT * (3 - 2 * localT);
  const yaw = wrapSignedAngleRad(y0 + (y1 - y0) * smoothU);
  const pitch = Math.min(89 * DEG, Math.max(-89 * DEG, pitch0 + (pitch1 - pitch0) * smoothU));

  return {
    progress: safeProgress,
    pos,
    look: [yaw, pitch],
    chapter: localT >= 0.85 ? k1.chapter : k0.chapter,
    chapterIndex: localT >= 0.85 ? seg + 1 : seg,
    elapsedS: safeProgress * tour.durationS,
  };
}

/**
 * Guards `Shift+Z` against IME `isComposing`, Shadow DOM `composedPath()[0]` editable controls,
 * `<dialog open>`, `[aria-modal="true"]:not([hidden])`, `.aw-ui.aw-clean`, and `.aw-clean` (#5106).
 */
export function shouldIgnoreFlythroughHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== FLYTHROUGH_TOGGLE_KEY) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0 && isEditableKeyTarget(path[0])) {
        return true;
      }
    } catch {
      // Ignore synthetic events with throwing composedPath.
    }
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on stub documents.
    }
  }
  return false;
}
