// Deterministic procedural 4x4 Stamp & Stencil Kit atlas (`512x512` `r8unorm` = 256 KB VRAM).
// Generates all 16 closed motifs (8 Explorer Marks + 8 Builders' Script Glyphs) with crisp
// SDF geometry and deterministic mineral-grain edge stipple. Zero network assets, zero Math.random().
import {
  MARKING_ATLAS_COLS,
  MARKING_ATLAS_ROWS,
  MARKING_ATLAS_SIZE,
  type StampAtlasTexture,
} from './types.ts';
import { tryBakeStampAtlasWasm } from './wasm.ts';

function clamp01(x: number): number {
  return x <= 0 ? 0 : Math.min(x, 1);
}

/** Distance from `(px, py)` to line segment `(ax, ay)-(bx, by)`. */
function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 1e-12 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  return Math.sqrt(dx * dx + dy * dy);
}

function sdCircle(px: number, py: number, cx: number, cy: number, r: number): number {
  const dx = px - cx;
  const dy = py - cy;
  return Math.sqrt(dx * dx + dy * dy) - r;
}

function sdEllipse(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const ex = (px - cx) / rx;
  const ey = (py - cy) / ry;
  const k = Math.sqrt(ex * ex + ey * ey);
  return (k - 1) * Math.min(rx, ry);
}

function sdRing(
  px: number,
  py: number,
  cx: number,
  cy: number,
  r: number,
  halfThick: number,
): number {
  return Math.abs(sdCircle(px, py, cx, cy, r)) - halfThick;
}

function sdBox(px: number, py: number, cx: number, cy: number, hx: number, hy: number): number {
  const dx = Math.abs(px - cx) - hx;
  const dy = Math.abs(py - cy) - hy;
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(dx, dy), 0);
}

function sdWave(px: number, py: number, yOff: number, sinWave: number): number {
  const dx = Math.max(Math.abs(px) - 0.64, 0);
  const dy = py - (yOff + sinWave);
  return Math.sqrt(dx * dx + dy * dy) - 0.05;
}

/** Deterministic integer hash -> [0, 1] for tactile mineral-grain stipple. */
function grainHash(ix: number, iy: number, tile: number): number {
  let h = (ix * 374761393 + iy * 668265263 + tile * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

type TileSdfFn = (x: number, y: number) => number;

const TILE_SDFS: readonly TileSdfFn[] = [
  // 0: handprint — palm + 5 splayed finger capsules
  (x, y) => {
    let d = sdEllipse(x, y, 0.02, -0.22, 0.3, 0.28);
    d = Math.min(d, sdSegment(x, y, -0.25, -0.22, -0.56, 0.08) - 0.085); // thumb
    d = Math.min(d, sdSegment(x, y, -0.18, 0.02, -0.34, 0.56) - 0.072); // index
    d = Math.min(d, sdSegment(x, y, -0.02, 0.06, -0.04, 0.68) - 0.074); // middle
    d = Math.min(d, sdSegment(x, y, 0.14, 0.03, 0.22, 0.6) - 0.07); // ring
    d = Math.min(d, sdSegment(x, y, 0.27, -0.08, 0.48, 0.38) - 0.062); // pinky
    return d;
  },
  // 1: arrow — directional shaft + chevron head + tail fletching
  (x, y) => {
    let d = sdSegment(x, y, -0.66, 0.0, 0.56, 0.0) - 0.065;
    d = Math.min(d, sdSegment(x, y, 0.16, 0.38, 0.64, 0.0) - 0.065);
    d = Math.min(d, sdSegment(x, y, 0.16, -0.38, 0.64, 0.0) - 0.065);
    d = Math.min(d, sdSegment(x, y, -0.68, 0.22, -0.44, 0.0) - 0.05);
    d = Math.min(d, sdSegment(x, y, -0.68, -0.22, -0.44, 0.0) - 0.05);
    return d;
  },
  // 2: water-tally — 3 stacked wave curves + 3 vertical count ticks below
  (x, y) => {
    const sw = 0.075 * Math.sin(x * 7.2);
    let d = Math.min(sdWave(x, y, 0.42, sw), sdWave(x, y, 0.16, sw), sdWave(x, y, -0.1, sw));
    d = Math.min(d, sdSegment(x, y, -0.3, -0.36, -0.3, -0.66) - 0.048);
    d = Math.min(d, sdSegment(x, y, 0.0, -0.36, 0.0, -0.66) - 0.048);
    d = Math.min(d, sdSegment(x, y, 0.3, -0.36, 0.3, -0.66) - 0.048);
    return d;
  },
  // 3: camp-tally — pitched shelter chevron + hearth ember + ground line
  (x, y) => {
    let d = sdSegment(x, y, -0.62, -0.34, 0.0, 0.58) - 0.068;
    d = Math.min(d, sdSegment(x, y, 0.62, -0.34, 0.0, 0.58) - 0.068);
    d = Math.min(d, sdSegment(x, y, -0.7, -0.36, 0.7, -0.36) - 0.055);
    d = Math.min(d, sdCircle(x, y, 0.0, -0.05, 0.14));
    d = Math.min(d, sdSegment(x, y, -0.22, -0.58, 0.22, -0.58) - 0.045);
    return d;
  },
  // 4: danger-tally — warning triangle + exclamation mark
  (x, y) => {
    let d = sdSegment(x, y, 0.0, 0.66, -0.66, -0.5) - 0.062;
    d = Math.min(d, sdSegment(x, y, 0.0, 0.66, 0.66, -0.5) - 0.062);
    d = Math.min(d, sdSegment(x, y, -0.66, -0.5, 0.66, -0.5) - 0.062);
    d = Math.min(d, sdSegment(x, y, 0.0, 0.28, 0.0, -0.1) - 0.062);
    d = Math.min(d, sdCircle(x, y, 0.0, -0.31, 0.075));
    return d;
  },
  // 5: arch-motif — sweeping overhead ringworld arch + ground horizon + central star
  (x, y) => {
    const arch = Math.max(sdRing(x, y, 0.0, -0.32, 0.72, 0.068), -y - 0.34);
    const innerArch = Math.max(sdRing(x, y, 0.0, -0.32, 0.56, 0.032), -y - 0.34);
    let d = Math.min(arch, innerArch);
    d = Math.min(d, sdSegment(x, y, -0.74, -0.34, 0.74, -0.34) - 0.05);
    d = Math.min(d, sdCircle(x, y, 0.0, -0.02, 0.11));
    return d;
  },
  // 6: eclipse-motif — sun disk occluded by shadow square + 4 rays
  (x, y) => {
    const sun = sdCircle(x, y, 0.0, 0.0, 0.38);
    const shadowSq = sdBox(x, y, 0.08, 0.04, 0.22, 0.22);
    let d = Math.max(sun, -shadowSq);
    d = Math.min(d, sdSegment(x, y, 0.0, 0.52, 0.0, 0.74) - 0.046);
    d = Math.min(d, sdSegment(x, y, 0.0, -0.52, 0.0, -0.74) - 0.046);
    d = Math.min(d, sdSegment(x, y, -0.52, 0.0, -0.74, 0.0) - 0.046);
    d = Math.min(d, sdSegment(x, y, 0.52, 0.0, 0.74, 0.0) - 0.046);
    return d;
  },
  // 7: flora-silhouette — central stem + 5 angled leaves + root curl
  (x, y) => {
    let d = sdSegment(x, y, 0.0, -0.66, 0.0, 0.62) - 0.048;
    d = Math.min(d, sdSegment(x, y, 0.0, -0.26, -0.44, -0.02) - 0.062);
    d = Math.min(d, sdSegment(x, y, 0.0, -0.26, 0.44, -0.02) - 0.062);
    d = Math.min(d, sdSegment(x, y, 0.0, 0.08, -0.38, 0.34) - 0.058);
    d = Math.min(d, sdSegment(x, y, 0.0, 0.08, 0.38, 0.34) - 0.058);
    d = Math.min(d, sdEllipse(x, y, 0.0, 0.56, 0.13, 0.17));
    d = Math.min(d, sdSegment(x, y, -0.32, -0.66, 0.32, -0.66) - 0.042);
    return d;
  },
  // 8: glyph-water — Builders' diamond vessel + triple flow bars
  (x, y) => {
    const ax = Math.abs(x);
    const ay = Math.abs(y);
    let d = Math.abs(ax + ay - 0.66) * Math.SQRT1_2 - 0.052;
    d = Math.min(d, sdSegment(x, y, -0.34, 0.16, 0.34, 0.16) - 0.046);
    d = Math.min(d, sdSegment(x, y, -0.42, 0.0, 0.42, 0.0) - 0.046);
    d = Math.min(d, sdSegment(x, y, -0.34, -0.16, 0.34, -0.16) - 0.046);
    return d;
  },
  // 9: glyph-station — octagonal builder frame + crosshairs + central node
  (x, y) => {
    const outer =
      Math.max(Math.abs(x), Math.abs(y), (Math.abs(x) + Math.abs(y)) * Math.SQRT1_2) - 0.62;
    let d = Math.abs(outer) - 0.052;
    d = Math.min(d, sdSegment(x, y, -0.58, 0.0, -0.22, 0.0) - 0.046);
    d = Math.min(d, sdSegment(x, y, 0.22, 0.0, 0.58, 0.0) - 0.046);
    d = Math.min(d, sdSegment(x, y, 0.0, -0.58, 0.0, -0.22) - 0.046);
    d = Math.min(d, sdSegment(x, y, 0.0, 0.22, 0.0, 0.58) - 0.046);
    d = Math.min(d, sdCircle(x, y, 0.0, 0.0, 0.14));
    return d;
  },
  // 10: glyph-passage — twin portal pillars + lintel + forward chevron
  (x, y) => {
    let d = sdSegment(x, y, -0.48, -0.62, -0.48, 0.46) - 0.062;
    d = Math.min(d, sdSegment(x, y, 0.48, -0.62, 0.48, 0.46) - 0.062);
    d = Math.min(d, sdSegment(x, y, -0.56, 0.52, 0.56, 0.52) - 0.062);
    d = Math.min(d, sdSegment(x, y, -0.2, 0.04, 0.0, 0.26) - 0.052);
    d = Math.min(d, sdSegment(x, y, 0.2, 0.04, 0.0, 0.26) - 0.052);
    d = Math.min(d, sdSegment(x, y, 0.0, -0.46, 0.0, 0.22) - 0.048);
    return d;
  },
  // 11: glyph-plates — 4 orbital shadow-square plates along an arc
  (x, y) => {
    let d = sdBox(x, y, -0.5, -0.06, 0.12, 0.16);
    d = Math.min(d, sdBox(x, y, -0.17, 0.2, 0.12, 0.16));
    d = Math.min(d, sdBox(x, y, 0.17, 0.2, 0.12, 0.16));
    d = Math.min(d, sdBox(x, y, 0.5, -0.06, 0.12, 0.16));
    d = Math.min(d, Math.max(sdRing(x, y, 0.0, -0.68, 0.72, 0.036), -y - 0.32));
    return d;
  },
  // 12: glyph-foundation — stepped builder plinth + keystone triangle
  (x, y) => {
    let d = sdBox(x, y, 0.0, -0.48, 0.68, 0.08);
    d = Math.min(d, sdBox(x, y, 0.0, -0.22, 0.48, 0.08));
    d = Math.min(d, sdBox(x, y, 0.0, 0.04, 0.3, 0.08));
    d = Math.min(d, sdSegment(x, y, 0.0, 0.62, -0.26, 0.22) - 0.052);
    d = Math.min(d, sdSegment(x, y, 0.0, 0.62, 0.26, 0.22) - 0.052);
    d = Math.min(d, sdSegment(x, y, -0.26, 0.22, 0.26, 0.22) - 0.052);
    return d;
  },
  // 13: glyph-shelter — vaulted dome + grounded base + inner dot
  (x, y) => {
    let d = Math.max(sdRing(x, y, 0.0, -0.28, 0.6, 0.062), -y - 0.32);
    d = Math.min(d, sdSegment(x, y, -0.68, -0.34, 0.68, -0.34) - 0.058);
    d = Math.min(d, sdSegment(x, y, -0.34, -0.58, 0.34, -0.58) - 0.048);
    d = Math.min(d, sdCircle(x, y, 0.0, 0.02, 0.14));
    return d;
  },
  // 14: glyph-danger — split hexagonal sigil + diagonal fault stroke
  (x, y) => {
    const hex = Math.max(Math.abs(x) * 0.866 + Math.abs(y) * 0.5, Math.abs(y)) - 0.58;
    let d = Math.abs(hex) - 0.052;
    d = Math.min(d, sdSegment(x, y, -0.54, 0.52, 0.54, -0.52) - 0.058);
    d = Math.min(d, sdSegment(x, y, -0.18, -0.2, 0.22, 0.22) - 0.048);
    return d;
  },
  // 15: glyph-star — 8-pointed builder compass star + inner ring
  (x, y) => {
    let d = sdSegment(x, y, -0.68, 0.0, 0.68, 0.0) - 0.052;
    d = Math.min(d, sdSegment(x, y, 0.0, -0.68, 0.0, 0.68) - 0.052);
    d = Math.min(d, sdSegment(x, y, -0.46, -0.46, 0.46, 0.46) - 0.042);
    d = Math.min(d, sdSegment(x, y, -0.46, 0.46, 0.46, -0.46) - 0.042);
    d = Math.min(d, sdRing(x, y, 0.0, 0.0, 0.28, 0.048));
    return d;
  },
];

/**
 * Signed distance field for stamp index `0..15` in local tile coordinates `(x, y)` in `[-1, 1]^2`
 * (`+y` is up). Negative values are inside pigment; all geometry stays inside `[-0.82, 0.82]^2`.
 */
export function evaluateStampSdf(tileIndex: number, x: number, y: number): number {
  const fn = TILE_SDFS[tileIndex] ?? TILE_SDFS[15];
  return fn ? fn(x, y) : 1;
}

const MARGIN_SCALE = 0.92;

function coordToPxMin(c: number, cell: number): number {
  return Math.max(0, Math.floor((c * MARGIN_SCALE + 1) * 0.5 * cell));
}

function coordToPxMax(c: number, cell: number): number {
  return Math.min(cell - 1, Math.ceil((c * MARGIN_SCALE + 1) * 0.5 * cell));
}

function yToPyMin(yTop: number, cell: number): number {
  return Math.max(0, Math.floor((1 - yTop * MARGIN_SCALE) * 0.5 * cell));
}

function yToPyMax(yBot: number, cell: number): number {
  return Math.min(cell - 1, Math.ceil((1 - yBot * MARGIN_SCALE) * 0.5 * cell));
}

function rasterSegment(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
  pad: number,
): void {
  const expand = r + pad;
  const x0 = coordToPxMin(Math.min(ax, bx) - expand, cell);
  const x1 = coordToPxMax(Math.max(ax, bx) + expand, cell);
  const y0 = yToPyMin(Math.max(ay, by) + expand, cell);
  const y1 = yToPyMax(Math.min(ay, by) - expand, cell);
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const invDenom = denom > 1e-12 ? 1 / denom : 0;
  const maxDistSq = expand * expand;
  for (let py = y0; py <= y1; py++) {
    const pay = (nyArr[py] ?? 0) - ay;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const pax = (nxArr[px] ?? 0) - ax;
      let h = (pax * bax + pay * bay) * invDenom;
      if (h < 0) h = 0;
      else if (h > 1) h = 1;
      const dx = pax - bax * h;
      const dy = pay - bay * h;
      const dSq = dx * dx + dy * dy;
      if (dSq <= maxDistSq) {
        const d = Math.sqrt(dSq) - r;
        const idx = row + px;
        if (d < (buf[idx] ?? 10)) buf[idx] = d;
      }
    }
  }
}

function rasterCircle(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  r: number,
  pad: number,
): void {
  const expand = r + pad;
  const x0 = coordToPxMin(cx - expand, cell);
  const x1 = coordToPxMax(cx + expand, cell);
  const y0 = yToPyMin(cy + expand, cell);
  const y1 = yToPyMax(cy - expand, cell);
  const maxDistSq = expand * expand;
  for (let py = y0; py <= y1; py++) {
    const dy = (nyArr[py] ?? 0) - cy;
    const dySq = dy * dy;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const dx = (nxArr[px] ?? 0) - cx;
      const dSq = dx * dx + dySq;
      if (dSq <= maxDistSq) {
        const d = Math.sqrt(dSq) - r;
        const idx = row + px;
        if (d < (buf[idx] ?? 10)) buf[idx] = d;
      }
    }
  }
}

function rasterEllipse(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  pad: number,
): void {
  const x0 = coordToPxMin(cx - rx - pad, cell);
  const x1 = coordToPxMax(cx + rx + pad, cell);
  const y0 = yToPyMin(cy + ry + pad, cell);
  const y1 = yToPyMax(cy - ry - pad, cell);
  const invRx = 1 / rx;
  const invRy = 1 / ry;
  const minR = Math.min(rx, ry);
  for (let py = y0; py <= y1; py++) {
    const ey = ((nyArr[py] ?? 0) - cy) * invRy;
    const eySq = ey * ey;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const ex = ((nxArr[px] ?? 0) - cx) * invRx;
      const d = (Math.sqrt(ex * ex + eySq) - 1) * minR;
      const idx = row + px;
      if (d < (buf[idx] ?? 10)) buf[idx] = d;
    }
  }
}

function rasterBox(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  pad: number,
): void {
  const x0 = coordToPxMin(cx - hx - pad, cell);
  const x1 = coordToPxMax(cx + hx + pad, cell);
  const y0 = yToPyMin(cy + hy + pad, cell);
  const y1 = yToPyMax(cy - hy - pad, cell);
  for (let py = y0; py <= y1; py++) {
    const dy = Math.abs((nyArr[py] ?? 0) - cy) - hy;
    const oy = Math.max(dy, 0);
    const oySq = oy * oy;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const dx = Math.abs((nxArr[px] ?? 0) - cx) - hx;
      const ox = Math.max(dx, 0);
      const d = Math.sqrt(ox * ox + oySq) + Math.min(Math.max(dx, dy), 0);
      const idx = row + px;
      if (d < (buf[idx] ?? 10)) buf[idx] = d;
    }
  }
}

function rasterRing(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  r: number,
  halfThick: number,
  pad: number,
  clipYMin = -2,
): void {
  const outer = r + halfThick + pad;
  const inner = Math.max(0, r - halfThick - pad);
  const outerSq = outer * outer;
  const innerSq = inner * inner;
  const x0 = coordToPxMin(cx - outer, cell);
  const x1 = coordToPxMax(cx + outer, cell);
  const y0 = yToPyMin(cy + outer, cell);
  const y1 = yToPyMax(Math.max(cy - outer, clipYMin - pad), cell);
  for (let py = y0; py <= y1; py++) {
    const y = nyArr[py] ?? 0;
    const dy = y - cy;
    const dySq = dy * dy;
    const clipD = clipYMin > -1.5 ? clipYMin - y : -10;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const dx = (nxArr[px] ?? 0) - cx;
      const dSq = dx * dx + dySq;
      if (dSq > outerSq || dSq < innerSq) continue;
      const ringD = Math.abs(Math.sqrt(dSq) - r) - halfThick;
      const d = Math.max(ringD, clipD);
      const idx = row + px;
      if (d < (buf[idx] ?? 10)) buf[idx] = d;
    }
  }
}

function rasterWave(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  yOff: number,
  pad: number,
): void {
  const x0 = coordToPxMin(-0.64 - 0.05 - pad, cell);
  const x1 = coordToPxMax(0.64 + 0.05 + pad, cell);
  const y0 = yToPyMin(yOff + 0.075 + 0.05 + pad, cell);
  const y1 = yToPyMax(yOff - 0.075 - 0.05 - pad, cell);
  const expand = 0.05 + pad;
  const maxDistSq = expand * expand;
  for (let px = x0; px <= x1; px++) {
    const x = nxArr[px] ?? 0;
    const wy = yOff + 0.075 * Math.sin(x * 7.2);
    const dx = Math.max(Math.abs(x) - 0.64, 0);
    const dxSq = dx * dx;
    for (let py = y0; py <= y1; py++) {
      const dy = (nyArr[py] ?? 0) - wy;
      const dSq = dxSq + dy * dy;
      if (dSq <= maxDistSq) {
        const d = Math.sqrt(dSq) - 0.05;
        const idx = py * cell + px;
        if (d < (buf[idx] ?? 10)) buf[idx] = d;
      }
    }
  }
}

function rasterTileSdf(
  tileIndex: number,
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  pad: number,
): void {
  buf.fill(10);
  switch (tileIndex) {
    case 0:
      rasterEllipse(buf, nxArr, nyArr, cell, 0.02, -0.22, 0.3, 0.28, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.25, -0.22, -0.56, 0.08, 0.085, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.18, 0.02, -0.34, 0.56, 0.072, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.02, 0.06, -0.04, 0.68, 0.074, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.14, 0.03, 0.22, 0.6, 0.07, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.27, -0.08, 0.48, 0.38, 0.062, pad);
      return;
    case 1:
      rasterSegment(buf, nxArr, nyArr, cell, -0.66, 0.0, 0.56, 0.0, 0.065, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.16, 0.38, 0.64, 0.0, 0.065, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.16, -0.38, 0.64, 0.0, 0.065, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, 0.22, -0.44, 0.0, 0.05, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, -0.22, -0.44, 0.0, 0.05, pad);
      return;
    case 2:
      rasterWave(buf, nxArr, nyArr, cell, 0.42, pad);
      rasterWave(buf, nxArr, nyArr, cell, 0.16, pad);
      rasterWave(buf, nxArr, nyArr, cell, -0.1, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.3, -0.36, -0.3, -0.66, 0.048, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.36, 0.0, -0.66, 0.048, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.3, -0.36, 0.3, -0.66, 0.048, pad);
      return;
    case 3:
      rasterSegment(buf, nxArr, nyArr, cell, -0.62, -0.34, 0.0, 0.58, 0.068, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.62, -0.34, 0.0, 0.58, 0.068, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.7, -0.36, 0.7, -0.36, 0.055, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, -0.05, 0.14, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.22, -0.58, 0.22, -0.58, 0.045, pad);
      return;
    case 4:
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.66, -0.66, -0.5, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.66, 0.66, -0.5, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.66, -0.5, 0.66, -0.5, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.28, 0.0, -0.1, 0.062, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, -0.31, 0.075, pad);
      return;
    case 5:
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.32, 0.72, 0.068, pad, -0.34);
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.32, 0.56, 0.032, pad, -0.34);
      rasterSegment(buf, nxArr, nyArr, cell, -0.74, -0.34, 0.74, -0.34, 0.05, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, -0.02, 0.11, pad);
      return;
    case 6: {
      // Sun disk occluded by shadow square + 4 cardinal rays
      const expand = 0.38 + pad;
      const x0 = coordToPxMin(-expand, cell);
      const x1 = coordToPxMax(expand, cell);
      const y0 = yToPyMin(expand, cell);
      const y1 = yToPyMax(-expand, cell);
      for (let py = y0; py <= y1; py++) {
        const y = nyArr[py] ?? 0;
        const row = py * cell;
        for (let px = x0; px <= x1; px++) {
          const x = nxArr[px] ?? 0;
          const sun = Math.sqrt(x * x + y * y) - 0.38;
          if (sun > pad) continue;
          const d = Math.max(sun, -sdBox(x, y, 0.08, 0.04, 0.22, 0.22));
          buf[row + px] = d;
        }
      }
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.52, 0.0, 0.74, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.52, 0.0, -0.74, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.52, 0.0, -0.74, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.52, 0.0, 0.74, 0.0, 0.046, pad);
      return;
    }
    case 7:
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.66, 0.0, 0.62, 0.048, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.26, -0.44, -0.02, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.26, 0.44, -0.02, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.08, -0.38, 0.34, 0.058, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.08, 0.38, 0.34, 0.058, pad);
      rasterEllipse(buf, nxArr, nyArr, cell, 0.0, 0.56, 0.13, 0.17, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.32, -0.66, 0.32, -0.66, 0.042, pad);
      return;
    case 8: {
      const lim = 0.66 + (0.052 + pad) * Math.SQRT2;
      const x0 = coordToPxMin(-lim, cell);
      const x1 = coordToPxMax(lim, cell);
      const y0 = yToPyMin(lim, cell);
      const y1 = yToPyMax(-lim, cell);
      for (let py = y0; py <= y1; py++) {
        const ay = Math.abs(nyArr[py] ?? 0);
        const row = py * cell;
        for (let px = x0; px <= x1; px++) {
          const ax = Math.abs(nxArr[px] ?? 0);
          const d = Math.abs(ax + ay - 0.66) * Math.SQRT1_2 - 0.052;
          if (d <= pad) buf[row + px] = d;
        }
      }
      rasterSegment(buf, nxArr, nyArr, cell, -0.34, 0.16, 0.34, 0.16, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.42, 0.0, 0.42, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.34, -0.16, 0.34, -0.16, 0.046, pad);
      return;
    }
    case 9: {
      const lim = 0.62 + 0.052 + pad;
      const x0 = coordToPxMin(-lim, cell);
      const x1 = coordToPxMax(lim, cell);
      const y0 = yToPyMin(lim, cell);
      const y1 = yToPyMax(-lim, cell);
      for (let py = y0; py <= y1; py++) {
        const ay = Math.abs(nyArr[py] ?? 0);
        const row = py * cell;
        for (let px = x0; px <= x1; px++) {
          const ax = Math.abs(nxArr[px] ?? 0);
          const outer = Math.max(ax, ay, (ax + ay) * Math.SQRT1_2) - 0.62;
          const d = Math.abs(outer) - 0.052;
          if (d <= pad) buf[row + px] = d;
        }
      }
      rasterSegment(buf, nxArr, nyArr, cell, -0.58, 0.0, -0.22, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.22, 0.0, 0.58, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.58, 0.0, -0.22, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.22, 0.0, 0.58, 0.046, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, 0.0, 0.14, pad);
      return;
    }
    case 10:
      rasterSegment(buf, nxArr, nyArr, cell, -0.48, -0.62, -0.48, 0.46, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.48, -0.62, 0.48, 0.46, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.56, 0.52, 0.56, 0.52, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.2, 0.04, 0.0, 0.26, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.2, 0.04, 0.0, 0.26, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.46, 0.0, 0.22, 0.048, pad);
      return;
    case 11:
      rasterBox(buf, nxArr, nyArr, cell, -0.5, -0.06, 0.12, 0.16, pad);
      rasterBox(buf, nxArr, nyArr, cell, -0.17, 0.2, 0.12, 0.16, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.17, 0.2, 0.12, 0.16, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.5, -0.06, 0.12, 0.16, pad);
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.68, 0.72, 0.036, pad, -0.32);
      return;
    case 12:
      rasterBox(buf, nxArr, nyArr, cell, 0.0, -0.48, 0.68, 0.08, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.0, -0.22, 0.48, 0.08, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.0, 0.04, 0.3, 0.08, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.62, -0.26, 0.22, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.62, 0.26, 0.22, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.26, 0.22, 0.26, 0.22, 0.052, pad);
      return;
    case 13:
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.28, 0.6, 0.062, pad, -0.32);
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, -0.34, 0.68, -0.34, 0.058, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.34, -0.58, 0.34, -0.58, 0.048, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, 0.02, 0.14, pad);
      return;
    case 14: {
      const limX = (0.58 + 0.052 + pad) / 0.866;
      const limY = 0.58 + 0.052 + pad;
      const x0 = coordToPxMin(-limX, cell);
      const x1 = coordToPxMax(limX, cell);
      const y0 = yToPyMin(limY, cell);
      const y1 = yToPyMax(-limY, cell);
      for (let py = y0; py <= y1; py++) {
        const ay = Math.abs(nyArr[py] ?? 0);
        const row = py * cell;
        for (let px = x0; px <= x1; px++) {
          const ax = Math.abs(nxArr[px] ?? 0);
          const hex = Math.max(ax * 0.866 + ay * 0.5, ay) - 0.58;
          const d = Math.abs(hex) - 0.052;
          if (d <= pad) buf[row + px] = d;
        }
      }
      rasterSegment(buf, nxArr, nyArr, cell, -0.54, 0.52, 0.54, -0.52, 0.058, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.18, -0.2, 0.22, 0.22, 0.048, pad);
      return;
    }
    default:
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, 0.0, 0.68, 0.0, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.68, 0.0, 0.68, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.46, -0.46, 0.46, 0.46, 0.042, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.46, 0.46, 0.46, -0.46, 0.042, pad);
      rasterRing(buf, nxArr, nyArr, cell, 0.0, 0.0, 0.28, 0.048, pad);
      return;
  }
}

function clampAtlasSize(size: number): number {
  return Number.isFinite(size)
    ? Math.max(64, Math.min(1024, Math.floor(size / 4) * 4))
    : MARKING_ATLAS_SIZE;
}

/**
 * Pure TypeScript reference implementation of `buildStampAtlasTexture` used as a fallback on
 * runtimes without synchronous WASM instantiation (`workerd`) and as the parity baseline.
 */
export function buildStampAtlasTextureTs(size = MARKING_ATLAS_SIZE): StampAtlasTexture {
  const safeSize = clampAtlasSize(size);
  const cell = safeSize / MARKING_ATLAS_COLS;
  const data = new Uint8Array(safeSize * safeSize);
  const invCell = 1 / cell;
  const invMargin = 1 / MARGIN_SCALE;
  // Soft AA width plus slight stipple halo in normalized [-1, 1] tile coordinates.
  const aaWidth = Math.max(0.028, 2.2 * invCell);
  const halo = aaWidth * 1.8;
  const invAaRange = 1 / (aaWidth * 1.3);
  const aaEdge0 = -aaWidth * 0.4;
  const jitterScale = aaWidth * 1.45;

  const nxArr = new Float32Array(cell);
  const nyArr = new Float32Array(cell);
  for (let i = 0; i < cell; i++) {
    const t = (i + 0.5) * invCell;
    nxArr[i] = (2 * t - 1) * invMargin;
    nyArr[i] = (1 - 2 * t) * invMargin;
  }
  const tileDist = new Float32Array(cell * cell);

  for (let row = 0; row < MARKING_ATLAS_ROWS; row++) {
    const baseY = row * cell;
    for (let col = 0; col < MARKING_ATLAS_COLS; col++) {
      const baseX = col * cell;
      const tileIndex = row * MARKING_ATLAS_COLS + col;
      rasterTileSdf(tileIndex, tileDist, nxArr, nyArr, cell, halo);

      for (let py = 0; py < cell; py++) {
        const ny = nyArr[py] ?? 0;
        if (ny <= -1.0 || ny >= 1.0) continue;
        const srcRow = py * cell;
        const dstRow = (baseY + py) * safeSize + baseX;
        for (let px = 0; px < cell; px++) {
          const dist = tileDist[srcRow + px] ?? 10;
          if (dist > halo) continue;
          const nx = nxArr[px] ?? 0;
          if (nx <= -1.0 || nx >= 1.0) continue;
          // Mineral-grain edge stipple: crisp solid core with chalky, hand-applied rim.
          const grain =
            0.55 * grainHash(px, py, tileIndex) +
            0.45 * grainHash(px >> 1, py >> 1, tileIndex + 31);
          const jittered = dist + (grain - 0.5) * jitterScale;
          const t = clamp01((jittered - aaEdge0) * invAaRange);
          let alpha = 1 - t * t * (3 - 2 * t);
          if (alpha > 0.004) {
            alpha = clamp01(alpha * (0.84 + 0.16 * grain));
            data[dstRow + px] = Math.round(alpha * 255);
          }
        }
      }
    }
  }

  return { width: safeSize, height: safeSize, data };
}

/**
 * Generates a deterministic 4x4 `r8unorm` procedural stamp atlas (`512x512` = 256 KB by default).
 * Each tile keeps an 8% margin around its border so GPU bilinear filtering never bleeds across cells.
 * Uses the synchronous zero-import WASM kernel when supported by the runtime.
 */
export function buildStampAtlasTexture(size = MARKING_ATLAS_SIZE): StampAtlasTexture {
  const safeSize = clampAtlasSize(size);
  const wasmData = tryBakeStampAtlasWasm(safeSize);
  if (wasmData) {
    return { width: safeSize, height: safeSize, data: wasmData };
  }
  return buildStampAtlasTextureTs(safeSize);
}
