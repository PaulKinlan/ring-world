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

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-10) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / lenSq));
  return Math.hypot(px - (x1 + vx * t), py - (y1 + vy * t));
}

function wrapAngle02Pi(rad: number): number {
  const m = rad % TAU;
  return m < 0 ? m + TAU : m;
}

function pointToArcDist(
  px: number,
  py: number,
  cx: number,
  cy: number,
  r: number,
  startRad: number,
  endRad: number,
): number {
  const span = Math.abs(endRad - startRad);
  if (span >= TAU - 1e-4) {
    return Math.abs(Math.hypot(px - cx, py - cy) - r);
  }
  const s = wrapAngle02Pi(Math.min(startRad, endRad));
  const len = wrapAngle02Pi(Math.abs(endRad - startRad));
  const dx = px - cx;
  const dy = py - cy;
  const ang = wrapAngle02Pi(Math.atan2(dy, dx));
  const rel = wrapAngle02Pi(ang - s);
  if (rel <= len) {
    return Math.abs(Math.hypot(dx, dy) - r);
  }
  const ax = cx + Math.cos(startRad) * r;
  const ay = cy + Math.sin(startRad) * r;
  const bx = cx + Math.cos(endRad) * r;
  const by = cy + Math.sin(endRad) * r;
  return Math.min(Math.hypot(px - ax, py - ay), Math.hypot(px - bx, py - by));
}

function strokeSignedDistance(px: number, py: number, stroke: GlyphStroke): number {
  if (stroke.kind === 'dot') {
    const r = Number.isFinite(stroke.r) ? Math.max(0.035, stroke.r) : 0.045;
    return Math.hypot(px - stroke.cx, py - stroke.cy) - r;
  }
  if (stroke.kind === 'arc') {
    const r = Number.isFinite(stroke.r) ? Math.max(0.04, stroke.r) : 0.2;
    return (
      pointToArcDist(px, py, stroke.cx, stroke.cy, r, stroke.startRad, stroke.endRad) -
      STROKE_HALF_WIDTH_UV
    );
  }
  return (
    pointToSegmentDist(px, py, stroke.x1, stroke.y1, stroke.x2, stroke.y2) - STROKE_HALF_WIDTH_UV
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
  const invCell = 1 / GLYPH_CELL_PX;

  for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
    const concept = LORE_CONCEPT_IDS[idx] as LoreConceptId;
    const glyph = glyphs[concept];
    const strokes = glyph?.strokes ?? [];
    if (strokes.length === 0) continue;

    const col = idx % GLYPH_ATLAS_COLS;
    const row = Math.floor(idx / GLYPH_ATLAS_COLS);
    const originX = col * GLYPH_CELL_PX;
    const originY = row * GLYPH_CELL_PX;

    for (let y = 0; y < GLYPH_CELL_PX; y++) {
      const v = (y + 0.5) * invCell;
      const rowOffset = (originY + y) * GLYPH_ATLAS_WIDTH + originX;
      for (let x = 0; x < GLYPH_CELL_PX; x++) {
        const u = (x + 0.5) * invCell;
        let minSdf = 1.0;
        for (let s = 0; s < strokes.length; s++) {
          const st = strokes[s] as GlyphStroke;
          const d = strokeSignedDistance(u, v, st);
          if (d < minSdf) minSdf = d;
        }
        // 128 = exact stroke edge; >128 inside groove (up to 255), <128 outside stone surface.
        const norm = GLYPH_SDF_SURFACE - (minSdf / SDF_SPREAD_UV) * 127;
        outBytes[rowOffset + x] = Math.max(0, Math.min(255, Math.round(norm)));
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
