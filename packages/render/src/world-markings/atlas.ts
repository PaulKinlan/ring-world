// Deterministic procedural 4x4 Stamp & Stencil Kit atlas (`512x512` `r8unorm` = 256 KB VRAM).
// Generates all 16 closed motifs (8 Explorer Marks + 8 Builders' Script Glyphs) with crisp
// SDF geometry and deterministic mineral-grain edge stipple. Zero network assets, zero Math.random().
import { MARGIN_SCALE, rasterTileSdf, sdBox } from './atlas-ts-raster.ts';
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

function sdWave(px: number, py: number, yOff: number, sinWave: number): number {
  const dx = Math.max(Math.abs(px) - 0.64, 0);
  const dy = py - (yOff + sinWave);
  return Math.sqrt(dx * dx + dy * dy) - 0.05;
}

const INV_U32 = 1 / 4294967295;
const GRAIN_P0 = 374761393;
const GRAIN_P1 = 668265263;
const GRAIN_P2 = 2147483647;
const GRAIN_M = 1274126177;

function _grainHashRowBase(iy: number, tile: number): number {
  return (Math.imul(iy, GRAIN_P1) + Math.imul(tile, GRAIN_P2)) | 0;
}

function grainHashCol(ix: number, rowBase: number): number {
  let h = (rowBase + Math.imul(ix, GRAIN_P0)) | 0;
  h = Math.imul(h ^ (h >>> 13), GRAIN_M);
  h ^= h >>> 16;
  return (h >>> 0) * INV_U32;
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

  let pyStart = 0;
  while (pyStart < cell && (nyArr[pyStart] as number) >= 1.0) pyStart++;
  let pyEnd = cell - 1;
  while (pyEnd >= pyStart && (nyArr[pyEnd] as number) <= -1.0) pyEnd--;
  let pxStart = 0;
  while (pxStart < cell && (nxArr[pxStart] as number) <= -1.0) pxStart++;
  let pxEnd = cell - 1;
  while (pxEnd >= pxStart && (nxArr[pxEnd] as number) >= 1.0) pxEnd--;

  for (let row = 0; row < MARKING_ATLAS_ROWS; row++) {
    const baseY = row * cell;
    for (let col = 0; col < MARKING_ATLAS_COLS; col++) {
      const baseX = col * cell;
      const tileIndex = row * MARKING_ATLAS_COLS + col;
      rasterTileSdf(tileIndex, tileDist, nxArr, nyArr, cell, halo);
      const tileBase0 = Math.imul(tileIndex, GRAIN_P2) | 0;
      const tileBase1 = Math.imul(tileIndex + 31, GRAIN_P2) | 0;

      for (let py = pyStart; py <= pyEnd; py++) {
        const srcRow = py * cell;
        const dstRow = (baseY + py) * safeSize + baseX;
        const rowBase0 = (Math.imul(py, GRAIN_P1) + tileBase0) | 0;
        const rowBase1 = (Math.imul(py >> 1, GRAIN_P1) + tileBase1) | 0;
        for (let px = pxStart; px <= pxEnd; px++) {
          const dist = tileDist[srcRow + px] as number;
          if (dist > halo) continue;
          // Mineral-grain edge stipple: crisp solid core with chalky, hand-applied rim.
          const grain = 0.55 * grainHashCol(px, rowBase0) + 0.45 * grainHashCol(px >> 1, rowBase1);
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
