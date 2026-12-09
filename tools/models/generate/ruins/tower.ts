// The tower: a hollow polygon of masonry or cast segments standing on one 4 m module cell,
// centred on the origin, with a doorway on its front (+z) side, slit openings, inlay rings, a cornice
// where the top survives, and a broken crown that shows the hollow inside.
import { MeshBuilder, RUIN_MATERIAL, type RuinMaterialId, type Vec3 } from './mesh.ts';
import { makeRng, mixSeed } from './rng.ts';
import { rubble } from './run.ts';
import { RUIN_MODULE_M, type RuinStyle } from './style.ts';
import { RUIN_SINK_M } from './wall.ts';

const M = RUIN_MATERIAL;
/** Most bevelled segments the tower may use (44 triangles each), inside MODEL_LIMITS.ruin. */
const SEGMENT_BUDGET = 190;

export function buildTower(st: RuinStyle): MeshBuilder {
  const rng = makeRng(mixSeed(st.seed, 0x70e2));
  const mb = new MeshBuilder();
  const N = st.towerSides;
  const half = (RUIN_MODULE_M * st.towerModules) / 2;
  // Face-aligned polygon: for N = 4 the faces look along the grid axes.
  const angles: number[] = [];
  for (let k = 0; k < N; k++) angles.push(-Math.PI / 2 + Math.PI / N + (2 * Math.PI * k) / N);
  let ext = 0;
  for (const a of angles) ext = Math.max(ext, Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
  const outerR = ((half - 0.06 - st.footProj) / ext) * rng.range(0.82, 1);
  const wallT = Math.min(st.towerWall, outerR * 0.45);
  const Ht = st.towerHeight * (st.towerModules === 2 ? 1.35 : 1);
  const footH = st.footH;
  const sideLen = 2 * outerR * Math.sin(Math.PI / N);
  const segs = Math.min(
    st.construction === 'cast' ? 2 : 3,
    Math.max(1, Math.round(sideLen / (st.construction === 'cast' ? 2.5 : st.blockLen))),
  );
  const unitH = st.construction === 'cast' ? st.liftH : st.courseH * 1.35;
  const maxCourses = Math.max(4, Math.floor(SEGMENT_BUDGET / (N * segs)));
  const n = Math.min(maxCourses, Math.max(4, Math.round((Ht - footH) / unitH)));
  const h = (Ht - footH) / n;
  const radiusAt = (y: number) => 1 - st.taper * 0.6 * Math.min(1, Math.max(0, y) / Ht);
  const vert = (k: number, r: number, y: number): [number, number] => {
    const a = angles[((k % N) + N) % N] as number;
    const s = r * radiusAt(y);
    return [Math.cos(a) * s, Math.sin(a) * s];
  };
  const inset = wallT / Math.cos(Math.PI / N);

  /** A segment of side k from param s0 to s1 (0..1 along the side), between radii. */
  const segment = (
    k: number,
    s0: number,
    s1: number,
    yb: number,
    yt: number,
    rOut: number,
    rIn: number,
    mat: RuinMaterialId,
    top: RuinMaterialId,
    tops: readonly number[] | null,
    bevel: number,
  ) => {
    const j = st.joint / 2;
    const c: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      const isTop = (i & 2) !== 0;
      const outer = (i & 4) !== 0;
      const y0 = yb + j;
      const y = isTop ? (tops ? (tops[(i & 1) | (outer ? 2 : 0)] as number) : yt - j) : y0;
      const r = outer ? rOut : rIn;
      const a = vert(k, r, y);
      const b = vert(k + 1, r, y);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const sj = len > 0 ? j / len : 0;
      const t = i & 1 ? s1 - sj : s0 + sj;
      const jit = st.jitter;
      c.push([
        a[0] + (b[0] - a[0]) * t + (rng.next() - 0.5) * jit,
        y + (isTop ? (rng.next() - 0.5) * jit : 0),
        a[1] + (b[1] - a[1]) * t + (rng.next() - 0.5) * jit,
      ]);
    }
    mb.hexa(c, { bevel, mat, top });
  };

  // Footing ring, sunk into the ground.
  for (let k = 0; k < N; k++) {
    segment(
      k,
      0,
      1,
      -RUIN_SINK_M,
      footH,
      outerR + st.footProj,
      outerR - inset,
      M.structure,
      M.structure,
      null,
      st.bevel,
    );
  }

  // Break line round the crown: periodic, with one deep fall on a random side.
  const br = rng.fork(3);
  const level = Ht - (Ht - footH) * st.damage * br.range(0.15, 0.55);
  const waves = [1, 2, 3].map((f) => ({
    f,
    a: br.range(0.2, 1) * (Ht - footH) * 0.06 * st.damage * 3,
    p: br.range(0, 6.3),
  }));
  const fallAt = br.range(0, 2 * Math.PI);
  const fallDepth = (Ht - footH) * st.damage * br.range(0.2, 0.7);
  const fallW = br.range(0.5, 1.3);
  const breakAt = (phi: number): number => {
    let b = level;
    for (const w of waves) b += w.a * Math.sin(w.f * phi + w.p);
    const d = Math.abs(Math.atan2(Math.sin(phi - fallAt), Math.cos(phi - fallAt))) / fallW;
    if (d < 1) b -= fallDepth * (1 - d * d);
    return b;
  };

  // Doorway on the front, the side facing +z: a model's forward (decision
  // 2026-12-09-model-placement-and-lod), so worldgen's yaw turns the door.
  let doorSide = 0;
  let best = -Infinity;
  for (let k = 0; k < N; k++) {
    const z = (vert(k, 1, 0)[1] + vert(k + 1, 1, 0)[1]) / 2;
    if (z > best) {
      best = z;
      doorSide = k;
    }
  }
  const doorTop = footH + Math.max(2.2, Math.min(3.4, (Ht - footH) * 0.2));
  const doorFrac = Math.min(0.6, 1.3 / sideLen);
  const slits = new Set<string>();
  for (let i = 0, ns = rng.int(0, 4); i < ns; i++) {
    slits.add(`${rng.int(0, N - 1)},${rng.int(Math.ceil(n * 0.35), n - 2)}`);
  }

  const present = new Set<string>();
  const ringY = st.inlayAt.map((f) => footH + f * (Ht - footH));
  for (let c = 0; c < n; c++) {
    const yb = footH + c * h;
    const yt = yb + h;
    const cands: { k: number; s0: number; s1: number; key: string; phi: number; b: number }[] = [];
    for (let k = 0; k < N; k++) {
      let pieces: [number, number][] = [];
      for (let s = 0; s < segs; s++) pieces.push([s / segs, (s + 1) / segs]);
      if (k === doorSide && yt <= doorTop + 0.01) {
        const a = (1 - doorFrac) / 2;
        pieces = [
          [0, a],
          [1 - a, 1],
        ];
      }
      if (slits.has(`${k},${c}`)) pieces = pieces.length > 1 ? [pieces[0] as [number, number]] : [];
      for (const [s0, s1] of pieces) {
        const key = `${k},${s0.toFixed(3)}`;
        if (
          c > 0 &&
          !present.has(`${c - 1}:${key}`) &&
          !(k === doorSide && yb <= doorTop + h + 0.01)
        ) {
          continue;
        }
        const [mx, mz] = midpoint(vert(k, outerR, yb), vert(k + 1, outerR, yb), (s0 + s1) / 2);
        const phi = Math.atan2(mz, mx);
        const b = breakAt(phi);
        if (b < yb + h * 0.5) continue;
        cands.push({ k, s0, s1, key, phi, b });
      }
    }
    // High up, a lone stack of blocks does not survive: each needs a neighbour in its course.
    const step = (2 * Math.PI) / (N * segs);
    const kept =
      c < 3
        ? cands
        : cands.filter((a) =>
            cands.some(
              (o) =>
                o !== a &&
                Math.abs(Math.atan2(Math.sin(o.phi - a.phi), Math.cos(o.phi - a.phi))) < step * 1.3,
            ),
          );
    for (const { k, s0, s1, key, b } of kept) {
      {
        let tops: number[] | null = null;
        if (b < yt + h * 0.5 && rng.chance(0.7)) {
          const drop = () => yt - h * rng.range(0.1, 0.5);
          tops = [yt, yt, yt, yt].map((v) => (rng.chance(0.5) ? drop() : v - st.joint / 2));
        }
        segment(
          k,
          s0,
          s1,
          yb,
          yt,
          outerR,
          outerR - inset,
          M.structure,
          tops ? M.brokenCore : M.structure,
          tops,
          tops ? Math.min(st.bevel, 0.025) : st.bevel,
        );
        present.add(`${c}:${key}`);
        // Inlay ring on the outer face where it crosses this course.
        for (const ry of ringY) {
          const rTop = ry + st.inlayH;
          if (ry >= yb && rTop <= yt && !tops) {
            segment(
              k,
              s0 + 0.02,
              s1 - 0.02,
              ry - st.joint / 2,
              rTop + st.joint / 2,
              outerR + 0.02,
              outerR - 0.02,
              M.inlay,
              M.inlay,
              null,
              0.006,
            );
          }
        }
        if (c === n - 1 && !tops && st.copingH > 0) {
          segment(
            k,
            s0,
            s1,
            yt,
            yt + st.copingH,
            outerR + st.copingProj,
            outerR - inset * 0.6,
            M.structure,
            M.structure,
            null,
            st.bevel,
          );
        }
      }
    }
  }
  // Lintel over the door: a panel-faced beam across the opening.
  const lintelB = doorTop;
  const [dx, dz] = midpoint(vert(doorSide, outerR, 0), vert(doorSide + 1, outerR, 0), 0.5);
  if (breakAt(Math.atan2(dz, dx)) > lintelB + h) {
    const a = (1 - doorFrac) / 2;
    segment(
      doorSide,
      a - 0.06,
      1 - a + 0.06,
      lintelB - 0.02,
      lintelB + Math.min(0.35, h * 0.6),
      outerR + 0.04,
      outerR - 0.1,
      M.panel,
      M.panel,
      null,
      0.015,
    );
  }
  rubble(mb, st, rng.fork(4), Math.round(st.damage * 10), outerR, outerR, [
    sideLen / segs,
    h,
    wallT,
  ]);
  return mb;
}

function midpoint(a: [number, number], b: [number, number], t: number): [number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
