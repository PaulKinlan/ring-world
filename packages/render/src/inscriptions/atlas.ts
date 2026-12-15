// Deterministic 6x4 (768x512 r8unorm) signed-distance chisel atlas rasterizer for all 24
// builder concepts (`LoreConceptId`). Accepts `worldgen-lore` `BuilderGlyph` strokes directly
// and includes a deterministic seed-based fallback builder script so standalone workbenches work.
import {
  BUILDER_STYLE_FAMILIES,
  type BuilderGlyph,
  type BuilderStyleFamily,
  GLYPH_ATLAS_COLS,
  GLYPH_ATLAS_WIDTH,
  GLYPH_CELL_PX,
  type GlyphStroke,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
  type RingHistoryRenderSpec,
} from './types.ts';
import { rasterizeGlyphAtlasIntoWasm } from './wasm.ts';

/** Signed-distance texel encoding: `128` marks exact carved edge (`> 128` inside chisel groove). */
export const GLYPH_SDF_SURFACE = 128;
const SDF_SPREAD_UV = 0.065;
const STROKE_HALF_WIDTH_UV = 0.032;
const TAU = Math.PI * 2;

function mixHash(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function nextFloat(state: { s: number }): number {
  state.s = mixHash(state.s + 0x9e3779b9);
  return state.s / 4294967296;
}

function snapCoord(v: number): number {
  return Math.max(0.16, Math.min(0.84, Math.round(v * 8) / 8));
}

/** Deterministic fallback 24-glyph builder script from `ring.seed` when `worldgen-lore` is absent. */
export function buildFallbackGlyphScript(seed: bigint): RingHistoryRenderSpec {
  const s32 = Number(BigInt.asUintN(32, seed)) >>> 0;
  const styleFamily: BuilderStyleFamily =
    BUILDER_STYLE_FAMILIES[s32 % BUILDER_STYLE_FAMILIES.length] ?? 'monolith';
  const glyphs = {} as Record<LoreConceptId, BuilderGlyph>;

  for (let i = 0; i < LORE_CONCEPT_IDS.length; i++) {
    const concept = LORE_CONCEPT_IDS[i] as LoreConceptId;
    const rng = { s: mixHash(s32 ^ ((i + 1) * 2654435761)) };
    const strokes: GlyphStroke[] = [];

    // Shared culture frame stroke (monolith pillar / lattice crossbar / terraced shelf / radial halo).
    if (styleFamily === 'monolith') {
      strokes.push({ kind: 'line', x1: 0.5, y1: 0.16, x2: 0.5, y2: 0.84 });
    } else if (styleFamily === 'lattice') {
      strokes.push({ kind: 'line', x1: 0.2, y1: 0.5, x2: 0.8, y2: 0.5 });
    } else if (styleFamily === 'terraced') {
      strokes.push({ kind: 'line', x1: 0.2, y1: 0.8, x2: 0.8, y2: 0.8 });
    } else {
      strokes.push({ kind: 'arc', cx: 0.5, cy: 0.5, r: 0.26, startRad: 0.2, endRad: 4.8 });
    }

    const extra = 2 + (mixHash(rng.s) % 3);
    for (let k = 0; k < extra; k++) {
      const choice = mixHash(rng.s + k * 97) % 5;
      if (choice === 0) {
        strokes.push({
          kind: 'dot',
          cx: snapCoord(nextFloat(rng)),
          cy: snapCoord(nextFloat(rng)),
          r: 0.045,
        });
      } else if (choice === 1) {
        const a0 = nextFloat(rng) * TAU;
        strokes.push({
          kind: 'arc',
          cx: 0.5,
          cy: 0.5,
          r: 0.14 + (k % 2) * 0.12,
          startRad: a0,
          endRad: a0 + 1.4 + nextFloat(rng) * 2.0,
        });
      } else {
        const x1 = snapCoord(nextFloat(rng));
        const y1 = snapCoord(nextFloat(rng));
        let x2 = snapCoord(nextFloat(rng));
        let y2 = snapCoord(nextFloat(rng));
        if (Math.hypot(x2 - x1, y2 - y1) < 0.15) {
          x2 = x1 < 0.5 ? x1 + 0.3 : x1 - 0.3;
          y2 = y1 < 0.5 ? y1 + 0.3 : y1 - 0.3;
        }
        strokes.push({ kind: 'line', x1, y1, x2, y2 });
      }
    }
    glyphs[concept] = { concept, strokes };
  }
  return { styleFamily, glyphs };
}

const CELL_PX = GLYPH_CELL_PX;
const ATLAS_W = GLYPH_ATLAS_WIDTH;
const INV_CELL_PX = 1 / CELL_PX;
const SDF_CULL_DIST_UV = 0.066; // >= SDF_SPREAD_UV * (128 / 127) -> quantizes to 0
const SDF_BAND_MARGIN_UV = STROKE_HALF_WIDTH_UV + SDF_CULL_DIST_UV; // 0.098
const SDF_BAND_MARGIN_SQ = SDF_BAND_MARGIN_UV * SDF_BAND_MARGIN_UV;
const GLYPH_CELL_TEXELS = CELL_PX * CELL_PX;
const CELL_SDF_SCRATCH = new Float64Array(GLYPH_CELL_TEXELS).fill(1.0);

function clampPixelCoord(v: number): number {
  return v < 0 ? 0 : Math.min(v, CELL_PX - 1);
}

function wrapAngle02Pi(rad: number): number {
  const m = rad % TAU;
  return m < 0 ? m + TAU : m;
}

function rasterizeDotStrokeTs(
  cx: number,
  cy: number,
  r: number,
  ux0: number,
  ux1: number,
  uy0: number,
  uy1: number,
): number {
  const margin = r + SDF_CULL_DIST_UV;
  const x0 = clampPixelCoord(Math.floor((cx - margin) * CELL_PX) - 1);
  const x1 = clampPixelCoord(Math.floor((cx + margin) * CELL_PX) + 1);
  const y0 = clampPixelCoord(Math.floor((cy - margin) * CELL_PX) - 1);
  const y1 = clampPixelCoord(Math.floor((cy + margin) * CELL_PX) + 1);
  if (x0 > x1 || y0 > y1) return 0;

  const marginSq = margin * margin;
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5) * INV_CELL_PX - cy;
    const dy2 = dy * dy;
    if (dy2 > marginSq) continue;
    const halfSpan = Math.sqrt(marginSq - dy2);
    const rx0 = Math.max(x0, Math.floor((cx - halfSpan) * CELL_PX) - 1);
    const rx1 = Math.min(x1, Math.floor((cx + halfSpan) * CELL_PX) + 1);
    const rowBase = y * CELL_PX;
    for (let x = rx0; x <= rx1; x++) {
      const dx = (x + 0.5) * INV_CELL_PX - cx;
      const d = Math.sqrt(dx * dx + dy2) - r;
      const p = rowBase + x;
      if (d < (CELL_SDF_SCRATCH[p] as number)) CELL_SDF_SCRATCH[p] = d;
    }
  }
  return (
    ((Math.min(ux0, x0) & 0x7f) |
      ((Math.max(ux1, x1) & 0x7f) << 8) |
      ((Math.min(uy0, y0) & 0x7f) << 16) |
      ((Math.max(uy1, y1) & 0x7f) << 24) |
      0x80000000) >>>
    0
  );
}

function rasterizeLineStrokeTs(
  x1p: number,
  y1p: number,
  x2p: number,
  y2p: number,
  ux0: number,
  ux1: number,
  uy0: number,
  uy1: number,
): number {
  const vx = x2p - x1p;
  const vy = y2p - y1p;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-10) {
    return rasterizeDotStrokeTs(x1p, y1p, STROKE_HALF_WIDTH_UV, ux0, ux1, uy0, uy1);
  }
  const x0 = clampPixelCoord(Math.floor((Math.min(x1p, x2p) - SDF_BAND_MARGIN_UV) * CELL_PX) - 1);
  const x1 = clampPixelCoord(Math.floor((Math.max(x1p, x2p) + SDF_BAND_MARGIN_UV) * CELL_PX) + 1);
  const y0 = clampPixelCoord(Math.floor((Math.min(y1p, y2p) - SDF_BAND_MARGIN_UV) * CELL_PX) - 1);
  const y1 = clampPixelCoord(Math.floor((Math.max(y1p, y2p) + SDF_BAND_MARGIN_UV) * CELL_PX) + 1);
  if (x0 > x1 || y0 > y1) return 0;

  const invLenSq = 1 / lenSq;
  const hasVy = Math.abs(vy) > 1e-6;
  const invVy = hasVy ? 1 / vy : 0;

  for (let y = y0; y <= y1; y++) {
    const py = (y + 0.5) * INV_CELL_PX;
    const dy = py - y1p;
    let rx0 = x0;
    let rx1 = x1;
    if (hasVy) {
      const tA = (dy - SDF_BAND_MARGIN_UV) * invVy;
      const tB = (dy + SDF_BAND_MARGIN_UV) * invVy;
      const tLo = Math.max(0, Math.min(tA, tB));
      const tHi = Math.min(1, Math.max(tA, tB));
      if (tLo > tHi) continue;
      const sx0 = x1p + tLo * vx;
      const sx1 = x1p + tHi * vx;
      rx0 = Math.max(x0, Math.floor((Math.min(sx0, sx1) - SDF_BAND_MARGIN_UV) * CELL_PX) - 1);
      rx1 = Math.min(x1, Math.floor((Math.max(sx0, sx1) + SDF_BAND_MARGIN_UV) * CELL_PX) + 1);
    }
    const dyVy = dy * vy;
    const rowBase = y * CELL_PX;
    for (let x = rx0; x <= rx1; x++) {
      const dx = (x + 0.5) * INV_CELL_PX - x1p;
      const tRaw = (dx * vx + dyVy) * invLenSq;
      const t = tRaw <= 0 ? 0 : Math.min(tRaw, 1);
      const rx = dx - vx * t;
      const ry = dy - vy * t;
      const d2 = rx * rx + ry * ry;
      if (d2 <= SDF_BAND_MARGIN_SQ) {
        const d = Math.sqrt(d2) - STROKE_HALF_WIDTH_UV;
        const p = rowBase + x;
        if (d < (CELL_SDF_SCRATCH[p] as number)) CELL_SDF_SCRATCH[p] = d;
      }
    }
  }
  return (
    ((Math.min(ux0, x0) & 0x7f) |
      ((Math.max(ux1, x1) & 0x7f) << 8) |
      ((Math.min(uy0, y0) & 0x7f) << 16) |
      ((Math.max(uy1, y1) & 0x7f) << 24) |
      0x80000000) >>>
    0
  );
}

function rasterizeArcStrokeTs(
  cx: number,
  cy: number,
  r: number,
  startRad: number,
  endRad: number,
  ux0: number,
  ux1: number,
  uy0: number,
  uy1: number,
): number {
  const rMax = r + SDF_BAND_MARGIN_UV;
  const rMin = r > SDF_BAND_MARGIN_UV ? r - SDF_BAND_MARGIN_UV : 0;
  const x0 = clampPixelCoord(Math.floor((cx - rMax) * CELL_PX) - 1);
  const x1 = clampPixelCoord(Math.floor((cx + rMax) * CELL_PX) + 1);
  const y0 = clampPixelCoord(Math.floor((cy - rMax) * CELL_PX) - 1);
  const y1 = clampPixelCoord(Math.floor((cy + rMax) * CELL_PX) + 1);
  if (x0 > x1 || y0 > y1) return 0;

  const span = Math.abs(endRad - startRad);
  const isFull = span >= TAU - 1e-4;
  const s = isFull ? 0 : wrapAngle02Pi(Math.min(startRad, endRad));
  const len = isFull ? 0 : wrapAngle02Pi(span);
  const axRel = isFull ? 0 : Math.cos(startRad) * r;
  const ayRel = isFull ? 0 : Math.sin(startRad) * r;
  const bxRel = isFull ? 0 : Math.cos(endRad) * r;
  const byRel = isFull ? 0 : Math.sin(endRad) * r;

  const rMaxSq = rMax * rMax;
  const rMinSq = rMin * rMin;

  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5) * INV_CELL_PX - cy;
    const dy2 = dy * dy;
    if (dy2 > rMaxSq) continue;
    const outHalf = Math.sqrt(rMaxSq - dy2);
    const rx0 = Math.max(x0, Math.floor((cx - outHalf) * CELL_PX) - 1);
    const rx1 = Math.min(x1, Math.floor((cx + outHalf) * CELL_PX) + 1);
    const hasInnerGap = rMin > 0 && dy2 < rMinSq;
    let gapL = rx1 + 1;
    let gapR = rx0 - 1;
    if (hasInnerGap) {
      const inHalf = Math.sqrt(rMinSq - dy2);
      gapL = Math.floor((cx - inHalf) * CELL_PX) + 1;
      gapR = Math.floor((cx + inHalf) * CELL_PX) - 1;
    }
    const rowBase = y * CELL_PX;
    for (let x = rx0; x <= rx1; x++) {
      if (hasInnerGap && x > gapL && x < gapR) {
        x = gapR - 1;
        continue;
      }
      const dx = (x + 0.5) * INV_CELL_PX - cx;
      const d2 = dx * dx + dy2;
      if (d2 > rMaxSq || d2 < rMinSq) continue;
      let distToArc: number;
      if (isFull) {
        distToArc = Math.abs(Math.sqrt(d2) - r);
      } else {
        let ang = Math.atan2(dy, dx);
        if (ang < 0) ang += TAU;
        if (ang >= TAU) ang -= TAU;
        let rel = ang - s;
        if (rel < 0) rel += TAU;
        if (rel <= len) {
          distToArc = Math.abs(Math.sqrt(d2) - r);
        } else {
          const ex1 = dx - axRel;
          const ey1 = dy - ayRel;
          const ex2 = dx - bxRel;
          const ey2 = dy - byRel;
          const e2a = ex1 * ex1 + ey1 * ey1;
          const e2b = ex2 * ex2 + ey2 * ey2;
          distToArc = Math.sqrt(Math.min(e2a, e2b));
        }
      }
      const d = distToArc - STROKE_HALF_WIDTH_UV;
      const p = rowBase + x;
      if (d < (CELL_SDF_SCRATCH[p] as number)) CELL_SDF_SCRATCH[p] = d;
    }
  }
  return (
    ((Math.min(ux0, x0) & 0x7f) |
      ((Math.max(ux1, x1) & 0x7f) << 8) |
      ((Math.min(uy0, y0) & 0x7f) << 16) |
      ((Math.max(uy1, y1) & 0x7f) << 24) |
      0x80000000) >>>
    0
  );
}

/**
 * Reference TS implementation rasterizing all 24 `LoreConceptId` glyph recipes into a `768x512`
 * `r8unorm` signed-distance field. Used as the `workerd`/CSP fallback when Wasm is unavailable.
 */
export function rasterizeGlyphAtlasIntoTs(
  glyphs: Readonly<Record<LoreConceptId, BuilderGlyph>>,
  outBytes: Uint8Array,
): void {
  outBytes.fill(0);
  const cols = GLYPH_ATLAS_COLS;

  for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
    const concept = LORE_CONCEPT_IDS[idx] as LoreConceptId;
    const glyph = glyphs[concept];
    const strokes = glyph?.strokes ?? [];
    if (strokes.length === 0) continue;

    let ux0 = CELL_PX;
    let ux1 = -1;
    let uy0 = CELL_PX;
    let uy1 = -1;

    for (let s = 0; s < strokes.length; s++) {
      const st = strokes[s] as GlyphStroke;
      let packed = 0;
      if (st.kind === 'dot') {
        if (!Number.isFinite(st.cx) || !Number.isFinite(st.cy)) continue;
        const r = Number.isFinite(st.r) ? Math.max(0.035, st.r) : 0.045;
        packed = rasterizeDotStrokeTs(
          st.cx,
          st.cy,
          r,
          ux0,
          Math.max(ux1, 0),
          uy0,
          Math.max(uy1, 0),
        );
      } else if (st.kind === 'arc') {
        if (
          !Number.isFinite(st.cx) ||
          !Number.isFinite(st.cy) ||
          !Number.isFinite(st.startRad) ||
          !Number.isFinite(st.endRad)
        ) {
          continue;
        }
        const r = Number.isFinite(st.r) ? Math.max(0.04, st.r) : 0.2;
        packed = rasterizeArcStrokeTs(
          st.cx,
          st.cy,
          r,
          st.startRad,
          st.endRad,
          ux0,
          Math.max(ux1, 0),
          uy0,
          Math.max(uy1, 0),
        );
      } else {
        if (
          !Number.isFinite(st.x1) ||
          !Number.isFinite(st.y1) ||
          !Number.isFinite(st.x2) ||
          !Number.isFinite(st.y2)
        ) {
          continue;
        }
        packed = rasterizeLineStrokeTs(
          st.x1,
          st.y1,
          st.x2,
          st.y2,
          ux0,
          Math.max(ux1, 0),
          uy0,
          Math.max(uy1, 0),
        );
      }
      if (packed !== 0) {
        ux0 = packed & 0x7f;
        ux1 = (packed >>> 8) & 0x7f;
        uy0 = (packed >>> 16) & 0x7f;
        uy1 = (packed >>> 24) & 0x7f;
      }
    }

    if (ux0 > ux1 || uy0 > uy1) continue;

    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const originX = col * CELL_PX;
    const originY = row * CELL_PX;

    for (let y = uy0; y <= uy1; y++) {
      const sdfBase = y * CELL_PX;
      const rowOffset = (originY + y) * ATLAS_W + originX;
      for (let x = ux0; x <= ux1; x++) {
        const p = sdfBase + x;
        const minSdf = CELL_SDF_SCRATCH[p] as number;
        CELL_SDF_SCRATCH[p] = 1.0;
        if (minSdf >= SDF_CULL_DIST_UV) continue;
        // 128 = exact stroke edge; >128 inside groove (up to 255), <128 outside stone surface.
        const norm = GLYPH_SDF_SURFACE - (minSdf / SDF_SPREAD_UV) * 127;
        const q = Math.round(norm);
        outBytes[rowOffset + x] = q <= 0 ? 0 : Math.min(q, 255);
      }
    }
  }
}

/**
 * Rasterizes all 24 `LoreConceptId` glyph recipes into a `768x512` `r8unorm` signed-distance field.
 * `outBytes` must have length `>= GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT`.
 */
export function rasterizeGlyphAtlasInto(
  glyphs: Readonly<Record<LoreConceptId, BuilderGlyph>>,
  outBytes: Uint8Array,
): void {
  rasterizeGlyphAtlasIntoWasm(glyphs, outBytes, rasterizeGlyphAtlasIntoTs);
}
