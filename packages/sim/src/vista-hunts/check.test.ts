// Tests first for `sim-vista-check` (#4944, design 57): the generator's own solution solves; the
// same framing an hour late reports `time`; a hill in the way reports `blocked`.
import type { RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { type RingContext, ringContext, type VistaHunt, type VistaPose } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { checkVista, dailyVistaHunt, type VistaWorld, vistaWorldFor } from './check.ts';

const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;
const START_MS = Date.UTC(2026, 11, 11);
const DAY_MS = 86_400_000;
const FOV_DEG = 70;

function ctxFor(preset: string, name: string): RingContext {
  const { spec } = ringSpecFromName(name, ALL_PRESETS[preset] as never) as { spec: RingSpec };
  return ringContext(spec);
}

/** The first hunt from `START_MS` on this ring that matches `want`. */
function findHunt(ctx: RingContext, want: (h: VistaHunt) => boolean): VistaHunt {
  for (let d = 0; d < 40; d++) {
    const hunt = dailyVistaHunt(ctx, START_MS + d * DAY_MS);
    if (want(hunt)) return hunt;
  }
  throw new Error('no such hunt in 40 days');
}

describe('checkVista', () => {
  it("is solved by the generator's own solution, on every kind of ring, with the real light", () => {
    const templates = new Set<string>();
    let count = 0;
    for (const preset of Object.keys(ALL_PRESETS)) {
      for (const name of ['amber-hollow', 'tavu-mirel']) {
        const ctx = ctxFor(preset, name);
        const world = vistaWorldFor(ctx);
        for (let d = 0; d < 6; d++) {
          const hunt = dailyVistaHunt(ctx, START_MS + d * DAY_MS);
          const where = `${preset}/${name}/${hunt.date}/${hunt.template}`;
          const result = checkVista(hunt, hunt.solution.pose, FOV_DEG, hunt.solution.timeS, world);
          expect(result.missing, where).toBeUndefined();
          expect(result.solved, where).toBe(true);
          // Any day the window comes round, not only the first.
          const later = hunt.solution.timeS + 3 * dayLengthS(ctx.spec);
          expect(checkVista(hunt, hunt.solution.pose, FOV_DEG, later, world).solved, where).toBe(
            true,
          );
          templates.add(hunt.template);
          count++;
        }
      }
    }
    expect(count).toBe(108);
    expect(templates.size).toBe(6);
  });

  it('reports `time` for the same framing an hour late', () => {
    const ctx = ctxFor('small', 'tavu-mirel');
    const world = vistaWorldFor(ctx);
    for (let d = 0; d < 6; d++) {
      const hunt = dailyVistaHunt(ctx, START_MS + d * DAY_MS);
      const hourS = dayLengthS(ctx.spec) / 24;
      // An hour after the window closes, and an hour before it opens.
      for (const t of [hunt.window.endTimeS + hourS, hunt.window.startTimeS - hourS]) {
        const late = checkVista(hunt, hunt.solution.pose, FOV_DEG, t, world);
        expect(late, hunt.template).toMatchObject({ solved: false, missing: 'time' });
        expect(late.facts.place).toBe(true);
      }
    }
  });

  it('reports `blocked` when a hill is in the way, and solves again from clear ground', () => {
    const ctx = ctxFor('bishop', 'tavu-mirel');
    // The arch stands 20 degrees up along the ring, so a wall of ground can hide it.
    const hunt = findHunt(ctx, (h) => h.subject === 'arch');
    const { pose, timeS } = hunt.solution;
    const real = vistaWorldFor(ctx);
    expect(checkVista(hunt, pose, FOV_DEG, timeS, real).solved).toBe(true);

    const eyeU = pose.pos.u;
    const eyeS = pose.pos.s;
    const hill: VistaWorld = {
      spec: ctx.spec,
      // Flat at the camera's feet, with a 300 m hill everywhere more than 60 m along the ring.
      heightAt: (ts0, s, u) => {
        const along = (ts0 - pose.pos.ts0) * 64 + (s - eyeS);
        return Math.abs(along) > 60 && Math.abs(u - eyeU) < 500
          ? pose.pos.h + 300
          : pose.pos.h - 1.7;
      },
    };
    const blocked = checkVista(hunt, pose, FOV_DEG, timeS, hill);
    expect(blocked).toMatchObject({ solved: false, missing: 'blocked' });
    expect(blocked.facts).toMatchObject({ place: true, time: true });

    // Looking the other way along the ring is blocked too (the hill is on both sides); a hill on
    // one side only leaves the other arch direction clear.
    const oneSided: VistaWorld = {
      spec: ctx.spec,
      heightAt: (ts0, s) =>
        (ts0 - pose.pos.ts0) * 64 + (s - eyeS) > 60 ? pose.pos.h + 300 : pose.pos.h - 1.7,
    };
    const spinward: VistaPose = { pos: pose.pos, look: { yaw: 0, pitch: 0.35 } };
    const antispinward: VistaPose = { pos: pose.pos, look: { yaw: Math.PI, pitch: 0.35 } };
    expect(checkVista(hunt, spinward, FOV_DEG, timeS, oneSided).missing).toBe('blocked');
    expect(checkVista(hunt, antispinward, FOV_DEG, timeS, oneSided).solved).toBe(true);
  });

  it('reports `place` and `framing`, in the order a player would fix them', () => {
    const ctx = ctxFor('small', 'tavu-mirel');
    const world = vistaWorldFor(ctx);
    const hunt = dailyVistaHunt(ctx, START_MS);
    const { pose, timeS } = hunt.solution;

    const elsewhere: VistaPose = {
      pos: { ...pose.pos, u: hunt.place.pos.u + hunt.tolerance.distanceM * 2 },
      look: pose.look,
    };
    // Wrong place and wrong time: the place comes first.
    expect(checkVista(hunt, elsewhere, FOV_DEG, timeS, world).missing).toBe('place');
    expect(
      checkVista(hunt, elsewhere, FOV_DEG, hunt.window.endTimeS + dayLengthS(ctx.spec) / 4, world)
        .missing,
    ).toBe('place');

    const away: VistaPose = {
      pos: pose.pos,
      look: { yaw: pose.look.yaw, pitch: pose.look.pitch - 1.2 },
    };
    expect(checkVista(hunt, away, FOV_DEG, timeS, world).missing).toBe('framing');

    // The lens decides the framing: 30 degrees off is inside a wide lens and outside a long one.
    const off: VistaPose = {
      pos: pose.pos,
      look: { yaw: pose.look.yaw, pitch: pose.look.pitch + 0.52 },
    };
    const wide = checkVista(hunt, off, 110, timeS, world);
    expect(wide.missing === undefined || wide.missing === 'blocked').toBe(true);
    expect(checkVista(hunt, off, 40, timeS, world).missing).toBe('framing');
    // With no usable field of view the hunt's own aim tolerance (0.5 rad) stands.
    expect(checkVista(hunt, off, Number.NaN, timeS, world).missing).toBe('framing');
    expect(checkVista(hunt, pose, 0, timeS, world).solved).toBe(true);
  });

  it('never throws and never solves on a bad pose or time', () => {
    const ctx = ctxFor('small', 'tavu-mirel');
    const world = vistaWorldFor(ctx);
    const hunt = dailyVistaHunt(ctx, START_MS);
    const { pose, timeS } = hunt.solution;
    const nanPos: VistaPose = { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, look: pose.look };
    expect(checkVista(hunt, nanPos, FOV_DEG, timeS, world)).toMatchObject({
      solved: false,
      missing: 'place',
    });
    expect(checkVista(hunt, pose, FOV_DEG, Number.NaN, world)).toMatchObject({
      solved: false,
      missing: 'time',
    });
    const nanLook: VistaPose = { pos: pose.pos, look: { yaw: Number.NaN, pitch: 0 } };
    expect(checkVista(hunt, nanLook, FOV_DEG, timeS, world)).toMatchObject({
      solved: false,
      missing: 'framing',
    });
    const broken: VistaWorld = { spec: ctx.spec, heightAt: () => Number.NaN };
    expect(checkVista(hunt, pose, FOV_DEG, timeS, broken).solved).toBe(true);
  });
});
