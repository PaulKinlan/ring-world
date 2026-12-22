import { fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  absS,
  angleBetween,
  directionTo,
  isOnPath,
  type Look,
  lookAlong,
  planArchFlight,
  topOfFlightM,
} from './path.ts';

/** One ring of every class and every cylinder, from 20 km to a great ring round. */
const RINGS: [string, RingSpec][] = Object.entries({ ...presets, ...cylinderPresets }).map(
  ([id, overrides]) => [id, ringSpecFromName('amber-hollow', overrides).spec],
);

function at(spec: RingSpec, turn: number, across: number, h: number): RingPos {
  return fromAbsS(turn * spec.circumferenceM, spec.circumferenceM, across * spec.widthM, h);
}

function xyz(spec: RingSpec, p: RingPos): [number, number, number] {
  const a = (absS(p, spec.circumferenceM) / spec.circumferenceM) * 2 * Math.PI;
  const r = spec.radiusM - p.h;
  return [r * Math.sin(a), p.u, -r * Math.cos(a)];
}

function worldLook(spec: RingSpec, p: RingPos, look: readonly [number, number]): number[] {
  const a = (absS(p, spec.circumferenceM) / spec.circumferenceM) * 2 * Math.PI;
  const [cy, sy, cp, sp] = [
    Math.cos(look[0]),
    Math.sin(look[0]),
    Math.cos(look[1]),
    Math.sin(look[1]),
  ];
  const [s, u, h] = [cp * cy, cp * sy, sp];
  return [s * Math.cos(a) - h * Math.sin(a), u, s * Math.sin(a) + h * Math.cos(a)];
}

const angle = (a: number[], b: number[]) =>
  Math.acos(
    Math.min(
      1,
      Math.max(
        -1,
        a.reduce((n, v, i) => n + v * (b[i] as number), 0),
      ),
    ),
  );

describe('arch flight path', () => {
  it.each(RINGS)('starts where the player stands and ends on the chosen place: %s', (_, spec) => {
    const from = at(spec, 0.9, 0.1, 12);
    const to = at(spec, 0.35, -0.2, 42);
    const look = lookAlong(directionTo(spec, from, to));
    const p = planArchFlight(spec, from, look, to, 10.3, 40.3);
    expect(p.keyframes[0]).toMatchObject({ atS: 0, pos: from });
    const land = p.keyframes.find((k) => k.atS === p.landS);
    expect(land?.pos).toEqual(to);
    expect(p.keyframes.at(-1)?.pos).toEqual(to);
    expect(p.keyframes.at(-1)?.atS).toBeCloseTo(p.endS, 9);
    for (let i = 1; i < p.keyframes.length; i++) {
      expect(p.keyframes[i]?.atS).toBeGreaterThan(p.keyframes[i - 1]?.atS as number);
    }
  });

  it.each(RINGS)(
    'is one unbroken move, clear of the ground, the star and plates: %s',
    (_, spec) => {
      for (const turn of [0.02, 0.2, 0.499, 0.5, 0.8]) {
        const from = at(spec, 0.1, 0, 12);
        const to = at(spec, 0.1 + turn, 0.3, 42);
        const look = lookAlong(directionTo(spec, from, to));
        const p = planArchFlight(spec, from, look, to, 10.3, 40.3);
        const inner =
          spec.light.kind === 'squares' ? spec.light.plates.plateRadiusM : spec.radiusM * 0.5;
        for (let i = 1; i < p.keyframes.length; i++) {
          const a = p.keyframes[i - 1];
          const b = p.keyframes[i];
          if (!a || !b) throw new Error('missing keyframe');
          expect(b.pos.h).toBeGreaterThan(10.3);
          expect(spec.radiusM - b.pos.h).toBeGreaterThan(inner);
          // Seen from inside, no frame-to-frame move is more than a fraction of the height.
          const [pa, pb] = [xyz(spec, a.pos), xyz(spec, b.pos)];
          const moved = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
          expect(moved).toBeLessThan(Math.max(a.pos.h, b.pos.h) * 0.5 + 1);
          // The camera never whips round: under 12 degrees in a tenth of a second.
          const turned = angle(worldLook(spec, a.pos, a.look), worldLook(spec, b.pos, b.look));
          expect(turned).toBeLessThan(0.21);
        }
      }
    },
  );

  it('keeps the destination in the middle of the screen until it levels off to land', () => {
    const spec = ringSpecFromName('amber-hollow').spec;
    const from = at(spec, 0.2, 0, 12);
    const to = at(spec, 0.6, 0.1, 42);
    const p = planArchFlight(spec, from, lookAlong(directionTo(spec, from, to)), to, 10, 40);
    for (const k of p.keyframes.filter((k) => k.atS < p.landS - 4)) {
      const want = lookAlong(directionTo(spec, k.pos, to));
      const off = angle(worldLook(spec, k.pos, k.look), worldLook(spec, k.pos, want));
      expect(off).toBeLessThan(0.03);
    }
  });

  it('ends looking at the place it began', () => {
    const spec = ringSpecFromName('amber-hollow').spec;
    const from = at(spec, 0.2, 0, 12);
    const to = at(spec, 0.7, 0.1, 42);
    const p = planArchFlight(spec, from, [0, 1.5], to, 10, 40);
    const end = p.keyframes.at(-1)?.look as Look;
    expect(end[0]).toBeCloseTo(p.lookBack[0], 9);
    expect(end[1]).toBeCloseTo(p.lookBack[1], 9);
    // The antipode of a place is straight up.
    expect(end[1]).toBeGreaterThan(1.3);
  });

  it.each(RINGS)('knows its own path from a place the player was moved to: %s', (_, spec) => {
    const from = at(spec, 0.9, 0.1, 12);
    const to = at(spec, 0.35, -0.2, 42);
    const p = planArchFlight(spec, from, lookAlong(directionTo(spec, from, to)), to, 10.3, 40.3);
    for (const k of p.keyframes) {
      expect(isOnPath(spec, p, k.pos, k.atS)).toBe(true);
      expect(isOnPath(spec, p, k.pos, k.atS + 1)).toBe(true);
    }
    expect(isOnPath(spec, p, to, p.endS + 5)).toBe(true);
    const elsewhere = at(spec, 0.6, 0, 12);
    for (const t of [0, 5, 10, p.landS, p.endS]) {
      expect(isOnPath(spec, p, elsewhere, t)).toBe(false);
    }
  });

  it('takes the short way round and stays lower for a short hop', () => {
    const spec = ringSpecFromName('amber-hollow').spec;
    const a = at(spec, 0.98, 0, 12);
    const b = at(spec, 0.03, 0, 12);
    expect(angleBetween(a, b, spec.circumferenceM)).toBeCloseTo(0.05 * 2 * Math.PI, 6);
    expect(topOfFlightM(spec, a, b)).toBeLessThan(topOfFlightM(spec, a, at(spec, 0.48, 0, 12)));
  });
});
