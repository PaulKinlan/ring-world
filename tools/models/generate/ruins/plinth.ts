// The plinth: a stepped platform one or two modules square, centred on the origin, so it fills
// whole grid cells. Paved top with an inlay ring or glyph border, crowned by a broken column
// stub, an empty socket or nothing but the script; one corner may have slumped and fallen.
import { MeshBuilder, RUIN_MATERIAL, type RuinMaterialId, type Vec3 } from './mesh.ts';
import { makeRng, mixSeed } from './rng.ts';
import { rubble } from './run.ts';
import { RUIN_MODULE_M, type RuinStyle } from './style.ts';
import { RUIN_SINK_M } from './wall.ts';

const M = RUIN_MATERIAL;

export function buildPlinth(st: RuinStyle): MeshBuilder {
  const rng = makeRng(mixSeed(st.seed, 0x9117));
  const mb = new MeshBuilder();
  const F = RUIN_MODULE_M * st.plinthModules;
  const tiers = st.plinthTiers;
  const step = Math.min(st.plinthStep, (F / 2 - 0.6) / tiers);
  const tierH = st.plinthTierH;
  const j = st.joint / 2;
  // The slumped corner.
  const corner: [number, number] = [rng.chance(0.5) ? 1 : -1, rng.chance(0.5) ? 1 : -1];
  const slumpR = st.damage > 0.3 ? F * rng.range(0.2, 0.45) * st.damage * 1.4 : 0;
  const slump = (x: number, z: number): number => {
    if (slumpR <= 0) return 0;
    const d = Math.hypot(x - (corner[0] * F) / 2, z - (corner[1] * F) / 2);
    return Math.max(0, 1 - d / slumpR);
  };

  /** A slab from (x0, z0) to (x1, z1), y0 to y1, tilted down towards the slumped corner. */
  const slab = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    y0: number,
    y1: number,
    mat: RuinMaterialId,
    tier: number,
  ): boolean => {
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    const sl = slump(cx, cz);
    // Upper tiers lose their stones near the corner; lower ones sink and tilt.
    if (sl > 0.55 - tier * 0.12 && tier > 0) return false;
    const c: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? x1 - j : x0 + j;
      const z = i & 4 ? z1 - j : z0 + j;
      const top = (i & 2) !== 0;
      // The ground tier tilts in place; upper tiers settle whole.
      const sink = top || tier > 0 ? slump(x, z) * (y1 - y0) * 0.8 : 0;
      const y = (top ? y1 - j : y0 + j) - sink;
      const jit = st.jitter;
      c.push([
        x + (rng.next() - 0.5) * jit,
        y + (top ? (rng.next() - 0.5) * jit : 0),
        z + (rng.next() - 0.5) * jit,
      ]);
    }
    mb.hexa(c, { bevel: st.bevel, mat, top: sl > 0.2 ? M.brokenCore : mat });
    return true;
  };

  const stoneLen = st.construction === 'cast' ? F / 2 : Math.max(0.8, st.blockLen);
  for (let t = 0; t < tiers; t++) {
    const half = F / 2 - t * step;
    const y0 = t === 0 ? -RUIN_SINK_M : t * tierH;
    const y1 = (t + 1) * tierH;
    const top = t === tiers - 1;
    if (!top) {
      // A ring of edge stones; the middle is hidden under the next tier.
      const ring = Math.min(half, step + 0.45);
      const n = Math.max(1, Math.round((2 * half) / stoneLen));
      const len = (2 * half) / n;
      for (let i = 0; i < n; i++) {
        const a = -half + i * len;
        slab(a, -half, a + len, -half + ring, y0, y1, M.structure, t);
        slab(a, half - ring, a + len, half, y0, y1, M.structure, t);
      }
      const inner = half - ring;
      const m = Math.max(1, Math.round((2 * inner) / stoneLen));
      const lz = (2 * inner) / m;
      for (let i = 0; i < m; i++) {
        const a = -inner + i * lz;
        slab(-half, a, -half + ring, a + lz, y0, y1, M.structure, t);
        slab(half - ring, a, half, a + lz, y0, y1, M.structure, t);
      }
    } else {
      // Paved top.
      const n = Math.max(
        1,
        Math.round((2 * half) / (st.construction === 'cast' ? half : stoneLen)),
      );
      const len = (2 * half) / n;
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < n; k++) {
          const x0 = -half + i * len;
          const z0 = -half + k * len;
          // Cracked slabs: split in two, one half settled.
          if (rng.chance(0.15 * st.damage + 0.03)) {
            const along = rng.chance(0.5);
            const f = rng.range(0.35, 0.65);
            if (along) {
              slab(x0, z0, x0 + len * f, z0 + len, y0, y1, M.structure, t);
              slab(x0 + len * f, z0, x0 + len, z0 + len, y0 - 0.06, y1 - 0.06, M.structure, t);
            } else {
              slab(x0, z0, x0 + len, z0 + len * f, y0, y1, M.structure, t);
              slab(x0, z0 + len * f, x0 + len, z0 + len, y0 - 0.06, y1 - 0.06, M.structure, t);
            }
          } else slab(x0, z0, x0 + len, z0 + len, y0, y1, M.structure, t);
        }
      }
      riserPanels(mb, half, Math.max(y0, y1 - tierH), y1, slump);
      crown(mb, st, rng, half, y1, slump);
    }
  }
  rubble(mb, st, rng.fork(6), Math.round(st.damage * 7), F / 2, F / 2, [
    stoneLen * 0.7,
    tierH,
    stoneLen * 0.6,
  ]);
  return mb;
}

/** Dark panels set into the four faces of the top tier, where they have not slumped. */
function riserPanels(
  mb: MeshBuilder,
  half: number,
  y0: number,
  y1: number,
  slump: (x: number, z: number) => number,
): void {
  const m = Math.min(0.1, (y1 - y0) * 0.22);
  const inset = 0.3;
  const ya = y0 + m;
  const yb = y1 - m;
  if (yb - ya < 0.1) return;
  for (const [nx, nz] of [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ] as const) {
    const e0 = -half + inset;
    const e1 = half - inset;
    const at = (e: number): [number, number] => (nx === 0 ? [e, nz * half] : [nx * half, e]);
    if (slump(...at(e0)) > 0 || slump(...at(e1)) > 0) continue;
    const c: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      const along = i & 1 ? e1 : e0;
      const out = i & 4 ? half + 0.022 : half - 0.012;
      const y = i & 2 ? yb : ya;
      c.push(nx === 0 ? [along, y, nz * out] : [nx * out, y, along]);
    }
    mb.hexa(c, { bevel: 0.01, mat: M.panel });
  }
}

/** Inlay and the thing that once stood on the plinth. */
function crown(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: ReturnType<typeof makeRng>,
  half: number,
  y: number,
  slump: (x: number, z: number) => number,
): void {
  const strip = (x0: number, z0: number, x1: number, z1: number, h = 0.015) => {
    if (slump((x0 + x1) / 2, (z0 + z1) / 2) > 0.05) return;
    const c: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      c.push([i & 1 ? x1 : x0, i & 2 ? y + h : y - 0.02, i & 4 ? z1 : z0]);
    }
    mb.hexa(c, { bevel: 0, mat: M.inlay });
  };
  // Inlay border: a square ring, solid or broken into glyph-like dashes.
  const r = half * rng.range(0.62, 0.8);
  const wdt = Math.max(0.05, st.inlayH * 0.6);
  const dashes = st.plinthCrown === 'glyph-ring' || st.inlay === 'glyph';
  const sides: [number, number, number, number][] = [
    [-r, -r, r, -r + wdt],
    [-r, r - wdt, r, r],
    [-r, -r + wdt + 0.004, -r + wdt, r - wdt - 0.004],
    [r - wdt, -r + wdt + 0.004, r, r - wdt - 0.004],
  ];
  for (const [x0, z0, x1, z1] of sides) {
    if (!dashes) {
      strip(x0, z0, x1, z1);
      continue;
    }
    const alongX = x1 - x0 > z1 - z0;
    const L = alongX ? x1 - x0 : z1 - z0;
    let p = 0;
    while (p < L - 0.1) {
      const dash = rng.range(0.12, 0.5);
      const e = Math.min(L, p + dash);
      if (alongX) strip(x0 + p, z0, x0 + e, z1);
      else strip(x0, z0 + p, x1, z0 + e);
      // A crossing tick now and then, like a letter.
      if (rng.chance(0.35)) {
        const m = p + (e - p) / 2;
        const t = wdt * 2.2;
        if (alongX) strip(x0 + m - wdt / 2, z0 - t / 2, x0 + m + wdt / 2, z1 + t / 2);
        else strip(x0 - t / 2, z0 + m - wdt / 2, x1 + t / 2, z0 + m + wdt / 2);
      }
      p = e + rng.range(0.08, 0.25);
    }
  }
  if (st.plinthCrown === 'glyph-ring') return;
  const sides2 = rng.int(10, 16);
  const R = Math.min(r * 0.55, half * 0.35);
  const ring = (rad: number): [number, number][] =>
    Array.from({ length: sides2 }, (_, i) => {
      const a = (2 * Math.PI * i) / sides2;
      return [Math.cos(a) * rad, Math.sin(a) * rad];
    });
  if (st.plinthCrown === 'socket') {
    // A low collar with an inlay lip, empty: whatever stood here is gone.
    const gap = 0.004;
    for (let i = 0; i < sides2; i++) {
      const a0 = (2 * Math.PI * i) / sides2;
      const a1 = (2 * Math.PI * (i + 1)) / sides2;
      const c: Vec3[] = [];
      for (let b = 0; b < 8; b++) {
        const rad = b & 4 ? R * 1.15 : R * 0.8;
        const a = b & 1 ? a1 - gap / rad : a0 + gap / rad;
        c.push([Math.cos(a) * rad, b & 2 ? y + 0.28 : y - 0.02, Math.sin(a) * rad]);
      }
      mb.hexa(c, { bevel: 0.015, mat: M.structure, top: M.inlay });
    }
    return;
  }
  // Column stub: a base moulding, an inlay band and a shaft broken off at a slant.
  const base = ring(R * 1.25);
  mb.prism(
    base,
    y - 0.02,
    base.map(() => y + 0.22),
    y + 0.22,
    M.structure,
    M.structure,
  );
  const band = ring(R * 1.04);
  mb.prism(
    band,
    y + 0.2,
    band.map(() => y + 0.34),
    y + 0.34,
    M.inlay,
    M.inlay,
  );
  const shaft = ring(R);
  const H = rng.range(0.9, 3.2) * (1.2 - st.damage * 0.6);
  const tiltDir = rng.range(0, Math.PI * 2);
  const tilt = rng.range(0.15, 0.6);
  const tops = shaft.map(
    ([x, z]) =>
      y +
      0.3 +
      H +
      (x * Math.cos(tiltDir) + z * Math.sin(tiltDir)) * tilt +
      (rng.next() - 0.5) * 0.12,
  );
  mb.prism(shaft, y + 0.3, tops, y + 0.3 + H + rng.range(-0.05, 0.1), M.structure, M.brokenCore);
}
