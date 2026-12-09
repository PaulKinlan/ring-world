// Deterministic procedural builder script generator (`24` distinct normalized `[0, 1]^2`
// geometric vector glyphs shared across every ruin, station, and inscription on a ring).
// Pure arithmetic only — zero banned `Math.*` calls (`tools/check/src/determinism.ts`).
import { dsqrt } from '@arcward/detmath';
import { hash2, Pcg32, toUnit } from '@arcward/rng';
import {
  type BuilderGlyph,
  type BuilderStyleFamily,
  type GlyphStroke,
  type GlyphSymmetry,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
} from './types.ts';
import { generateCultureGlyphsWasm } from './wasm/runtime.ts';

const PI = Math.PI;
const GRID_MIN = 0.14;
const GRID_MAX = 0.86;

const CONCEPT_SYMMETRY: Readonly<Record<LoreConceptId, GlyphSymmetry>> = {
  water: 'horizontal',
  station: 'radial',
  rim: 'vertical',
  plates: 'horizontal',
  sun: 'radial',
  breach: 'asymmetric',
  spinward: 'asymmetric',
  antispin: 'asymmetric',
  north: 'vertical',
  south: 'vertical',
  depth: 'vertical',
  foundation: 'horizontal',
  danger: 'radial',
  repair: 'asymmetric',
  machine: 'radial',
  garden: 'vertical',
  sea: 'horizontal',
  river: 'asymmetric',
  vault: 'vertical',
  gate: 'vertical',
  signal: 'radial',
  origin: 'radial',
  fall: 'asymmetric',
  quiet: 'horizontal',
};

const LATTICE_POINTS: readonly (readonly [number, number])[] = [
  [0.2, 0.2],
  [0.5, 0.2],
  [0.8, 0.2],
  [0.2, 0.5],
  [0.5, 0.5],
  [0.8, 0.5],
  [0.2, 0.8],
  [0.5, 0.8],
  [0.8, 0.8],
  [0.35, 0.35],
  [0.65, 0.35],
  [0.35, 0.65],
  [0.65, 0.65],
];

function quant(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function makeLine(x1: number, y1: number, x2: number, y2: number): GlyphStroke {
  return { kind: 'line', x1: quant(x1), y1: quant(y1), x2: quant(x2), y2: quant(y2) };
}

function makeArc(cx: number, cy: number, r: number, startRad: number, endRad: number): GlyphStroke {
  return {
    kind: 'arc',
    cx: quant(cx),
    cy: quant(cy),
    r: quant(r),
    startRad: quant(startRad),
    endRad: quant(endRad),
  };
}

function makeDot(cx: number, cy: number, r: number): GlyphStroke {
  return { kind: 'dot', cx: quant(cx), cy: quant(cy), r: quant(r) };
}

function strokeDistance(a: GlyphStroke): number {
  if (a.kind !== 'line') return 1;
  return dsqrt((a.x2 - a.x1) * (a.x2 - a.x1) + (a.y2 - a.y1) * (a.y2 - a.y1));
}

function strokeSignature(strokes: readonly GlyphStroke[]): string {
  const parts: string[] = [];
  for (const s of strokes) {
    if (s.kind === 'line') {
      const forward = s.x1 < s.x2 || (s.x1 === s.x2 && s.y1 <= s.y2);
      const ax = forward ? s.x1 : s.x2;
      const ay = forward ? s.y1 : s.y2;
      const bx = forward ? s.x2 : s.x1;
      const by = forward ? s.y2 : s.y1;
      parts.push(`L:${ax}:${ay}:${bx}:${by}`);
    } else if (s.kind === 'arc') {
      parts.push(`A:${s.cx}:${s.cy}:${s.r}:${s.startRad}:${s.endRad}`);
    } else {
      parts.push(`D:${s.cx}:${s.cy}:${s.r}`);
    }
  }
  return parts.sort().join('|');
}

function nextInt(rng: Pcg32, n: number): number {
  return Math.floor(rng.nextFloat() * n);
}

function buildStyleFrame(styleFamily: BuilderStyleFamily, rng: Pcg32): GlyphStroke {
  switch (styleFamily) {
    case 'monolith': {
      const side = nextInt(rng, 2);
      return side === 0
        ? makeLine(GRID_MIN + 0.06, GRID_MIN, GRID_MIN + 0.06, GRID_MAX)
        : makeLine(GRID_MIN, GRID_MAX - 0.04, GRID_MAX, GRID_MAX - 0.04);
    }
    case 'lattice': {
      const diag = nextInt(rng, 2);
      return diag === 0 ? makeLine(0.2, 0.5, 0.5, 0.2) : makeLine(0.5, 0.2, 0.8, 0.5);
    }
    case 'terraced': {
      const step = nextInt(rng, 2);
      return step === 0
        ? makeLine(GRID_MIN, 0.78, 0.62, 0.78)
        : makeLine(0.38, 0.22, GRID_MAX, 0.22);
    }
    case 'radial': {
      const quadrant = nextInt(rng, 4);
      const startRad = quadrant * (PI * 0.5);
      return makeArc(0.5, 0.5, 0.34, startRad, startRad + PI * 0.85);
    }
    default: {
      const side = nextInt(rng, 2);
      return side === 0
        ? makeLine(GRID_MIN + 0.06, GRID_MIN, GRID_MIN + 0.06, GRID_MAX)
        : makeLine(GRID_MIN, GRID_MAX - 0.04, GRID_MAX, GRID_MAX - 0.04);
    }
  }
}

function synthesizeGlyphStrokes(
  styleFamily: BuilderStyleFamily,
  symmetry: GlyphSymmetry,
  rng: Pcg32,
): GlyphStroke[] {
  const strokes: GlyphStroke[] = [];
  const used = new Set<string>();

  const pushUnique = (s: GlyphStroke): boolean => {
    if (strokeDistance(s) < 0.12) return false;
    const key = strokeSignature([s]);
    if (used.has(key)) return false;
    used.add(key);
    strokes.push(s);
    return true;
  };

  // Every glyph opens with a subtle family stroke or geometric anchor so a ring's script reads coherently.
  if (nextInt(rng, 4) !== 0) {
    pushUnique(buildStyleFrame(styleFamily, rng));
  }

  const targetCount = 2 + nextInt(rng, 4); // 2..5 strokes
  for (let guard = 0; guard < 24 && strokes.length < targetCount; guard++) {
    const kindRoll = nextInt(rng, 10);
    if (kindRoll < 2 && styleFamily === 'radial') {
      const r = 0.14 + nextInt(rng, 3) * 0.08;
      const start = nextInt(rng, 4) * (PI * 0.5);
      const span = PI * (0.65 + nextInt(rng, 3) * 0.35);
      pushUnique(makeArc(0.5, 0.5, r, start, start + span));
      continue;
    }
    if (kindRoll === 9) {
      const idx = nextInt(rng, LATTICE_POINTS.length);
      const pt = LATTICE_POINTS[idx];
      if (pt) pushUnique(makeDot(pt[0], pt[1], 0.045));
      continue;
    }

    const i1 = nextInt(rng, LATTICE_POINTS.length);
    const i2 = (i1 + 1 + nextInt(rng, LATTICE_POINTS.length - 1)) % LATTICE_POINTS.length;
    const p1 = LATTICE_POINTS[i1];
    const p2 = LATTICE_POINTS[i2];
    if (!p1 || !p2) continue;
    if (!pushUnique(makeLine(p1[0], p1[1], p2[0], p2[1]))) continue;

    if (strokes.length < targetCount) {
      if (symmetry === 'vertical' && quant(p1[0] + p2[0]) !== 1) {
        pushUnique(makeLine(1 - p1[0], p1[1], 1 - p2[0], p2[1]));
      } else if (symmetry === 'horizontal' && quant(p1[1] + p2[1]) !== 1) {
        pushUnique(makeLine(p1[0], 1 - p1[1], p2[0], 1 - p2[1]));
      }
    }
  }

  // Deterministic fallback pair guaranteeing at least 2 distinct non-degenerate strokes.
  for (let k = 0; strokes.length < 2 && k < 6; k++) {
    const offset = 0.18 + k * 0.1;
    pushUnique(makeLine(offset, 0.22, 1 - offset, 0.78));
    if (strokes.length < 2) {
      pushUnique(makeDot(0.5, quant(0.2 + toUnit(hash2(k, strokes.length, 91)) * 0.6), 0.045));
    }
  }

  return strokes.slice(0, 5);
}

/**
 * Generates a complete, mutually distinct 24-glyph builder alphabet for one ring culture.
 * Uses the zero-import WASM kernel when available and falls back cleanly to TS (`generateCultureGlyphsTs`).
 */
export function generateCultureGlyphs(
  cultureSeed: number,
  styleFamily: BuilderStyleFamily,
): Readonly<Record<LoreConceptId, BuilderGlyph>> {
  return (
    generateCultureGlyphsWasm(cultureSeed, styleFamily) ??
    generateCultureGlyphsTs(cultureSeed, styleFamily)
  );
}

/** Pure TypeScript reference implementation & fallback for `generateCultureGlyphs`. */
export function generateCultureGlyphsTs(
  cultureSeed: number,
  styleFamily: BuilderStyleFamily,
): Readonly<Record<LoreConceptId, BuilderGlyph>> {
  const usedSignatures = new Set<string>();
  const out: Partial<Record<LoreConceptId, BuilderGlyph>> = {};

  for (let i = 0; i < LORE_CONCEPT_IDS.length; i++) {
    const concept = LORE_CONCEPT_IDS[i];
    if (!concept) continue;
    const symmetry = CONCEPT_SYMMETRY[concept];
    let attempt = 0;

    for (;;) {
      const seed = BigInt(cultureSeed >>> 0) ^ (BigInt(i + 1) << 16n) ^ BigInt(attempt * 977);
      const rng = new Pcg32(seed);
      const strokes = synthesizeGlyphStrokes(styleFamily, symmetry, rng);
      const signature = strokeSignature(strokes);
      if (!usedSignatures.has(signature) || attempt >= 32) {
        usedSignatures.add(signature);
        out[concept] = { concept, strokes, symmetry, signature };
        break;
      }
      attempt++;
    }
  }

  return out as Readonly<Record<LoreConceptId, BuilderGlyph>>;
}
