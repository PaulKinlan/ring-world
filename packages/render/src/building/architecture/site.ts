import type { BuildingRenderItem } from '../types.ts';

type Size = readonly [number, number, number];
// The authored settlement kit has five measured mesh envelopes. The player
// catalogue is wider, but must not silently extend the site generator's kit.
export type SitePart = BuildingRenderItem & {
  kind: 'timber-beam' | 'stone-wall' | 'roof-slate' | 'alloy-strut' | 'shelter-beacon';
  size: Size;
  pitchRad: number;
};
export type Family = 'water-house' | 'ridge-relay' | 'flood-court';
export type Condition = 'abandoned' | 'intact' | 'repaired';
type Footprint = { ground: (x: number, y: number) => number };
const across = Math.PI / 2;
const bay = 2;
const plate = 2.4;

// All output is local (+s through the door, +u along the facade). Survey in
// this same frame, then place as one rigid group. Never emit edits or owners.
// Null condition reproduces the original synthetic water house for comparison.
export function buildSiteParts(
  seed: number,
  family: Family,
  state: Condition | null,
  { ground }: Footprint,
) {
  const items: SitePart[] = [];
  const attachments: { x: number; y: number; h: number }[] = [];
  function put(
    kind: SitePart['kind'],
    x: number,
    y: number,
    h: number,
    size: Size,
    yawRad = 0,
    pitchRad = 0,
  ) {
    items.push({ kind, s: x, u: y, h, size, yawRad, pitchRad });
  }
  const court = family === 'flood-court';
  const halfWidth = court ? 5.6 : 3.1;
  const corners = (x: number) => [ground(x, -halfWidth), ground(x, 0), ground(x, halfWidth)];
  const floor = Math.max(...corners(-2.3), ...corners(0), ...corners(2.3), ground(-1.5, 0)) + 0.08;
  const entrance = { x: -1.5, y: 0, h: floor, width: 1.2, height: 2 };
  // Four battered transverse courses. Leave two open collecting wells
  // beside the central causeway; tie the perimeter together at the back.
  for (const x of [-1.65, -0.55, 0.55, 1.65]) {
    const base = Math.min(floor - 0.48, ...corners(x - 0.55), ...corners(x + 0.55)) - 0.1;
    function course(y: number, span: number) {
      put('stone-wall', x, y, base, [span, 2.5, (floor - base) / plate], across);
    }
    if (!court || x === 1.65) course(0, halfWidth);
    else {
      course(0, 1.25);
      for (const sign of [-1, 1]) course(sign * 4.45, 1.15);
    }
  }
  const steps: number[] = [];
  for (let x = -2.5; x > -21.5 && floor - steps.length * 0.32 - ground(x, 0) > 0.4; x -= 0.55) {
    const top = floor - (steps.length + 1) * 0.32;
    const base = Math.min(top - 0.48, ground(x, -0.8), ground(x, 0.8)) - 0.1;
    put('stone-wall', x, 0, base, [0.8, 1.22, (top - base) / plate], across);
    steps.push(top);
  }

  function pier(x: number, y: number, height: number, width: number) {
    put('stone-wall', x, y, floor, [width, 1.7, height / plate], across);
  }
  function slate(x: number, y: number, h: number, size: Size, fall: number) {
    put('roof-slate', x, y, h, size, across, -Math.sign(y) * Math.atan(fall));
  }
  // Paired flues on the bearing line. Ruins retain the sockets; repairs
  // sleeve one side with a taller alloy stack. Key by bay, not emit order.
  function joint(x: number, y: number, h: number) {
    attachments.push({ x, y, h });
    if (!state) return;
    const key = seed ^ Math.imul(x * 10, 73856093) ^ Math.imul(y * 100, 19349663);
    const rise = ((Math.imul(key, 2654435761) >>> 24) / 256) * 0.3;
    const height = (state === 'abandoned' ? 0.52 : 1.45) + rise;
    put('stone-wall', x, y, h - 0.12, [0.27, 1.1, height / plate]);
    if (state === 'repaired' && y > 0)
      put('alloy-strut', x, y, h + height - 0.23, [0.27, 1.5, 1.1]);
  }
  function jamb(sign: number) {
    pier(-1.5, sign * 0.84, plate, 0.2);
    put(
      'alloy-strut',
      -1.98,
      sign * (state ? 1 : 0.97),
      floor + 1.94,
      [0.38, 1.2, 0.45],
      across,
      -sign * 0.48,
    );
    put('shelter-beacon', -2.1, sign * (state ? 0.82 : 0.8), floor, [0.56, 0.56, 0.82]);
  }
  function lintel() {
    put('timber-beam', -1.7, 0, floor + 2.14, [1.36, 2.6, 1.12], across);
  }

  function waterHouse() {
    const slope = 0.38;
    const ridge = floor + plate + 2.85 * slope;
    for (const sign of [-1, 1]) {
      for (const x of [-1, 1]) {
        put('stone-wall', x, sign * 2.85, floor, [1.05, 1, 1]);
        // A lost rear quarter exposes the rafters without shifting the gable.
        if (state !== 'abandoned' || sign < 0 || x < 0)
          slate(x * 1.22, sign * 1.75, ridge - 1.75 * slope, [1.78, 1.19, 0.65], slope);
      }
      for (const x of state === 'repaired' ? [-bay, 0, bay] : [-bay, bay]) {
        if (x !== 0) put('stone-wall', x, sign * 1.96, floor, [1.02, 1, 1], across);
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
      jamb(sign);
      joint(1, sign * 2.85, floor + plate);
    }
    // Overlap both rear bays even at the narrowest point below the coping.
    put('stone-wall', 2, 0, floor, [1.05, 1, 1], across);
    lintel();
    for (const x of [-1.9, 2])
      put('stone-wall', x, 0, floor + plate, [0.32, 1.3, (ridge - floor - plate) / plate], across);
    put('timber-beam', 0, 0, ridge - 0.2, [2.5, 1.3, 1]);
    // Dry collecting race. Reverse the fall with the grade.
    const y = -3.64;
    const fall = ground(4, y) - ground(-4, y);
    const pitch = Math.atan((Math.abs(fall) < 0.08 ? -0.08 : fall) / 8);
    for (const x of [-3, -1, 1, 3]) {
      const h = ground(0, y) + x * Math.tan(pitch);
      put('timber-beam', x, y, h, [1 / Math.cos(pitch), 2.1, 0.48], 0, pitch);
      for (const edge of [-0.32, 0.32])
        put('timber-beam', x, y + edge, h, [1 / Math.cos(pitch), 0.55, 1.18], 0, pitch);
    }
  }
  function relay() {
    const crown = floor + 4 * plate;
    for (const sign of [-1, 1]) {
      const y = sign * 2.2;
      for (const x of [-1.3, 1.3]) pier(x, y, 4 * plate, 0.42);
      // Scissor trusses run along the legs, never across the wind slot.
      for (let level = 0; level < 4; level++) {
        if (state === 'abandoned' && level === 2) continue;
        const pitch = (level % 2 ? 1 : -1) * 0.74;
        put('alloy-strut', 0, y, floor + plate * (level + 0.43), [1.88, 1.4, 0.42], 0, pitch);
        if (state === 'repaired')
          put(
            'alloy-strut',
            0,
            y + sign * 0.24,
            floor + plate * (level + 0.43),
            [1.88, 1.4, 0.42],
            0,
            -pitch,
          );
      }
      put('timber-beam', 0, y, crown - 0.3, [1.8, 2, 1.1]);
      slate(0, sign * 1.65, crown + 0.11, [1.64, 1.8, 1.2], 0.2);
      joint(1.3, y, crown);
    }
    for (const x of [-1.3, 1.3])
      for (const h of [plate, 3 * plate]) put('timber-beam', x, 0, floor + h, [2.7, 2, 2], across);
  }
  function arcade() {
    const cap = floor + plate + 0.6;
    for (const sign of [-1, 1]) {
      const y = sign * 4.45;
      for (const x of [-bay, 0, bay]) {
        pier(x, y, 3, 0.32);
        for (const side of [-1, 1])
          put('timber-beam', x + side * 0.44, y, cap - 0.6, [0.64, 1.2, 0.75], 0, side * 0.72);
      }
      put('timber-beam', 0, y, cap - 0.2, [2.7, 1.8, 0.9]);
      slate(0, y, cap, [1.28, 2.5, 0.85], 0.26);
      joint(0, y, cap);
      put('timber-beam', bay, sign * 2.2, cap - 0.3, [2.3, 2, 1.15], across);
      if (state !== 'abandoned')
        put('timber-beam', -bay, sign * 2.7, floor + 2.35, [1.9, 1.8, 1.15], across);
      if (state === 'repaired')
        put('alloy-strut', -bay, sign * 3.72, floor + 1.86, [0.87, 1, 0.35], across, -sign * 0.59);
    }
    pier(bay, 0, 3, 0.35);
  }
  if (family === 'water-house') waterHouse();
  else {
    for (const sign of [-1, 1]) jamb(sign);
    lintel();
    if (court) arcade();
    else relay();
  }
  return { items, floor, steps, attachments, entrance };
}
