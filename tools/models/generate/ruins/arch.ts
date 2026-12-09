// The arch: a gateway two modules wide (x from -4 to 4 m) with the wall's thickness, so it
// takes the place of two wall pieces in a line. Piers, a ring of voussoirs with a keystone,
// coursed spandrels cut to the curve, and one of three ways to have fallen.
import { MeshBuilder, RUIN_MATERIAL, type Vec3 } from './mesh.ts';
import { makeRng, mixSeed, noise1 } from './rng.ts';
import {
  type BreakFn,
  buildRun,
  castPanels,
  castPiece,
  coping,
  courseEdges,
  inlayBand,
  masonryBlock,
  rubble,
  Solid,
  supported,
} from './run.ts';
import { RUIN_MODULE_M, type RuinStyle } from './style.ts';
import { RUIN_SINK_M, thicknessFn } from './wall.ts';

const M = RUIN_MATERIAL;

type P2 = [number, number];

export function buildArch(st: RuinStyle): MeshBuilder {
  const rng = makeRng(mixSeed(st.seed, 0xa2c4));
  const mb = new MeshBuilder();
  const half = RUIN_MODULE_M; // two modules wide
  const T = st.wallThickness;
  const P = st.archPier;
  const w = half - P; // half the opening
  const s = Math.max(st.footH + 1.2, st.archSpring);
  const d = Math.min(st.archDepth, P - 0.15);
  // Intrados point and outward unit normal at t in [0, 1], left springing to right springing.
  let curve: (t: number) => { p: P2; n: P2 };
  switch (st.archShape) {
    case 'round':
      curve = (t) => {
        const a = Math.PI * (1 - t);
        return { p: [w * Math.cos(a), s + w * Math.sin(a)], n: [Math.cos(a), Math.sin(a)] };
      };
      break;
    case 'pointed': {
      const r = w * (1.25 + rng.next() * 0.4);
      const alpha = Math.acos((r - w) / r); // angle from each centre to the apex
      curve = (t) => {
        const left = t <= 0.5;
        const u = left ? t * 2 : (1 - t) * 2;
        const a = alpha * u; // 0 at springing, alpha at apex
        const cx = left ? -w + r : w - r;
        const nx = left ? -Math.cos(a) : Math.cos(a);
        return { p: [cx + r * nx, s + r * Math.sin(a)], n: [nx, Math.sin(a)] };
      };
      break;
    }
    case 'parabolic': {
      const rise = w * (1.2 + rng.next() * 0.5);
      curve = (t) => {
        const x = -w + 2 * w * t;
        const y = s + rise * (1 - (x / w) ** 2);
        const dy = (-2 * rise * x) / (w * w);
        const l = Math.hypot(dy, 1);
        return { p: [x, y], n: [-dy / l, 1 / l] };
      };
      break;
    }
    default: {
      // Flat (jack) arch: joints radiate from a point below.
      const cy = s - w * 1.6;
      const camber = 0.08;
      curve = (t) => {
        const x = -w + 2 * w * t;
        const y = s + camber * (1 - (x / w) ** 2);
        const l = Math.hypot(x, y - cy);
        return { p: [x, y], n: [x / l, (y - cy) / l] };
      };
    }
  }
  const ext = (t: number): P2 => {
    const { p, n } = curve(t);
    return [p[0] + n[0] * d, p[1] + n[1] * d];
  };
  // Arc length, to space voussoirs evenly.
  const samples = 64;
  const lens = [0];
  for (let i = 1; i <= samples; i++) {
    const a = curve((i - 1) / samples).p;
    const b = curve(i / samples).p;
    lens.push((lens[i - 1] as number) + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lens[samples] as number;
  const tAt = (frac: number): number => {
    const target = frac * total;
    for (let i = 1; i <= samples; i++) {
      if ((lens[i] as number) >= target) {
        const a = lens[i - 1] as number;
        const b = lens[i] as number;
        return (i - 1 + (target - a) / Math.max(1e-9, b - a)) / samples;
      }
    }
    return 1;
  };
  let nv = Math.round(
    total / (st.construction === 'cast' ? 0.9 : Math.max(0.45, st.courseH * 0.95)),
  );
  nv = Math.max(7, Math.min(19, nv | 1)); // odd, so there is a keystone
  const apexY = Math.max(...Array.from({ length: 33 }, (_, i) => ext(i / 32)[1]));
  const topY = apexY + Math.max(0.5, st.courseH * 1.2);

  // How it fell.
  const mode =
    st.damage < 0.3 ? 'top' : rng.pick(['top', 'side', 'crown'] as const, [0.3, 0.4, 0.3]);
  const side = rng.chance(0.5) ? 1 : -1;
  const cut = rng.range(0.5, 0.75); // voussoirs past this fraction (on `side`) are gone
  const crownGap = rng.int(1, 2);
  const ns = rng.int(1, 1 << 30);
  const rough = 0.25 + st.damage * 0.6;
  const topBreak: BreakFn = (x) =>
    topY +
    0.2 -
    st.damage * (topY - apexY + 0.6) * (0.5 + 0.5 * noise1(ns, x * 0.7)) +
    rough * 0.3 * noise1(ns + 3, x * 2.3);
  const breakAt: BreakFn = (x) => {
    let b = topBreak(x);
    if (mode === 'side' && x * side > 0) {
      const f = Math.min(1, (x * side) / w);
      b = Math.min(
        b,
        s +
          (topY - s) * (1 - f) * 0.9 +
          rough * noise1(ns + 9, x * 1.9) -
          (f > 0.8 ? s * 0.5 * st.damage : 0),
      );
    }
    if (mode === 'crown' && Math.abs(x) < w * 0.35)
      b = Math.min(b, apexY - 0.2 + rough * noise1(ns + 5, x * 2));
    return b;
  };
  const voussoirGone = (i: number): boolean => {
    const mid = (i + 0.5) / nv;
    if (mode === 'side') return (side > 0 ? mid : 1 - mid) > cut;
    if (mode === 'crown') return Math.abs(i - (nv - 1) / 2) < crownGap;
    return false;
  };

  const thickAt = thicknessFn(st, T, topY);
  // Footing and sill across the whole width.
  buildRun(
    mb,
    {
      ...st,
      courseH: st.footH + RUIN_SINK_M,
      liftH: st.footH + RUIN_SINK_M,
      panelCols: 0,
      plaqueChance: 0,
    },
    rng,
    {
      x0: -half,
      x1: half,
      y0: -RUIN_SINK_M,
      y1: st.footH,
      thickAt: () => T + 2 * st.footProj,
      breakAt: () => Infinity,
      coping: false,
      inlayY: [],
    },
  );
  const solid = new Solid();
  // Piers up to the springing.
  for (const sgn of [-1, 1]) {
    buildRun(mb, st, rng, {
      x0: sgn < 0 ? -half : w,
      x1: sgn < 0 ? -w : half,
      y0: st.footH,
      y1: s,
      thickAt,
      breakAt,
      coping: false,
      inlayY: [],
      solid,
    });
  }
  // Voussoirs.
  const j = st.joint / 2;
  for (let i = 0; i < nv; i++) {
    if (voussoirGone(i)) continue;
    const ta = tAt(i / nv);
    const tb = tAt((i + 1) / nv);
    const a = curve(ta).p;
    const b = curve(tb).p;
    const keystone = i === (nv - 1) / 2;
    const ea = ext(ta);
    const eb = ext(tb);
    const lift = keystone ? 0.12 : 0;
    // Pull each voussoir in along the curve to open the joints.
    const shrink = (p: P2, q: P2): [P2, P2] => {
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const l = Math.hypot(dx, dy) || 1;
      return [
        [p[0] + (dx / l) * j, p[1] + (dy / l) * j],
        [q[0] - (dx / l) * j, q[1] - (dy / l) * j],
      ];
    };
    const [ia, ib] = shrink(a, b);
    const [oa, ob] = shrink(ea, eb);
    if (lift) {
      oa[1] += lift;
      ob[1] += lift;
    }
    const pts: P2[] = [ia, ib, oa, ob];
    const c: Vec3[] = [];
    for (let k = 0; k < 8; k++) {
      const p = pts[k & 3] as P2;
      const half = thickAt(p[1]) / 2 + (keystone ? 0.04 : 0);
      c.push([p[0] + (rng.next() - 0.5) * st.jitter, p[1], k & 4 ? half : -half]);
    }
    mb.hexa(c, { bevel: st.bevel, mat: keystone ? M.panel : M.structure });
  }
  // Spandrel courses above the springing, cut to the extrados.
  const extX = (y: number): number => {
    // Left extrados x at height y (the curve is symmetric about x = 0).
    if (y >= apexY) return 0;
    let lo = 0;
    let hi = 0.5;
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2;
      if (ext(m)[1] < y) lo = m;
      else hi = m;
    }
    return Math.min(0, ext(lo)[0]);
  };
  const unitH = st.construction === 'cast' ? st.liftH : st.courseH;
  const nc = Math.max(2, Math.round((topY - s) / unitH));
  const h = (topY - s) / nc;
  const sideRun = (sgn: number, inner0: number, inner1: number) => ({ sgn, inner0, inner1 });
  let below: [number, number][] = [
    [-half, -w],
    [w, half],
  ];
  for (let c = 0; c < nc; c++) {
    const yb = s + c * h;
    const yt = yb + h;
    const placed: [number, number][] = [];
    const xb0 = extX(yb);
    const xb1 = extX(yt);
    const runs = [sideRun(-1, xb0, xb1), sideRun(1, -xb0, -xb1)];
    for (const run of runs) {
      // Bottom inner end and top inner end of this course on this side.
      const left = run.sgn < 0;
      const xa = left ? -half : Math.min(run.inner0, run.inner1);
      const xe = left ? Math.max(run.inner0, run.inner1) : half;
      const L = xe - xa;
      if (L < 0.25) continue;
      const nBlocks =
        st.construction === 'cast'
          ? Math.max(1, Math.round(L / 1.6))
          : Math.max(1, Math.round(L / st.blockLen));
      const edges = courseEdges(xa, xe, nBlocks, c % 2 === 1);
      for (let e = 0; e + 1 < edges.length; e++) {
        let a = edges[e] as number;
        let b = edges[e + 1] as number;
        // The block touching the curve has its inner end slanted to follow it.
        let slant: { aTop: number; bTop: number } | undefined;
        if (left && e === edges.length - 2) {
          b = run.inner0;
          slant = { aTop: a, bTop: run.inner1 };
          if (b - a < 0.2 && run.inner1 - a < 0.2) continue;
        }
        if (!left && e === 0) {
          a = run.inner0;
          slant = { aTop: run.inner1, bTop: b };
          if (b - a < 0.2 && b - run.inner1 < 0.2) continue;
        }
        if (
          supported(below, Math.min(a, slant?.aTop ?? a), Math.max(b, slant?.bTop ?? b)) < 0.3 &&
          c > 0
        )
          continue;
        if (c === 0 && !slant && supported(below, a, b) < 0.3) continue;
        let intact: boolean;
        if (st.construction === 'cast') {
          const r = castPiece(mb, st, rng, a, b, yb, yt, thickAt, breakAt, slant);
          if (r === -Infinity) continue;
          intact = r >= yt;
          if (intact && !slant) solid.add(a, b, yb, yt);
          if (intact && !slant) castPanels(mb, st, a, b, yb, yt, thickAt);
        } else {
          const r = masonryBlock(mb, st, rng, a, b, yb, yt, thickAt, breakAt, slant);
          if (r === 'gone') continue;
          intact = r === 'intact';
          if (intact && !slant) solid.add(a, b, yb, yt);
        }
        placed.push([Math.min(a, slant?.aTop ?? a), Math.max(b, slant?.bTop ?? b)]);
        if (intact && c === nc - 1 && st.copingH > 0) coping(mb, st, a, b, yt, thickAt(yt));
      }
    }
    // Voussoirs hold up what is above them.
    for (let i = 0; i < nv; i++) {
      if (voussoirGone(i)) continue;
      const ea = ext(tAt(i / nv));
      const eb = ext(tAt((i + 1) / nv));
      placed.push([Math.min(ea[0], eb[0]) - 0.3, Math.max(ea[0], eb[0]) + 0.3]);
    }
    below = placed;
  }
  // An inlay band across the top, where it survives.
  if (st.inlayAt.length > 0) {
    inlayBand(mb, st, rng, -half, half, apexY + (topY - apexY) * 0.15, thickAt, solid);
  }
  const fallen = Math.round(st.damage * 8) + (mode === 'top' ? 0 : 4);
  rubble(mb, st, rng.fork(5), fallen, half, T / 2 + st.footProj, [
    st.construction === 'cast' ? 1 : st.blockLen,
    unitH * 0.7,
    T,
  ]);
  return mb;
}
