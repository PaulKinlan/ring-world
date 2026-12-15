import type { BuildingRenderItem } from '../src/building/types.ts';
import type { CameraOrbitState } from './_shared.ts';

// The batch supports independent axis scales even though the convenience item only
// has uniform scale. Keep the extra columns local to the workbench.
type Size = readonly [number, number, number];
type Part = BuildingRenderItem & { size: Size; pitchRad: number };
const across = Math.PI / 2;
const yaw = -0.12;
const c = Math.cos(yaw);
const s = Math.sin(yaw);

// x runs through the door, y along the facade. Use the same rigid transform for
// sampling, placement and camera marks; never drape individual wall bays.
function site(x: number, y: number) {
  return { s: 100 + x * c - y * s, u: x * s + y * c };
}

// Eye rail for the shared host's free camera, not a collision solver.
export function pathHeight(
  fixture: ReturnType<typeof buildHamletFixture>,
  pos: CameraOrbitState,
  terrain: number,
) {
  const x = (pos.s - 100) * c + pos.u * s;
  const y = pos.u * c - (pos.s - 100) * s;
  if (Math.abs(y) > 0.6 || x > 1.5) return terrain;
  const tread = Math.floor((-2.225 - x) / 0.55);
  return Math.max(terrain, tread < 0 ? fixture.floor : (fixture.steps[tread] ?? terrain));
}

export function buildHamletFixture(heightAt: (s: number, u: number) => number) {
  function ground(x: number, y: number) {
    const p = site(x, y);
    return heightAt(p.s, p.u);
  }
  const items: Part[] = [];
  function put(
    kind: Part['kind'],
    x: number,
    y: number,
    h: number,
    size: Size,
    angle = 0,
    pitchRad = 0,
  ) {
    items.push({ kind, ...site(x, y), h, size, yawRad: yaw + angle, pitchRad });
  }

  const corners = (x: number) => [ground(x, -3.1), ground(x, 0), ground(x, 3.1)];
  const floor = Math.max(...corners(-2.3), ...corners(0), ...corners(2.3), ground(-1.5, 0)) + 0.08;
  // Four battered transverse courses. Each coping covers 1.2 m in depth;
  // sink the foot below the low corner even on the downhill side.
  for (const x of [-1.65, -0.55, 0.55, 1.65]) {
    const base = Math.min(floor - 0.48, ...corners(x - 0.55), ...corners(x + 0.55)) - 0.1;
    put('stone-wall', x, 0, base, [3.1, 2.5, (floor - base) / 2.4], across);
  }

  // On reversed grades the high corner can put the deck above a single
  // capsule step. Run broad treads out until they meet the approach.
  const steps: number[] = [];
  for (let x = -2.5; x > -21.5 && floor - steps.length * 0.32 - ground(x, 0) > 0.4; x -= 0.55) {
    const top = floor - (steps.length + 1) * 0.32;
    const base = Math.min(top - 0.48, ground(x, -0.8), ground(x, 0.8)) - 0.1;
    put('stone-wall', x, 0, base, [0.8, 1.22, (top - base) / 2.4], across);
    steps.push(top);
  }

  const slope = 0.38;
  const ridge = floor + 2.4 + 2.85 * slope;
  for (const sign of [-1, 1]) {
    for (const x of [-1, 1]) {
      put('stone-wall', x, sign * 2.85, floor, [1.05, 1, 1]);
      // Pitch rotates mesh X, then yaw turns the fall line across the house.
      put(
        'roof-slate',
        x * 1.22,
        sign * 1.75,
        ridge - 1.75 * slope,
        [1.78, 1.19, 0.65],
        across,
        -sign * Math.atan(slope),
      );
    }
    for (const x of [-2, 2]) {
      put('stone-wall', x, sign * 1.96, floor, [1.02, 1, 1], across);
      // Raking gable timbers touch the wall plate and carry the slate.
      put(
        'timber-beam',
        x,
        sign * 1.42,
        ridge - 1.42 * slope - 0.27,
        [1.48, 1.2, 1],
        across,
        -sign * Math.atan(slope),
      );
    }
    put('stone-wall', -1.5, sign * 0.84, floor, [0.2, 1.7, 1], across);
    put('alloy-strut', -1.98, sign * 0.97, floor + 1.94, [0.38, 1.2, 0.45], across, -sign * 0.48);
    put('shelter-beacon', -2.1, sign * 0.8, floor, [0.56, 0.56, 0.82]);
  }
  // Overlap both rear bays even at the narrowest point below the coping.
  put('stone-wall', 2, 0, floor, [1.05, 1, 1], across);
  put('timber-beam', -1.7, 0, floor + 2.14, [1.36, 2.6, 1.12], across);
  for (const x of [-1.9, 2]) {
    put('stone-wall', x, 0, floor + 2.4, [0.32, 1.3, (ridge - floor - 2.4) / 2.4], across);
  }
  put('timber-beam', 0, 0, ridge - 0.2, [2.5, 1.3, 1]);

  // Dry collecting race below the drip edge: a pitched bed with two raised
  // kerbs. Reverse the fall with the grade and give level sites a small drain.
  const y = -3.64;
  const fall = ground(4, y) - ground(-4, y);
  const pitch = Math.atan((Math.abs(fall) < 0.08 ? -0.08 : fall) / 8);
  for (const x of [-3, -1, 1, 3]) {
    const h = ground(0, y) + x * Math.tan(pitch);
    put('timber-beam', x, y, h, [1 / Math.cos(pitch), 2.1, 0.48], 0, pitch);
    for (const edge of [-0.32, 0.32])
      put('timber-beam', x, y + edge, h, [1 / Math.cos(pitch), 0.55, 1.18], 0, pitch);
  }

  const cameras: Record<'approach' | 'doorway' | 'roof', CameraOrbitState> = {
    approach: {
      ...site(-21.5, 0),
      h: ground(-21.5, 0) + 1.65,
      yaw,
      pitch: Math.atan2(floor - ground(-21.5, 0), 20),
      fovRad: 0.8,
    },
    doorway: { ...site(-1.5, 0), h: floor + 1.65, yaw, pitch: -0.12, fovRad: 1.25 },
    roof: {
      ...site(-7, -8),
      h: floor + 8,
      yaw: yaw + Math.atan2(8, 7),
      pitch: -0.52,
      fovRad: 0.93,
    },
  };
  return { items, floor, cameras, steps };
}
