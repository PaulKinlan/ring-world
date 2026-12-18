// Metres, +Y up and +Z forward. The first five material slots are common to these craft.
import {
  addClosedLoft,
  addStrut,
  addSweptBeam,
  type MeshAcc,
  pt,
  TAU,
  type Vec3,
} from './craft-loft.ts';

const hull = 0,
  inset = 1,
  signal = 2,
  metal = 3,
  rubber = 4;
const sides = [-1, 1];

function pipe(acc: MeshAcc, path: Vec3[], radius: number, mat: number, segments = 10) {
  addSweptBeam(
    acc,
    path.map((pos) => ({ pos, rx: radius, ry: radius })),
    segments,
    () => mat,
    mat,
  );
}

// Trace the actual window edges between the waist and the roof rail.
export function cabinDoors(acc: MeshAcc, rings: Vec3[][]) {
  for (const s of sides) {
    const centre = s > 0 ? 0 : 28;
    for (const offset of [-1, 0, 1]) {
      const path = rings.slice(7, 15).map((ring) => {
        const point = ring[(centre + offset + ring.length) % ring.length];
        if (!point) throw new RangeError('missing cabin station');
        return point;
      });
      pipe(acc, path, offset === 0 ? 0.017 : 0.024, offset === 0 ? rubber : signal, 8);
    }
    pipe(
      acc,
      [
        [s * 1.713, 1.35, 0.29],
        [s * 1.77, 1.42, 0.29],
        [s * 1.718, 1.69, 0.29],
        [s * 1.62, 1.75, 0.29],
      ],
      0.023,
      metal,
    );
  }
}

export function coachDoors(acc: MeshAcc) {
  // Pair the end bays with double sliding leaves. Clear the existing window mullions.
  for (const s of sides)
    for (const centre of [-3.76, 2.4]) {
      for (const dz of [-0.386, 0, 0.386]) {
        const z = centre + dz;
        addStrut(
          acc,
          [s * 1.859, 1.03, z],
          [s * 1.859, 2.7, z],
          0.039,
          0.039,
          8,
          dz === 0 ? rubber : signal,
        );
      }
      for (const y of [1.04, 2.71]) {
        addStrut(
          acc,
          [s * 1.847, y, centre - 0.43],
          [s * 1.847, y, centre + 0.43],
          0.055,
          0.055,
          8,
          signal,
        );
      }
    }
}

export function aftRails(acc: MeshAcc) {
  // A split stern rail leaves the swim ladder clear of both jet outlets.
  for (const s of sides) {
    pipe(
      acc,
      [
        [s * 1.08, 0.69, -1.75],
        [s * 1.1, 1.14, -1.96],
        [s * 1.1, 1.15, -2.67],
        [s * 1.02, 1.15, -2.86],
        [s * 0.4, 1.15, -2.86],
        [s * 0.32, 1.04, -2.86],
        [s * 0.32, 0.64, -2.86],
      ],
      0.033,
      metal,
    );
    addStrut(acc, [s * 1.04, 0.66, -2.79], [s * 1.04, 1.15, -2.79], 0.038, 0.027, 8, rubber);
    pipe(
      acc,
      [
        [s * 0.24, 0.71, -2.98],
        [s * 0.24, 0.86, -3.12],
        [s * 0.24, 0.81, -3.31],
        [s * 0.24, 0.24, -3.36],
      ],
      0.027,
      metal,
    );
  }
  for (const y of [0.29, 0.51, 0.73]) {
    const z = -3.36 + ((y - 0.24) * 0.05) / 0.57;
    addStrut(acc, [-0.24, y, z], [0.24, y, z], 0.03, 0.03, 10, signal);
  }
}

export function sailRigging(acc: MeshAcc) {
  // Twin shrouds and swaged turnbuckles anchored above each wave-piercing hull.
  for (const s of sides)
    for (const z of [-3.52, 2.68]) {
      const foot = pt(s * 2.15, 1.06, z);
      const head = pt(s * 0.035, 6.92, -0.68);
      addStrut(acc, foot, head, 0.022, 0.015, 8, rubber);
      addStrut(acc, foot, [s * 1.935, 1.646, z + (-0.68 - z) * 0.1], 0.079, 0.045, 10, metal);
      addStrut(acc, [s * 2.15, 1, z], [s * 2.15, 1.31, z], 0.135, 0.091, 10, signal);
    }
}

export function flyingWires(acc: MeshAcc) {
  for (const s of sides) {
    // Split bridle from the control bar to the front and rear spars.
    for (const z of [0.13, 0.55]) {
      const anchor = pt(s * 2.86, 1.24, z);
      addStrut(acc, [s * 0.55, 0.32, 0.62], anchor, 0.012, 0.008, 8, rubber);
      addStrut(acc, [s * 2.86, 1.172, z], anchor, 0.041, 0.021, 10, signal);
    }
    addStrut(acc, [s * 0.31, 0.32, 0.62], [s * 0.49, 0.32, 0.62], 0.034, 0.034, 12, signal);
  }
}

export function dockingClamps(acc: MeshAcc) {
  // Eight radial catches surround the axial hatch, below its mating plane.
  for (let i = 0; i < 8; i++) {
    const a = (TAU * i) / 8;
    const radial = (r: number, y: number) => pt(r * Math.cos(a), y, -0.85 + r * Math.sin(a));
    addStrut(acc, radial(0.57, 2.65), radial(0.84, 2.56), 0.085, 0.098, 8, rubber);
    addStrut(acc, radial(0.8, 2.55), radial(0.86, 2.19), 0.08, 0.115, 8, metal);
    addStrut(acc, radial(0.79, 2.56), radial(0.85, 2.54), 0.107, 0.11, 8, signal);
  }
}

export function phaseRails(acc: MeshAcc) {
  // Longitudinal bridges mechanically tie all three rings to each drive casing.
  for (const s of sides)
    for (const angle of [0.62, 1.57, 4.71, 5.66]) {
      const onRail = (r: number, z: number) =>
        pt(s * (3.45 + r * Math.cos(angle)), 1.54 + r * Math.sin(angle), z);
      pipe(
        acc,
        [
          onRail(0.36, -2.52),
          onRail(0.63, -2.1),
          onRail(0.664, -1.84),
          onRail(0.664, 0.13),
          onRail(0.61, 0.37),
          onRail(0.38, 0.58),
        ],
        0.047,
        inset,
        6,
      );
      addStrut(acc, onRail(0.697, -1.69), onRail(0.697, -1.03), 0.025, 0.025, 8, signal);
    }
}

export function propellers(acc: MeshAcc) {
  for (const s of sides) {
    const x = s * 2.65;
    addStrut(acc, [x, 2.05, 0.68], [x, 2.05, 1.08], 0.19, 0.08, 16, metal);
    for (let i = 0; i < 5; i++) {
      const a = (i * TAU) / 5;
      // Sweep and twist opposite hands so the pair can counter-rotate.
      const blade = (radius: number, sweep: number, chord: number, pitch: number): Vec3[] =>
        Array.from({ length: 10 }, (_, j) => {
          const t = (j * TAU) / 10,
            u = chord * Math.cos(t),
            v = 0.019 * Math.sin(t);
          const tangent = sweep + u * Math.cos(pitch) - v * Math.sin(pitch);
          return pt(
            x + s * (radius * Math.cos(a) - tangent * Math.sin(a)),
            2.05 + radius * Math.sin(a) + tangent * Math.cos(a),
            0.92 + u * Math.sin(pitch) + v * Math.cos(pitch),
          );
        });
      addClosedLoft(
        acc,
        [
          blade(0.09, 0, 0.055, 0.8),
          blade(0.34, 0.02, 0.106, 0.47),
          blade(0.58, 0.105, 0.083, 0.26),
          blade(0.68, 0.16, 0.04, 0.19),
        ],
        (i) => (i === 2 ? signal : rubber),
        hull,
        signal,
      );
    }
  }
}
