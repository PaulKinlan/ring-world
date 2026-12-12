// The season look (docs/design/62-the-land-through-the-year.md): a few numbers that say how
// the land looks today at the place being viewed. Worldgen computes it, the web app eases it
// and sends it to the render worker, and every pass reads it from `FrameUniforms.season` and
// `FrameUniforms.seasonExtra`. The neutral value is the look the game had before seasons
// were drawn, so a pass that reads it changes nothing until a real look is written.

/** How the land looks today at one place. Ranges are on each field. */
export interface SeasonLook {
  /** Leaf on deciduous plants, 0 bare to 1 full. Neutral 1. */
  leaf: number;
  /** Autumn colour, 0 green to 1 fully turned. Neutral 0. */
  turn: number;
  /** Snow lying on open flat ground, 0 none to 1 deep. Neutral 0. */
  snow: number;
  /** Dryness of grass, 0 lush to 1 straw. Neutral 0. */
  dry: number;
  /** Flowering, 0 none to 1 peak. Neutral 0. */
  bloom: number;
  /** sin of the season phase (-1..1). Neutral 0. */
  phaseSin: number;
  /** cos of the season phase (-1..1). Neutral 1. */
  phaseCos: number;
  /** Snow line shift in metres, negative is lower, within ±SEASON_SNOW_LINE_SHIFT_MAX_M. Neutral 0. */
  snowLineShiftM: number;
}

/** The largest snow line shift the look may carry, either way (m). */
export const SEASON_SNOW_LINE_SHIFT_MAX_M = 3000;

/** Today's look: what every pass drew before seasons. */
export const NEUTRAL_SEASON_LOOK: Readonly<SeasonLook> = Object.freeze({
  leaf: 1,
  turn: 0,
  snow: 0,
  dry: 0,
  bloom: 0,
  phaseSin: 0,
  phaseCos: 1,
  snowLineShiftM: 0,
});

/** A new look holding the neutral value. */
export function createSeasonLook(): SeasonLook {
  return { ...NEUTRAL_SEASON_LOOK };
}

/** Copies `src` into `out`. Returns `out`. */
export function copySeasonLook(src: Readonly<SeasonLook>, out: SeasonLook): SeasonLook {
  out.leaf = src.leaf;
  out.turn = src.turn;
  out.snow = src.snow;
  out.dry = src.dry;
  out.bloom = src.bloom;
  out.phaseSin = src.phaseSin;
  out.phaseCos = src.phaseCos;
  out.snowLineShiftM = src.snowLineShiftM;
  return out;
}

function clamp(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Writes a safe copy of `input` into `out`: each field clamped to its range, and any field
 * that is missing or not a finite number replaced by its neutral value. `null` or
 * `undefined` gives the neutral look. The phase pair is normalised back onto the unit
 * circle when it has length; a zero pair becomes the neutral phase. Allocates nothing.
 */
export function sanitizeSeasonLook(
  input: Partial<Readonly<SeasonLook>> | null | undefined,
  out: SeasonLook,
): SeasonLook {
  const n = NEUTRAL_SEASON_LOOK;
  const i = input ?? n;
  out.leaf = clamp(i.leaf, 0, 1, n.leaf);
  out.turn = clamp(i.turn, 0, 1, n.turn);
  out.snow = clamp(i.snow, 0, 1, n.snow);
  out.dry = clamp(i.dry, 0, 1, n.dry);
  out.bloom = clamp(i.bloom, 0, 1, n.bloom);
  const s = clamp(i.phaseSin, -1, 1, Number.NaN);
  const c = clamp(i.phaseCos, -1, 1, Number.NaN);
  const len = Math.sqrt(s * s + c * c);
  if (Number.isFinite(len) && len > 1e-6) {
    out.phaseSin = s / len;
    out.phaseCos = c / len;
  } else {
    out.phaseSin = n.phaseSin;
    out.phaseCos = n.phaseCos;
  }
  out.snowLineShiftM = clamp(
    i.snowLineShiftM,
    -SEASON_SNOW_LINE_SHIFT_MAX_M,
    SEASON_SNOW_LINE_SHIFT_MAX_M,
    n.snowLineShiftM,
  );
  return out;
}

/** Lane of each value in `FrameUniforms.season`. */
export const SEASON_LANE = { leaf: 0, turn: 1, snow: 2, dry: 3 } as const;
/** Lane of each value in `FrameUniforms.seasonExtra`. */
export const SEASON_EXTRA_LANE = { bloom: 0, phaseSin: 1, phaseCos: 2, snowLineShiftM: 3 } as const;
