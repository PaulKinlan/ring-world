// The flycycle (decision 2026-12-08-flying-craft-in-m2), built by code: an open single-seat
// ground-effect skimmer about 3 m long. Silhouette "Lancer" (docs/questions/
// 2026-12-09-flycycle-silhouette.md): low swept fairing with a short screen, a seat for a
// rider leaning forward, two thruster pods slung beside the hips, twin skid rails.
//
// Frame (SourceMesh contract, @arcward/core): metres, right-handed, +y up, origin at the
// centre of the base (the bottom of the skids). The nose points +z, so +x is the rider's left.
// Every solid is closed and wound counter-clockwise seen from outside. No colour is stored:
// looks come from the material ids below and the province palette.
//
// Small geometry helpers (lofts, revolves, swept tubes) live in this file on purpose: each
// model generator keeps its own (task assets-model-flycycle).
import type { SourceMesh } from '@arcward/core';
import { flycycleDetailSolids, podSurfaces } from './craft-surfaces.ts';

/**
 * The flycycle's own material names, indexed by the material id it writes (decision
 * 2026-12-09-per-model-material-names: ids are local to a model and the renderer maps each
 * name to a look). All are base names from `MODEL_BASE_MATERIALS`.
 */
export const FLYCYCLE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'glass',
];

/**
 * Which material id each part is drawn with. The task's hull, trim, glass, seat, thruster
 * and underside all map to one; no base material glows, so the thruster cones are bare metal
 * and any glow is the renderer's effect.
 */
export const FLYCYCLE_MATERIAL = {
  /** Painted upper body: primary. */
  hull: 0,
  /** Below the chine line: secondary. */
  underside: 1,
  /** Spine stripe and pod fins. */
  accent: 2,
  /** Skids, struts, handlebar, nozzle collars, panel grooves. */
  metal: 3,
  /** Nozzle cones inside the pods: metal. */
  thruster: 3,
  /** Intakes, pylons, footboards, screen frame, tail plate. */
  trim: 4,
  /** Seat cushion and grips: trim. */
  seat: 4,
  /** Windscreen and lamp lenses. */
  glass: 5,
} as const;

/**
 * The size the sim flies and the model is built to. The sim (packages/sim/src/craft/tuning.ts)
 * puts the rider's eye `eyeOffsetM` 1.35 m above the craft base; the task asks for about 3 m.
 */
export const FLYCYCLE_SIZE = {
  lengthM: 3.0,
  widthM: 1.6,
  heightM: 1.12,
  /** Top of the seat cushion where the rider sits. */
  seatTopM: 0.67,
  /** Eye above the seat for a rider leaning forward; seat + this = the sim's eyeOffsetM. */
  seatedEyeAboveSeatM: 0.68,
} as const;

type V3 = [number, number, number];
type Ring = V3[];
type Mat = (typeof FLYCYCLE_MATERIAL)[keyof typeof FLYCYCLE_MATERIAL];

const TAU = Math.PI * 2;
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? scale(a, 1 / l) : [0, 1, 0];
};
const get = <T>(xs: readonly T[], i: number): T => {
  const x = xs[i];
  if (x === undefined) throw new RangeError(`index ${i} out of range ${xs.length}`);
  return x;
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** Signed power, for superellipses. */
const spow = (x: number, p: number): number => Math.sign(x) * Math.abs(x) ** p;

/**
 * A smooth curve through keyframes `[x, ...values]` (Catmull-Rom, clamped at the ends), so
 * the hull is shaped by a handful of numbers rather than hundreds.
 */
function curve(keys: readonly (readonly number[])[]): (x: number) => number[] {
  return (x) => {
    let i = 0;
    while (i < keys.length - 2 && x > get(get(keys, i + 1), 0)) i++;
    const k1 = get(keys, i);
    const k2 = get(keys, i + 1);
    const k0 = get(keys, Math.max(0, i - 1));
    const k3 = get(keys, Math.min(keys.length - 1, i + 2));
    const x1 = get(k1, 0);
    const x2 = get(k2, 0);
    const t = Math.min(1, Math.max(0, (x - x1) / (x2 - x1)));
    const t2 = t * t;
    const t3 = t2 * t;
    const out: number[] = [];
    for (let c = 1; c < k1.length; c++) {
      const p1 = get(k1, c);
      const p2 = get(k2, c);
      // Tangents scaled to the local spacing so uneven keyframes do not overshoot.
      const m1 = ((p2 - get(k0, c)) / (x2 - get(k0, 0) || 1)) * (x2 - x1);
      const m2 = ((get(k3, c) - p1) / (get(k3, 0) - x1 || 1)) * (x2 - x1);
      out.push(
        (2 * t3 - 3 * t2 + 1) * p1 +
          (t3 - 2 * t2 + t) * m1 +
          (-2 * t3 + 3 * t2) * p2 +
          (t3 - t2) * m2,
      );
    }
    return out;
  };
}

/** One smooth-shaded patch: its normals are averaged only within the patch (hard edges between). */
interface Part {
  positions: V3[];
  uvs: [number, number][];
  tris: [number, number, number][];
  material: Mat;
}

/** A closed solid made of patches. Winding is fixed per solid so its volume is positive. */
class MeshBuilder {
  private readonly solids: Part[][] = [];

  solid(parts: Part[]): void {
    let vol = 0;
    for (const p of parts) {
      for (const [a, b, c] of p.tris) {
        vol += dot(get(p.positions, a), cross(get(p.positions, b), get(p.positions, c)));
      }
    }
    if (vol < 0) for (const p of parts) for (const t of p.tris) t.reverse();
    this.solids.push(parts);
  }

  /** A solid and its mirror across x = 0. */
  mirrored(parts: Part[]): void {
    this.solid(parts);
    this.solid(
      parts.map((p) => ({
        ...p,
        positions: p.positions.map(([x, y, z]): V3 => [-x, y, z]),
        uvs: p.uvs.map(([u, v]): [number, number] => [u, v]),
        tris: p.tris.map(([a, b, c]): [number, number, number] => [a, c, b]),
      })),
    );
  }

  build(): SourceMesh {
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const mat: number[] = [];
    const idx: number[] = [];
    for (const parts of this.solids) {
      for (const p of parts) {
        const base = pos.length / 3;
        // Smooth normals, welded by position inside the patch (wrap seams and poles).
        const key = (v: V3) => `${Math.fround(v[0])},${Math.fround(v[1])},${Math.fround(v[2])}`;
        const acc = new Map<string, V3>();
        const kept: [number, number, number][] = [];
        for (const t of p.tris) {
          const a = get(p.positions, t[0]);
          const b = get(p.positions, t[1]);
          const c = get(p.positions, t[2]);
          const ka = key(a);
          const kb = key(b);
          const kc = key(c);
          if (ka === kb || kb === kc || ka === kc) continue; // pole rows: drop the sliver
          kept.push(t);
          const n = cross(sub(b, a), sub(c, a)); // area-weighted
          for (const k of [ka, kb, kc]) acc.set(k, add(acc.get(k) ?? [0, 0, 0], n));
        }
        p.positions.forEach((v, i) => {
          pos.push(v[0], v[1], v[2]);
          const n = norm(acc.get(key(v)) ?? [0, 1, 0]);
          nor.push(n[0], n[1], n[2]);
          const t = get(p.uvs, i);
          uv.push(Math.min(1, Math.max(0, t[0])), Math.min(1, Math.max(0, t[1])));
          mat.push(p.material);
        });
        for (const t of kept) idx.push(base + t[0], base + t[1], base + t[2]);
      }
    }
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(nor),
      uvs: new Float32Array(uv),
      materialIds: new Uint8Array(mat),
      indices: new Uint32Array(idx),
    };
  }
}

interface Block {
  /** Ring range along the loft, inclusive start, inclusive end. */
  from: number;
  to: number;
  material: Mat;
}

interface LoftOptions {
  /** Patches along the loft; consecutive ranges share their boundary ring. */
  along: Block[];
  /** Split each ring into patches around it (indices into the ring, end inclusive, may wrap to n). */
  around?: Block[];
  /** Close the ends: 'fan' to the centroid (convex rings), 'band' for thin paired shells, or none (poles). */
  capStart?: { kind: 'fan' | 'band'; material: Mat };
  capEnd?: { kind: 'fan' | 'band'; material: Mat };
}

/**
 * A closed tube through `rings` (each a closed loop of the same point count). Returns the
 * patches of one solid.
 */
function loft(rings: Ring[], o: LoftOptions): Part[] {
  const n = get(rings, 0).length;
  const parts: Part[] = [];
  const around = o.around ?? [{ from: 0, to: n, material: get(o.along, 0).material }];
  for (const a of o.along) {
    for (const r of around) {
      const material = o.around ? r.material : a.material;
      const positions: V3[] = [];
      const uvs: [number, number][] = [];
      const cols = r.to - r.from + 1;
      for (let k = a.from; k <= a.to; k++) {
        for (let c = 0; c < cols; c++) {
          positions.push(get(get(rings, k), (r.from + c) % n));
          uvs.push([(r.from + c) / n, k / (rings.length - 1)]);
        }
      }
      const tris: [number, number, number][] = [];
      for (let k = 0; k < a.to - a.from; k++) {
        for (let c = 0; c < cols - 1; c++) {
          const p = k * cols + c;
          const q = p + cols;
          tris.push([p, q, q + 1], [p, q + 1, p + 1]);
        }
      }
      parts.push({ positions, uvs, tris, material });
    }
  }
  const cap = (ring: Ring, kind: 'fan' | 'band', material: Mat, end: boolean) => {
    const positions: V3[] = [...ring];
    const uvs: [number, number][] = ring.map((_, i) => [i / n, end ? 1 : 0]);
    const tris: [number, number, number][] = [];
    if (kind === 'fan') {
      const c = scale(
        ring.reduce((s, v) => add(s, v), [0, 0, 0] as V3),
        1 / n,
      );
      positions.push(c);
      uvs.push([0.5, end ? 1 : 0]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        tris.push(end ? [n, j, i] : [n, i, j]);
      }
    } else {
      // Ring is outer arc 0..h-1 then inner arc back: pair i with n-1-i and stitch.
      const h = n / 2;
      for (let i = 0; i < h - 1; i++) {
        const a0 = i;
        const a1 = i + 1;
        const b0 = n - 1 - i;
        const b1 = n - 2 - i;
        if (end) tris.push([a0, b1, a1], [a0, b0, b1]);
        else tris.push([a0, a1, b1], [a0, b1, b0]);
      }
    }
    parts.push({ positions, uvs, tris, material });
  };
  if (o.capStart) cap(get(rings, 0), o.capStart.kind, o.capStart.material, false);
  if (o.capEnd) cap(get(rings, rings.length - 1), o.capEnd.kind, o.capEnd.material, true);
  return parts;
}

/** A surface of revolution about an axis through `centre` along `axis`; profile is [along, radius]. */
function revolve(
  profile: readonly (readonly [number, number])[],
  centre: V3,
  axis: V3,
  segments: number,
  along: Block[],
): Part[] {
  const t = norm(axis);
  const side = norm(cross(t, Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const up = cross(side, t);
  const rings: Ring[] = profile.map(([z, r]) => {
    const ring: Ring = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * TAU;
      ring.push(
        add(
          add(centre, scale(t, z)),
          add(scale(side, r * Math.cos(a)), scale(up, r * Math.sin(a))),
        ),
      );
    }
    return ring;
  });
  return loft(rings, { along });
}

/** A round tube of radius `r` swept along `path`, capped at both ends. */
function tube(path: V3[], r: number, segments: number, material: Mat, ref: V3 = [0, 1, 0]): Part[] {
  const rings: Ring[] = path.map((p, k) => {
    const prev = get(path, Math.max(0, k - 1));
    const next = get(path, Math.min(path.length - 1, k + 1));
    const t = norm(sub(next, prev));
    const side = norm(cross(t, Math.abs(dot(t, ref)) < 0.95 ? ref : [1, 0, 0]));
    const up = cross(side, t);
    const ring: Ring = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * TAU;
      ring.push(add(p, add(scale(side, r * Math.cos(a)), scale(up, r * Math.sin(a)))));
    }
    return ring;
  });
  return loft(rings, {
    along: [{ from: 0, to: rings.length - 1, material }],
    capStart: { kind: 'fan', material },
    capEnd: { kind: 'fan', material },
  });
}

/** Superellipse ring in the plane z = `z`: half width w, bottom yb, top yt, exponent e. */
function section(z: number, w: number, yb: number, yt: number, e: number, n: number): Ring {
  const yc = (yb + yt) / 2;
  const h = (yt - yb) / 2;
  const ring: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU; // 0 = +x (left), pi/2 = top
    ring.push([w * spow(Math.cos(a), 2 / e), yc + h * spow(Math.sin(a), 2 / e), z]);
  }
  return ring;
}

// The hull's shape: [z, half width, bottom y, top y]. Tail at -1.45, nose tip at +1.5.
const HULL = curve([
  [-1.45, 0.15, 0.4, 0.55],
  [-1.32, 0.22, 0.35, 0.62],
  [-1.05, 0.27, 0.31, 0.62],
  [-0.55, 0.3, 0.29, 0.61],
  [-0.1, 0.31, 0.29, 0.64],
  [0.25, 0.3, 0.29, 0.76],
  [0.6, 0.26, 0.3, 0.86],
  [0.95, 0.21, 0.32, 0.82],
  [1.22, 0.14, 0.36, 0.66],
  [1.42, 0.07, 0.42, 0.53],
  [1.5, 0.02, 0.46, 0.49],
]);
const HULL_RING = 48;

function hull(b: MeshBuilder): void {
  const zs: number[] = [];
  const stations = 44;
  for (let k = 0; k <= stations; k++) {
    // Denser near the nose and tail, where the curvature is.
    const t = k / stations;
    zs.push(lerp(-1.45, 1.5, t - (Math.sin(TAU * t) / TAU) * 0.6));
  }
  const rings = zs.map((z) => {
    const [w = 0, yb = 0, yt = 0] = HULL(z);
    return section(z, w, yb, yt, 2.6, HULL_RING);
  });
  const half = HULL_RING / 2;
  const last = rings.length - 1;
  b.solid(
    loft(rings, {
      along: [{ from: 0, to: last, material: FLYCYCLE_MATERIAL.hull }],
      // Upper body is painted hull; below the chine line it is the underside.
      around: [
        { from: 0, to: half, material: FLYCYCLE_MATERIAL.hull },
        { from: half, to: HULL_RING, material: FLYCYCLE_MATERIAL.underside },
      ],
      capStart: { kind: 'fan', material: FLYCYCLE_MATERIAL.trim },
      capEnd: { kind: 'fan', material: FLYCYCLE_MATERIAL.hull },
    }),
  );

  // A raised spine strip from the seat to the screen, and a tail plate: hard trim edges.
  const spine: Ring[] = [];
  for (let k = 0; k <= 16; k++) {
    const z = lerp(-0.12, 0.5, k / 16);
    const [, , yt = 0] = HULL(z);
    spine.push(section(z, 0.05, yt - 0.03, yt + 0.018, 3, 12));
  }
  b.solid(
    loft(spine, {
      along: [{ from: 0, to: 16, material: FLYCYCLE_MATERIAL.accent }],
      capStart: { kind: 'fan', material: FLYCYCLE_MATERIAL.accent },
      capEnd: { kind: 'fan', material: FLYCYCLE_MATERIAL.accent },
    }),
  );
}

function windscreen(b: MeshBuilder): void {
  // A thin curved shell standing on the fairing, raked back. Each ring is the outer arc
  // then the inner arc reversed, so the ends close as bands.
  const m = 14;
  const rings: Ring[] = [];
  const stations = 14;
  for (let k = 0; k <= stations; k++) {
    const t = k / stations;
    const z = lerp(0.44, 0.98, t);
    const [w = 0, , yt = 0] = HULL(z);
    const rise = lerp(0.27, 0.025, smooth(t));
    const halfW = w * lerp(0.86, 0.7, t);
    const ring: Ring = [];
    const arc = (r: number, inner: boolean) => {
      for (let i = 0; i < m; i++) {
        const s = inner ? m - 1 - i : i;
        const a = lerp(0.08, Math.PI - 0.08, s / (m - 1));
        ring.push([
          halfW * r * Math.cos(a),
          yt - 0.06 + (rise + 0.06) * r * Math.sin(a),
          z - (inner ? 0.004 : 0),
        ]);
      }
    };
    arc(1, false);
    arc(0.965, true);
    rings.push(ring);
  }
  const glass = FLYCYCLE_MATERIAL.glass;
  b.solid(
    loft(rings, {
      along: [{ from: 0, to: stations, material: glass }],
      capStart: { kind: 'band', material: FLYCYCLE_MATERIAL.trim },
      capEnd: { kind: 'band', material: glass },
    }),
  );
}

function seat(b: MeshBuilder): void {
  // Cushion with a raised back bolster; its base sinks into the hull top.
  const shape = curve([
    [-1.02, 0.15, 0.79],
    [-0.92, 0.19, 0.75],
    [-0.75, 0.2, FLYCYCLE_SIZE.seatTopM],
    [-0.3, 0.19, FLYCYCLE_SIZE.seatTopM],
    [-0.12, 0.15, 0.64],
  ]);
  const rings: Ring[] = [];
  const stations = 18;
  for (let k = 0; k <= stations; k++) {
    const z = lerp(-1.02, -0.12, k / stations);
    const [w = 0, yt = 0] = shape(z);
    rings.push(section(z, w, 0.56, yt, 3.2, 24));
  }
  b.solid(
    loft(rings, {
      along: [{ from: 0, to: stations, material: FLYCYCLE_MATERIAL.seat }],
      capStart: { kind: 'fan', material: FLYCYCLE_MATERIAL.seat },
      capEnd: { kind: 'fan', material: FLYCYCLE_MATERIAL.seat },
    }),
  );
}

const POD_X = 0.62;
const POD_Y = 0.46;
const POD_SCALE = 0.85;

function pods(b: MeshBuilder): void {
  // Profile [z, radius] from the intake hub at the front round to the nozzle cone at the back.
  const t = FLYCYCLE_MATERIAL.trim;
  const h = FLYCYCLE_MATERIAL.hull;
  const th = FLYCYCLE_MATERIAL.thruster;
  const metal = FLYCYCLE_MATERIAL.metal;
  const accent = FLYCYCLE_MATERIAL.accent;
  const profile: [number, number][] = [];
  const blocks: Block[] = [];
  const run = (pts: [number, number][], material: Mat) => {
    const from = Math.max(0, profile.length - 1);
    if (profile.length === 0) profile.push(...pts);
    else profile.push(...pts.slice(1));
    blocks.push({ from, to: profile.length - 1, material });
  };
  // Intake: recessed hub, fan face, then the lip.
  run(
    [
      [0.24, 0],
      [0.26, 0.04],
      [0.27, 0.11],
      [0.3, 0.135],
    ],
    t,
  );
  run(
    [
      [0.3, 0.135],
      [0.36, 0.15],
      [0.385, 0.165],
      [0.375, 0.18],
      [0.34, 0.19],
    ],
    t,
  );
  // Body with two shallow panel grooves.
  const body: [number, number][] = [];
  for (let i = 0; i <= 6; i++) {
    const z = lerp(0.34, 0.0, i / 6);
    body.push([z, 0.19 + 0.012 * Math.sin((i / 6) * (Math.PI / 2))]);
  }
  run(body, h);
  run(
    [
      [0.0, 0.202],
      [-0.01, 0.194],
      [-0.03, 0.194],
      [-0.04, 0.202],
    ],
    metal,
  );
  const mid: [number, number][] = [];
  for (let i = 0; i <= 10; i++) {
    const z = lerp(-0.04, -0.9, i / 10);
    mid.push([z, 0.202 + 0.006 * Math.sin((i / 10) * Math.PI)]);
  }
  run(mid, h);
  run(
    [
      [-0.9, 0.202],
      [-0.91, 0.194],
      [-0.93, 0.194],
      [-0.94, 0.202],
    ],
    metal,
  );
  const aft: [number, number][] = [];
  for (let i = 0; i <= 8; i++) {
    const s = i / 8;
    aft.push([lerp(-0.94, -1.36, s), lerp(0.202, 0.17, smooth(s))]);
  }
  run(aft, h);
  // Nozzle collar, then the glowing cone inside.
  run(
    [
      [-1.36, 0.17],
      [-1.38, 0.178],
      [-1.47, 0.172],
      [-1.5, 0.16],
      [-1.49, 0.142],
    ],
    metal,
  );
  run(
    [
      [-1.49, 0.142],
      [-1.44, 0.12],
      [-1.36, 0.08],
      [-1.28, 0.035],
      [-1.24, 0],
    ],
    th,
  );
  // Drawn at a 0.2 m radius; slimmed and the nose shortened so the pods sit beside the hips.
  const pod = profile.map(([z, r]): [number, number] => [z > 0 ? z * 0.6 : z, r * POD_SCALE]);
  const parts = revolve(pod, [POD_X, POD_Y, 0], [0, 0, 1], 24, blocks);
  b.mirrored(parts);

  for (const rings of podSurfaces(POD_X, POD_Y)) {
    b.mirrored(
      loft(rings, {
        along: [{ from: 0, to: rings.length - 1, material: accent }],
        capStart: { kind: 'fan', material: accent },
        capEnd: { kind: 'fan', material: accent },
      }),
    );
  }

  // Pylon joining each pod to the hull: an aerofoil-section strut, swept along x.
  const pylon: Ring[] = [];
  for (let k = 0; k <= 6; k++) {
    const x = lerp(0.2, POD_X - 0.06, k / 6);
    const chord = lerp(0.62, 0.48, k / 6);
    const ring: Ring = [];
    const m = 16;
    for (let i = 0; i < m; i++) {
      const a = (i / m) * TAU;
      // Rounded leading edge at the front, thinner trailing edge at the back.
      const zc = -0.62 + (chord / 2) * Math.cos(a);
      const th2 = 0.035 * (0.6 + 0.4 * Math.cos(a));
      ring.push([x, POD_Y + 0.02 + th2 * Math.sin(a), zc]);
    }
    pylon.push(ring);
  }
  b.mirrored(
    loft(pylon, {
      along: [{ from: 0, to: 6, material: t }],
      capStart: { kind: 'fan', material: t },
      capEnd: { kind: 'fan', material: t },
    }),
  );
}

const SKID_X = 0.36;
const SKID_R = 0.028;

function skids(b: MeshBuilder): void {
  const t = FLYCYCLE_MATERIAL.metal;
  const path: V3[] = [];
  for (let k = 0; k <= 12; k++) path.push([SKID_X, SKID_R, lerp(-1.22, 0.82, k / 12)]);
  for (let k = 1; k <= 10; k++) {
    // Curl up at the front so the skid slides over rough ground.
    const a = (k / 10) * (Math.PI / 2) * 0.85;
    path.push([SKID_X, SKID_R + 0.26 * (1 - Math.cos(a)), 0.82 + 0.26 * Math.sin(a)]);
  }
  b.mirrored(tube(path, SKID_R, 12, t, [1, 0, 0]));
  // Two struts per skid up into the hull.
  for (const z of [-0.85, 0.45]) {
    const [w = 0, yb = 0] = HULL(z);
    const strut: V3[] = [];
    for (let k = 0; k <= 4; k++) {
      const s = k / 4;
      strut.push([lerp(SKID_X, w * 0.55, s), lerp(SKID_R, yb + 0.06, s), z]);
    }
    b.mirrored(tube(strut, 0.022, 10, t));
  }
}

function controls(b: MeshBuilder): void {
  const t = FLYCYCLE_MATERIAL.trim;
  // Handlebar: rises out of the fairing ahead of the screen's back edge, then sweeps out.
  const bar: V3[] = [];
  for (let k = 0; k <= 10; k++) {
    const s = k / 10;
    bar.push([lerp(0.0, 0.3, s), 0.79 + 0.04 * Math.sin(s * Math.PI * 0.5), 0.28 - 0.1 * s * s]);
  }
  b.mirrored(tube(bar, 0.016, 10, FLYCYCLE_MATERIAL.metal));
  // Grips, in the seat's material.
  const grip: V3[] = [];
  for (let k = 0; k <= 4; k++) grip.push([lerp(0.24, 0.35, k / 4), 0.83, lerp(0.19, 0.175, k / 4)]);
  b.mirrored(tube(grip, 0.022, 12, FLYCYCLE_MATERIAL.seat));
  // Footboards on the hull sides, below the seat.
  const board: Ring[] = [];
  for (let k = 0; k <= 4; k++) {
    const z = lerp(-0.55, -0.1, k / 4);
    const x0 = 0.2;
    const x1 = 0.42;
    const y0 = 0.34;
    const y1 = 0.37;
    board.push([
      [x0, y0, z],
      [x1, y0 + 0.005, z],
      [x1, y1, z],
      [x0, y1, z],
    ]);
  }
  b.mirrored(
    loft(board, {
      along: [{ from: 0, to: 4, material: t }],
      capStart: { kind: 'fan', material: t },
      capEnd: { kind: 'fan', material: t },
    }),
  );
  // Twin lamps either side of the nose, under the fairing line.
  const lamp: [number, number][] = [];
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2);
    lamp.push([0.045 * Math.sin(a), 0.045 * Math.cos(a)]);
  }
  const lampProfile: [number, number][] = [[-0.04, 0], [-0.04, 0.045], ...lamp];
  b.mirrored(
    revolve(lampProfile, [0.17, 0.5, 1.04], [0.55, 0, 1], 12, [
      { from: 0, to: 2, material: FLYCYCLE_MATERIAL.metal },
      { from: 2, to: lampProfile.length - 1, material: FLYCYCLE_MATERIAL.glass },
    ]),
  );
}

/** A generated model: its mesh and the names of the material ids the mesh uses. */
export interface FlycycleModel {
  mesh: SourceMesh;
  materials: readonly string[];
}

/** The flycycle and its material names. Deterministic: the same bytes on every run and machine. */
export function buildFlycycleModel(): FlycycleModel {
  const b = new MeshBuilder();
  hull(b);
  windscreen(b);
  seat(b);
  pods(b);
  skids(b);
  controls(b);
  for (const s of flycycleDetailSolids()) {
    const mat = FLYCYCLE_MATERIAL[s.material];
    const capMat = s.capMaterial ? FLYCYCLE_MATERIAL[s.capMaterial] : mat;
    const parts = loft(s.rings, {
      along: [{ from: 0, to: s.rings.length - 1, material: mat }],
      capStart: { kind: 'fan', material: capMat },
      capEnd: { kind: 'fan', material: capMat },
    });
    if (s.mirrored) b.mirrored(parts);
    else b.solid(parts);
  }
  return { mesh: b.build(), materials: FLYCYCLE_MATERIALS };
}
/** The flycycle's source mesh alone (task assets-model-flycycle's `buildFlycycle()`). */
export function buildFlycycle(): SourceMesh {
  return buildFlycycleModel().mesh;
}
