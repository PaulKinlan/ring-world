// Temporary mirror of `PR #5240` (`#5207` `render-season-look`) exports from `@arcward/render`:
// `SeasonLookTarget`, `RenderWorkerHooks.onSeasonLook`, `blendSeasonLook`, and `seasonLookChannel`.
// Delete this file and import directly from `@arcward/render` once `PR #5240` merges onto `main`.
import { createSeasonLook, type SeasonLook, sanitizeSeasonLook } from '@arcward/core';
import { createSetterChannel, type RenderWorkerHooks, type SetterChannel } from '@arcward/render';

const TWO_PI = 2 * Math.PI;
const SEASON_LOOK_LINEAR_KEYS = ['leaf', 'turn', 'snow', 'dry', 'bloom', 'snowLineShiftM'] as const;

function fin(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function safeMix(mix: number): number {
  if (!Number.isFinite(mix)) return 0;
  return Math.max(0, Math.min(1, mix));
}

function lerp(a: number, b: number, t: number): number {
  return fin(a, 0) + (fin(b, 0) - fin(a, 0)) * t;
}

function lerpWrapped(a: number, b: number, t: number, period: number): number {
  let d = (fin(b, 0) - fin(a, 0)) % period;
  if (d > period * 0.5) d -= period;
  else if (d < -period * 0.5) d += period;
  return fin(a, 0) + d * t;
}

/** The part of `Renderer` the season look channel needs (mirrors `PR #5240`). */
export interface SeasonLookTarget {
  setSeasonLook(look: Readonly<SeasonLook> | null): void;
}

/** Extended `RenderWorkerHooks` including `onSeasonLook` from `PR #5240`. */
export interface SeasonLookWorkerHooks extends RenderWorkerHooks {
  onSeasonLook?: (target: SeasonLookTarget) => void;
}

/**
 * Fades one season look into another (`docs/design/62-the-land-through-the-year.md`), turning
 * phase around the circle the short way. Writes a sanitised look into `out` and returns it.
 */
export function blendSeasonLook(
  a: Readonly<SeasonLook>,
  b: Readonly<SeasonLook>,
  mix: number,
  out: SeasonLook,
): SeasonLook {
  const t = safeMix(mix);
  for (let i = 0; i < SEASON_LOOK_LINEAR_KEYS.length; i++) {
    const k = SEASON_LOOK_LINEAR_KEYS[i] as (typeof SEASON_LOOK_LINEAR_KEYS)[number];
    out[k] = lerp(a[k], b[k], t);
  }
  const angA = Math.atan2(fin(a.phaseSin, 0), fin(a.phaseCos, 1));
  const angB = Math.atan2(fin(b.phaseSin, 0), fin(b.phaseCos, 1));
  const ang = lerpWrapped(angA, angB, t, TWO_PI);
  out.phaseSin = Math.sin(ang);
  out.phaseCos = Math.cos(ang);
  return sanitizeSeasonLook(out, out);
}

/** Wraps `renderer.setSeasonLook` as one `SeasonPreview` channel (mirrors `PR #5240`). */
export function seasonLookChannel(
  renderer: SeasonLookTarget,
  sample: (dayOfYear: number) => SeasonLook | null | undefined,
  initial: SeasonLook | null = null,
): SetterChannel<SeasonLook> {
  return createSetterChannel<SeasonLook>({
    name: 'season-look',
    target: renderer,
    method: 'setSeasonLook',
    sample,
    blend: blendSeasonLook,
    create: createSeasonLook,
    initial,
  });
}
