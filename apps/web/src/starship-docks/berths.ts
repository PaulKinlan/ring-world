import { deltaPosS, normalisePos, type RingPos } from '@arcward/core';
import type { ModelFixture } from '../models/packer.ts';

// Local inspection views, not extra craft tiers. +s looks down the engine axis;
// the three approaches are off the gate's flight line, 24 m centre-to-centre.
export const BERTHS = [
  {
    name: 'A · Personal ship',
    length: 9,
    modelId: 'craft/personal-ship',
    u: 40,
    station: 'station/axial-docking-ring',
    setback: 10,
    drop: 4.85,
    yaw: -Math.PI / 2,
  },
  {
    name: 'B · Station shuttle',
    length: 9.6,
    modelId: 'craft/orbital-shuttle',
    u: 64,
    station: 'station/oneill-zero-g-dock',
    setback: 10,
    drop: 3.35,
    yaw: 0,
  },
  {
    name: 'C · Long-haul jump ship',
    length: 10.08,
    modelId: 'craft/orbital-jump-ship',
    u: 88,
    station: 'station/starship-docking-cradle',
    setback: 0,
    drop: 2.56,
    yaw: 0,
  },
] as const;

export function berthView(gate: RingPos, berth: (typeof BERTHS)[number]): RingPos {
  return { ...gate, u: gate.u + berth.u };
}

interface Visit {
  readonly centre: RingPos;
  readonly circumference: number;
  readonly parked: readonly ModelFixture[];
  readonly departed: readonly ModelFixture[];
}

const visits = new WeakMap<object, Visit>();

export function visitBerths(owner: object, gate: RingPos, circumference: number): void {
  const parked: ModelFixture[] = [];
  for (const berth of BERTHS) {
    const eye = berthView(gate, berth);
    const pos = normalisePos({ ...eye, s: eye.s + 18, h: eye.h - 6 }, circumference);
    parked.push(
      {
        modelId: berth.modelId,
        modelKind: 'craft',
        pos,
        yawRad: berth.yaw,
        scale: 1,
        seed: berth.u,
      },
      {
        modelId: berth.station,
        modelKind: 'station',
        pos: normalisePos(
          { ...pos, s: pos.s + berth.setback, h: pos.h - berth.drop },
          circumference,
        ),
        yawRad: Math.PI,
        scale: 1,
        seed: berth.u + 1,
      },
    );
  }
  visits.set(owner, {
    centre: berthView(gate, BERTHS[1]),
    circumference,
    parked,
    departed: parked.filter((site) => site.modelId !== 'craft/personal-ship'),
  });
}

export function clearBerths(owner: object): void {
  visits.delete(owner);
}

export function dockFixtures(
  owner: object,
  eye: RingPos,
  shipMounted: boolean,
): readonly ModelFixture[] | undefined {
  const visit = visits.get(owner);
  if (!visit) return undefined;
  const { centre, circumference } = visit;
  const distance = Math.hypot(
    eye.h - centre.h,
    eye.u - centre.u,
    deltaPosS(eye, centre, circumference),
  );
  if (distance >= 700) return undefined;
  const fixtures = shipMounted ? visit.departed : visit.parked;
  // Fade the whole berth together before the hull's last manifest LOD ends.
  const visibility = Math.min(1, (700 - distance) / 100);
  for (const fixture of fixtures) fixture.visibility = visibility;
  return fixtures;
}
