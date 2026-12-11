// Does this photo solve the day's vista hunt? (idea G7, design 57, task `sim-vista-check`.)
// Pure: the hunt, a camera pose, its field of view, the time, and the ground to look across.
// The place and time come from the generator's own predicate (`vistaFacts`), so a photo of the
// wrong waterfall, or of the right one at the wrong hour, cannot pass. This file adds the two
// things a photo has and a hunt does not: what the lens takes in, and the ground as it is now
// (dug and built on), which may hide the subject.
import type { RingSpec } from '@arcward/core';
import { dayFractionAt, dayLengthS, lightAt, timeForDayFraction } from '@arcward/light';
import {
  heightAt,
  type RingContext,
  type VistaFacts,
  type VistaHunt,
  type VistaHuntOptions,
  type VistaLight,
  type VistaPose,
  vistaFacts,
  vistaHunt,
  vistaSightBlocked,
} from '@arcward/worldgen';

/** `@arcward/light`, in the shape the hunt generator and predicate take it. */
export const VISTA_LIGHT: VistaLight = Object.freeze({
  dayLengthS,
  dayFractionAt,
  timeForDayFraction,
  lightAt: (spec: RingSpec, absS: number, u: number, timeS: number) =>
    lightAt(spec, absS, u, timeS),
});

/** What a photo check needs to know about the world. */
export interface VistaWorld {
  readonly spec: RingSpec;
  /** Ground height in metres at a ring position (after digging and building, if the caller has them). */
  heightAt(ts0: number, s: number, u: number): number;
}

export type VistaMissing = 'place' | 'time' | 'framing' | 'blocked';

export interface VistaCheck {
  readonly solved: boolean;
  /** The first thing wrong, in the order a player would fix them: get there, wait, aim, move. */
  readonly missing?: VistaMissing;
  /** The measured parts, for a hint ("right place, wrong time"). */
  readonly facts: VistaFacts;
}

/** The subject counts as framed when it is within this share of half the field of view. */
const FRAME_SHARE = 0.8;
const MIN_FOV_DEG = 5;
const MAX_FOV_DEG = 150;

/** The world of a ring as generated, with no digging: enough for tests and for a fresh ring. */
export function vistaWorldFor(ctx: RingContext): VistaWorld {
  return { spec: ctx.spec, heightAt: (ts0, s, u) => heightAt(ctx, ts0, s, u) };
}

/** The day's hunt for a ring, with the real light functions bound in. */
export function dailyVistaHunt(
  ctx: RingContext,
  dateUTC: string | number | { getTime(): number },
  options?: VistaHuntOptions,
): VistaHunt {
  return vistaHunt(ctx, dateUTC, VISTA_LIGHT, options);
}

/**
 * Says whether a photo taken from `pose` with a `fovDeg` field of view at `timeS` solves `hunt`,
 * and if not, which part is missing. Never throws on a bad pose, field of view or time.
 */
export function checkVista(
  hunt: VistaHunt,
  pose: VistaPose,
  fovDeg: number,
  timeS: number,
  world: VistaWorld,
): VistaCheck {
  const facts = vistaFacts(world.spec, hunt, pose, timeS, VISTA_LIGHT);
  if (!facts.place) return { solved: false, missing: 'place', facts };
  if (!facts.time) return { solved: false, missing: 'time', facts };

  // Framing: with a known lens the subject must sit well inside the picture; without one, the
  // hunt's own aim tolerance stands.
  const fovOk = Number.isFinite(fovDeg) && fovDeg > 0;
  const halfFovRad = fovOk
    ? (Math.min(MAX_FOV_DEG, Math.max(MIN_FOV_DEG, fovDeg)) * Math.PI) / 360
    : 0;
  const aimLimit = fovOk ? halfFovRad * FRAME_SHARE : hunt.tolerance.aimRad;
  if (!(facts.aimErrorRad <= aimLimit)) return { solved: false, missing: 'framing', facts };

  // Line of sight toward whichever subject direction the camera is nearest to.
  const yaw = pose.look.yaw;
  const pitch = pose.look.pitch;
  const cp = Math.cos(pitch);
  const look = [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)] as const;
  let subject = facts.subjectDirs[0] ?? ([0, 0, 1] as const);
  let best = Number.NEGATIVE_INFINITY;
  for (const dir of facts.subjectDirs) {
    const dot = dir[0] * look[0] + dir[1] * look[1] + dir[2] * look[2];
    if (dot > best) {
      best = dot;
      subject = dir;
    }
  }
  const ground = (ts0: number, s: number, u: number): number => world.heightAt(ts0, s, u);
  if (vistaSightBlocked(world.spec, ground, pose.pos, subject)) {
    return { solved: false, missing: 'blocked', facts };
  }
  return { solved: true, facts };
}
