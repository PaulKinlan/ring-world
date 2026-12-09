// Straight runs of masonry or cast lifts along x, shared by the wall and the arch piers, plus
// the inlay (bands and glyph script) and fallen rubble every piece uses.
import { type MeshBuilder, orientedBox, RUIN_MATERIAL, type Vec3 } from './mesh.ts';
import { makeRng, noise1, type Rng } from './rng.ts';
import type { RuinStyle } from './style.ts';

const M = RUIN_MATERIAL;

/** Height of the surviving structure at x; at or above the design top means intact there. */
export type BreakFn = (x: number) => number;

export interface RunSpec {
  x0: number;
  x1: number;
  /** Bottom and design top of the run. */
  y0: number;
  y1: number;
  /** Full thickness (z) at height y, centred on z = 0. */
  thickAt: (y: number) => number;
  breakAt: BreakFn;
  /** Coping slabs on the parts that reach the design top. */
  coping: boolean;
  /** Inlay band heights in metres (absolute y). */
  inlayY: readonly number[];
  /** Records what was built; inlay is laid on it. A fresh one is used when absent. */
  solid?: Solid;
}

/** Where solid surface stands, so inlay is only laid on stone that is really there. */
export class Solid {
  private readonly rects: { x0: number; x1: number; y0: number; y1: number }[] = [];
  add(x0: number, x1: number, y0: number, y1: number): void {
    this.rects.push({ x0, x1, y0, y1 });
  }
  /** True when the column at x is solid from ya to yb. */
  covers(x: number, ya: number, yb: number): boolean {
    for (let y = ya; y <= yb + 1e-9; y += Math.max(0.02, (yb - ya) / 6)) {
      if (!this.rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 - 1e-6 && y <= r.y1 + 1e-6)) {
        return false;
      }
    }
    return true;
  }
}

/** Ends of a block's top edge when they differ from its bottom (a block cut to a curve). */
export interface Slant {
  aTop: number;
  bTop: number;
}

/** Smallest piece of a broken block worth keeping, metres. */
const MIN_PIECE = 0.12;

/**
 * One block from xa to xb, yb to yt, centred on z = 0 with the given thickness profile.
 * `tops` lowers the four top corners, ordered (x0 back, x1 back, x0 front, x1 front); a block
 * with lowered corners is broken and its top shows the broken core.
 */
export function block(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: Rng,
  xa: number,
  xb: number,
  yb: number,
  yt: number,
  thickAt: (y: number) => number,
  tops: readonly number[] | null,
  bevel: number,
  slant?: Slant,
): void {
  const j = st.joint / 2;
  const y0 = yb + j;
  const y1 = yt - j;
  const jit = st.jitter;
  // Rough ashlar: each face of a block stands a little in or out of the wall plane.
  const faceOut = [(rng.next() - 0.5) * jit * 1.5, (rng.next() - 0.5) * jit * 1.5];
  const c: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const top = (i & 2) !== 0;
    const front = (i & 4) !== 0;
    const x = i & 1 ? (top && slant ? slant.bTop : xb) - j : (top && slant ? slant.aTop : xa) + j;
    const y = top ? (tops ? Math.min(y1, tops[(i & 1) | (front ? 2 : 0)] as number) : y1) : y0;
    const half = thickAt(y) / 2 + (faceOut[front ? 1 : 0] as number);
    c.push([
      x + (rng.next() - 0.5) * jit,
      y + (top ? (rng.next() - 0.5) * jit : 0),
      (front ? half : -half) + (rng.next() - 0.5) * jit * 0.5,
    ]);
  }
  mb.hexa(c, {
    bevel: tops ? Math.min(bevel, 0.025) : bevel,
    mat: M.structure,
    top: tops ? M.brokenCore : M.structure,
  });
}

/**
 * A cast piece cut by the break line: its top follows the break, roughened. Returns the
 * height it reached (yt when intact), or -Infinity when nothing survived.
 */
export function castPiece(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: Rng,
  xa: number,
  xb: number,
  yb: number,
  yt: number,
  thickAt: (y: number) => number,
  breakAt: BreakFn,
  slant?: Slant,
): number {
  if (xb - xa - st.joint < MIN_PIECE) return -Infinity;
  const bl = breakAt(xa);
  const br = breakAt(xb);
  if (bl >= yt && br >= yt) {
    block(mb, st, rng, xa, xb, yb, yt, thickAt, null, st.bevel, slant);
    return yt;
  }
  if (Math.max(Math.min(bl, yt), Math.min(br, yt)) - yb < MIN_PIECE) return -Infinity;
  const jag = Math.min(0.12, (yt - yb) * 0.2);
  const floor = yb + MIN_PIECE * 0.7;
  const t = (b: number) => Math.max(floor, Math.min(yt, b) + (rng.next() - 0.5) * 2 * jag);
  const tops = [t(bl), t(br), t(bl), t(br)];
  block(mb, st, rng, xa, xb, yb, yt, thickAt, tops, st.bevel, slant);
  return Math.max(...tops);
}

/**
 * A masonry block: present while the break line clears its middle and the course below holds
 * it up. Blocks near the break lose a corner. Returns whether it was placed.
 */
export function masonryBlock(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: Rng,
  xa: number,
  xb: number,
  yb: number,
  yt: number,
  thickAt: (y: number) => number,
  breakAt: BreakFn,
  slant?: Slant,
): 'intact' | 'chipped' | 'gone' {
  const b = breakAt((xa + xb) / 2);
  const h = yt - yb;
  if (b < yb + h * 0.5) return 'gone';
  if (b >= yt + h * 0.6 || !rng.chance(0.65)) {
    block(mb, st, rng, xa, xb, yb, yt, thickAt, null, st.bevel, slant);
    return b >= yt ? 'intact' : 'chipped';
  }
  // Knock off one top corner or a whole top edge.
  const tops = [yt, yt, yt, yt];
  const k = rng.int(0, 5);
  const drop = () => yt - h * rng.range(0.15, 0.45);
  if (k < 4) tops[k] = drop();
  else if (k === 4) {
    tops[0] = drop();
    tops[2] = drop();
  } else {
    tops[1] = drop();
    tops[3] = drop();
  }
  block(mb, st, rng, xa, xb, yb, yt, thickAt, tops, st.bevel, slant);
  return 'chipped';
}

/** Edges of the pieces of one course, staggered on odd courses, ends flush with the run. */
export function courseEdges(x0: number, x1: number, n: number, odd: boolean): number[] {
  const bl = (x1 - x0) / n;
  const edges = [x0];
  let x = x0 + (odd && n >= 2 ? bl / 2 : bl);
  while (x < x1 - 1e-6) {
    edges.push(x);
    x += bl;
  }
  edges.push(x1);
  return edges;
}

export function buildRun(mb: MeshBuilder, st: RuinStyle, rng: Rng, spec: RunSpec): void {
  const { x0, x1, y0, y1, thickAt, breakAt } = spec;
  if (y1 - y0 < MIN_PIECE) return;
  const L = x1 - x0;
  const cast = st.construction === 'cast';
  const unitH = cast ? st.liftH : st.courseH;
  const n = Math.max(1, Math.round((y1 - y0) / unitH));
  const h = (y1 - y0) / n;
  const solid = spec.solid ?? new Solid();
  let below: [number, number][] = [[x0, x1]];
  for (let k = 0; k < n; k++) {
    const yb = y0 + k * h;
    const yt = yb + h;
    const placed: [number, number][] = [];
    let edges: number[];
    if (cast) {
      const segs = Math.max(1, Math.round((st.castSegs * L) / 4));
      const whole = minBreak(breakAt, x0, x1) >= yt;
      // A broken lift splits into narrow fracture strips along the break.
      edges = courseEdges(x0, x1, whole ? segs : Math.max(segs, Math.round(L / 0.4)), false);
    } else {
      edges = courseEdges(x0, x1, Math.max(1, Math.round(L / st.blockLen)), k % 2 === 1);
    }
    for (let e = 0; e + 1 < edges.length; e++) {
      const xa = edges[e] as number;
      const xb = edges[e + 1] as number;
      // Nothing floats: a piece needs most of its length on the course below.
      if (supported(below, xa, xb) < 0.45) continue;
      let intact: boolean;
      if (cast) {
        const reached = castPiece(mb, st, rng, xa, xb, yb, yt, thickAt, breakAt);
        if (reached === -Infinity) continue;
        intact = reached >= yt;
        solid.add(xa, xb, yb, intact ? yt : yb + (yt - yb) * 0.3);
        if (intact) castPanels(mb, st, xa, xb, yb, yt, thickAt);
      } else {
        const r = masonryBlock(mb, st, rng, xa, xb, yb, yt, thickAt, breakAt);
        if (r === 'gone') continue;
        intact = r === 'intact';
        solid.add(xa, xb, yb, intact ? yt : yb + (yt - yb) * 0.5);
        if (intact && st.plaqueChance > 0 && rng.chance(st.plaqueChance)) {
          plaque(mb, st, rng, xa, xb, yb, yt, thickAt);
        }
      }
      placed.push([xa, xb]);
      if (intact && k === n - 1 && spec.coping && st.copingH > 0) {
        coping(mb, st, xa, xb, yt, thickAt(yt));
      }
    }
    below = placed;
  }
  for (const y of spec.inlayY) inlayBand(mb, st, rng, x0, x1, y, thickAt, solid);
}

export function supported(below: readonly [number, number][], xa: number, xb: number): number {
  let o = 0;
  for (const [a, b] of below) o += Math.max(0, Math.min(b, xb) - Math.max(a, xa));
  return o / (xb - xa);
}

function minBreak(breakAt: BreakFn, x0: number, x1: number): number {
  let m = Infinity;
  for (let i = 0; i <= 8; i++) m = Math.min(m, breakAt(x0 + ((x1 - x0) * i) / 8));
  return m;
}

/** Raised panels on both faces of an intact cast lift. */
export function castPanels(
  mb: MeshBuilder,
  st: RuinStyle,
  xa: number,
  xb: number,
  yb: number,
  yt: number,
  thickAt: (y: number) => number,
): void {
  const cols = Math.max(1, Math.round((st.panelCols * (xb - xa)) / 4));
  const margin = Math.min(0.22, (yt - yb) * 0.15);
  const w = (xb - xa) / cols;
  for (let i = 0; i < cols; i++) {
    const pa = xa + i * w + margin;
    const pb = xa + (i + 1) * w - margin;
    if (pb - pa < 0.3) continue;
    for (const side of [-1, 1])
      slabOnFace(mb, pa, pb, yb + margin, yt - margin, side, 0.028, thickAt, M.panel, 0.012);
  }
}

/** A carved plaque on the front of a block. */
function plaque(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: Rng,
  xa: number,
  xb: number,
  yb: number,
  yt: number,
  thickAt: (y: number) => number,
): void {
  const m = Math.min(0.12, (yt - yb) * 0.2);
  const side = rng.chance(0.5) ? 1 : -1;
  slabOnFace(
    mb,
    xa + m + st.joint,
    xb - m - st.joint,
    yb + m,
    yt - m,
    side,
    0.02,
    thickAt,
    M.panel,
    0.008,
  );
}

/**
 * A thin slab standing proud of a wall face (side +1 front, -1 back). It is sunk 1 cm into the
 * wall so its back never shows and never shares a plane with the face.
 */
export function slabOnFace(
  mb: MeshBuilder,
  xa: number,
  xb: number,
  ya: number,
  yb: number,
  side: number,
  proud: number,
  thickAt: (y: number) => number,
  mat: (typeof RUIN_MATERIAL)[keyof typeof RUIN_MATERIAL],
  bevel: number,
  sink = 0.01,
): void {
  const c: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? xb : xa;
    const y = i & 2 ? yb : ya;
    const face = thickAt(y) / 2;
    const outer = (i & 4) !== 0;
    const d = outer ? face + proud : face - sink;
    c.push([x, y, side * d]);
  }
  mb.hexa(c, { bevel, mat });
}

/** Coping slab over an intact top, standing out from both faces. */
export function coping(
  mb: MeshBuilder,
  st: RuinStyle,
  xa: number,
  xb: number,
  y: number,
  thick: number,
) {
  const j = st.joint / 2;
  const half = thick / 2 + st.copingProj;
  const c: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    c.push([i & 1 ? xb - j : xa + j, i & 2 ? y + st.copingH : y + j, i & 4 ? half : -half]);
  }
  mb.hexa(c, { bevel: Math.min(st.bevel * 1.3, st.copingH * 0.3), mat: M.structure });
}

/** Strokes of one culture's glyphs: each glyph is 2-4 bars on a 3 x 3 grid. */
function glyphAlphabet(seed: number): number[][][] {
  const r = makeRng(seed);
  const n = r.int(8, 12);
  const bars: number[][] = [];
  // Horizontal bars [x0, y0, x1, y1] on the grid, then vertical ones.
  for (let y = 0; y <= 2; y++) for (let x = 0; x < 2; x++) bars.push([x, y, x + 1, y]);
  for (let x = 0; x <= 2; x++) for (let y = 0; y < 2; y++) bars.push([x, y, x, y + 1]);
  const alphabet: number[][][] = [];
  for (let g = 0; g < n; g++) {
    const k = r.int(2, 4);
    const used = new Set<number>();
    const glyph: number[][] = [];
    while (glyph.length < k) {
      const b = r.int(0, bars.length - 1);
      if (used.has(b)) continue;
      used.add(b);
      glyph.push(bars[b] as number[]);
    }
    alphabet.push(glyph);
  }
  return alphabet;
}

/** An inlay band at height y on both faces, broken where the wall is. */
export function inlayBand(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: Rng,
  x0: number,
  x1: number,
  y: number,
  thickAt: (y: number) => number,
  solid: Solid,
): void {
  const glyphs = st.inlay === 'glyph';
  const bandH = glyphs ? Math.max(0.3, st.inlayH * 2.2) : st.inlayH;
  const top = y + bandH;
  // Pieces of the band that survive.
  const step = 0.2;
  const spans: [number, number][] = [];
  let start: number | null = null;
  for (let x = x0 + 0.05; x <= x1 - 0.05 + 1e-9; x += step) {
    const ok = solid.covers(x, y, top + 0.03);
    if (ok && start === null) start = x;
    if (!ok && start !== null) {
      if (x - step - start > 0.3) spans.push([start, x - step]);
      start = null;
    }
  }
  if (start !== null && x1 - 0.05 - start > 0.3) spans.push([start, x1 - 0.05]);
  if (!glyphs) {
    for (const [a, b] of spans) {
      for (const side of [-1, 1])
        slabOnFace(mb, a, b, y, top, side, 0.018, thickAt, M.inlay, 0.006);
    }
    return;
  }
  const alphabet = glyphAlphabet(st.glyphSeed);
  const line = 0.035;
  const g = bandH - 4 * line; // glyph height inside the frame lines
  const cellW = g * 0.75;
  const stroke = Math.max(0.03, g * 0.17);
  for (const [a, b] of spans) {
    for (const side of [-1, 1]) {
      slabOnFace(mb, a, b, y, y + line, side, 0.016, thickAt, M.inlay, 0);
      slabOnFace(mb, a, b, top - line, top, side, 0.016, thickAt, M.inlay, 0);
      const count = Math.floor((b - a - 0.1) / (cellW * 1.3));
      const pad = (b - a - count * cellW * 1.3) / 2;
      for (let i = 0; i < count; i++) {
        const glyph = alphabet[rng.int(0, alphabet.length - 1)] as number[][];
        const gx = a + pad + i * cellW * 1.3 + cellW * 0.15;
        const gy = y + 2 * line;
        for (const [bx0, by0, bx1, by1] of glyph as [number, number, number, number][]) {
          const sx = (bx0 / 2) * cellW;
          const sy = (by0 / 2) * g;
          const ex = (bx1 / 2) * cellW;
          const ey = (by1 / 2) * g;
          const xa = gx + Math.min(sx, ex) - stroke / 2;
          const xb = gx + Math.max(sx, ex) + stroke / 2;
          const ya = gy + Math.min(sy, ey) - stroke / 2;
          const yb = gy + Math.max(sy, ey) + stroke / 2;
          // Mirror on the back face so the script reads the same way from both sides.
          const [ma, mbx] = side > 0 ? [xa, xb] : [a + b - xb, a + b - xa];
          slabOnFace(
            mb,
            ma,
            mbx,
            Math.max(ya, y + line + 0.005),
            Math.min(yb, top - line - 0.005),
            side,
            // Crossing strokes stand at different depths so no two share a corner.
            bx0 === bx1 ? 0.014 : 0.012,
            thickAt,
            M.inlay,
            0,
            bx0 === bx1 ? 0.013 : 0.01,
          );
        }
      }
    }
  }
}

/** Fallen blocks lying round a piece, outside the rectangle |x| < hx, |z| < hz. */
export function rubble(
  mb: MeshBuilder,
  st: RuinStyle,
  rng: Rng,
  count: number,
  hx: number,
  hz: number,
  size: Vec3,
): void {
  if (!st.rubble) return;
  for (let i = 0; i < count; i++) {
    const s = rng.range(0.45, 1);
    const sz: Vec3 = [size[0] * s, size[1] * rng.range(0.6, 1), size[2] * rng.range(0.5, 1)];
    let x = 0;
    let z = 0;
    // Mostly along the long faces, where a fallen wall lands.
    if (rng.chance(0.8)) {
      x = rng.range(-hx, hx);
      z = (rng.chance(0.5) ? 1 : -1) * (hz + rng.range(0.3, 2.2));
    } else {
      x = (rng.chance(0.5) ? 1 : -1) * (hx + rng.range(0.3, 1.5));
      z = rng.range(-hz - 1, hz + 1);
    }
    const tumbled = rng.chance(0.35);
    const pitch = tumbled ? rng.range(-0.9, 0.9) : rng.range(-0.12, 0.12);
    const roll = tumbled ? rng.range(-0.9, 0.9) : rng.range(-0.12, 0.12);
    const yaw = rng.range(0, Math.PI);
    const sink = rng.range(0.15, 0.4) * sz[1];
    const y = (tumbled ? Math.max(sz[0], sz[1], sz[2]) * 0.35 : sz[1] * 0.5) - sink;
    mb.hexa(orientedBox([x, y, z], sz, yaw, pitch, roll), {
      bevel: Math.min(st.bevel, 0.04),
      mat: M.structure,
      top: rng.chance(0.4) ? M.brokenCore : M.structure,
    });
  }
}

/**
 * The break line along a run: a general level, a slope, one or two notches, and rough noise.
 * Values at or above `design` are intact.
 */
export function breakProfile(rng: Rng, design: number, floor: number, damage: number): BreakFn {
  const span = design - floor;
  const level = design + span * (0.25 - damage * rng.range(0.45, 1.05));
  const slope = rng.range(-0.9, 0.9) * damage * (span / 4);
  const notches: { x: number; depth: number; width: number }[] = [];
  const nn = damage > 0.35 ? rng.int(1, 2) : rng.int(0, 1);
  for (let i = 0; i < nn; i++) {
    notches.push({
      x: rng.range(-3, 3),
      depth: span * damage * rng.range(0.3, 0.8),
      width: rng.range(0.6, 2.2),
    });
  }
  const ns = rng.int(1, 1 << 30);
  const rough = span * (0.05 + 0.12 * damage);
  return (x: number) => {
    let h = level + slope * x + rough * noise1(ns, x * 1.4) + rough * 0.4 * noise1(ns + 7, x * 4.1);
    for (const n of notches) {
      const d = Math.abs(x - n.x) / n.width;
      if (d < 1) h -= n.depth * (1 - d);
    }
    return Math.max(floor + 0.2, h);
  };
}
