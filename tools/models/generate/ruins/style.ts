// A builder culture's style, from a seed. Every piece built with the same seed shares it, so a
// wall, a tower, an arch and a plinth from one culture match: the same masonry or cast panels,
// the same proportions, inlay and break character. Different seeds give different cultures.
import { makeRng, mixSeed } from './rng.ts';

/** Every piece lines up on this grid, in metres: footprints are whole modules. */
export const RUIN_MODULE_M = 4;

export type Construction = 'blocks' | 'cast';
export type ArchShape = 'round' | 'pointed' | 'parabolic' | 'flat';
export type InlayKind = 'band' | 'glyph';
export type PlinthCrown = 'column' | 'socket' | 'glyph-ring';

export interface RuinStyle {
  seed: number;
  construction: Construction;
  /** Wall height above ground before damage, metres. */
  wallHeight: number;
  /** Wall thickness at the base, metres. */
  wallThickness: number;
  /** Fraction of the thickness lost by the top (batter). */
  taper: number;
  /** Masonry course height and nominal block length (blocks construction). */
  courseH: number;
  blockLen: number;
  /** Cast lift height and vertical panel lines per module (cast construction). */
  liftH: number;
  castSegs: number;
  /** Edge bevel of blocks and lifts, and the joint between them, metres. */
  bevel: number;
  joint: number;
  /** Random displacement of block corners: weathering and settling, metres. */
  jitter: number;
  /** Footing course: height above ground, and how far it stands out from the wall face. */
  footH: number;
  footProj: number;
  /** Coping on intact tops. 0 height means none. */
  copingH: number;
  copingProj: number;
  /** Inlay bands as fractions of the wall height, and their kind. */
  inlayAt: readonly number[];
  inlay: InlayKind;
  inlayH: number;
  /** Glyph strokes come from this seed, so one culture writes in one script. */
  glyphSeed: number;
  /** Raised panels per lift face (cast) or chance of a carved plaque per block (blocks). */
  panelCols: number;
  plaqueChance: number;
  /** Tower: sides, footprint in modules (1 or 2 cells across), height, wall thickness. */
  towerSides: number;
  towerModules: 1 | 2;
  towerHeight: number;
  towerWall: number;
  /** Arch. */
  archShape: ArchShape;
  archPier: number;
  archSpring: number;
  archDepth: number;
  /** Plinth. */
  plinthModules: 1 | 2;
  plinthTiers: number;
  plinthTierH: number;
  plinthStep: number;
  plinthCrown: PlinthCrown;
  /** How ruined, 0 (nearly whole) to 1 (mostly fallen). */
  damage: number;
  /** Fallen blocks round the piece. */
  rubble: boolean;
}

export function ruinStyle(seed: number): RuinStyle {
  const r = makeRng(mixSeed(seed >>> 0, 0x5717e));
  const construction = r.pick<Construction>(['blocks', 'cast'], [0.55, 0.45]);
  const cast = construction === 'cast';
  const wallHeight = r.range(4.5, 9);
  const wallThickness = r.range(0.7, 1.35);
  const courseH = r.range(0.42, 0.85);
  const liftH = r.range(1.2, 2.1);
  const inlayCount = r.pick([0, 1, 1, 2, 2, 3]);
  const inlayAt: number[] = [];
  for (let i = 0; i < inlayCount; i++) inlayAt.push(r.range(0.2, 0.85));
  inlayAt.sort((a, b) => a - b);
  return {
    seed: seed >>> 0,
    construction,
    wallHeight,
    wallThickness,
    taper: r.pick([0, r.range(0.04, 0.1), r.range(0.1, 0.22)]),
    courseH,
    blockLen: r.range(0.8, 2.0),
    liftH,
    castSegs: r.pick([1, 2, 2, 4]),
    bevel: cast ? r.range(0.025, 0.09) : r.range(0.02, 0.07),
    joint: cast ? r.range(0.012, 0.03) : r.range(0.006, 0.02),
    jitter: cast ? r.range(0, 0.012) : r.range(0.008, 0.035),
    footH: r.range(0.35, 0.9),
    footProj: r.range(0.08, 0.3),
    copingH: r.chance(0.75) ? r.range(0.18, 0.4) : 0,
    copingProj: r.range(0.04, 0.16),
    inlayAt,
    inlay: r.pick<InlayKind>(['band', 'glyph']),
    inlayH: r.range(0.08, 0.22),
    glyphSeed: mixSeed(seed >>> 0, 0x61f),
    panelCols: r.pick([1, 2, 2, 3]),
    plaqueChance: r.pick([0, 0.04, 0.1]),
    towerSides: r.pick([4, 6, 8, 8, 10, 12]),
    towerModules: r.chance(0.5) ? 2 : 1,
    towerHeight: r.range(8, 15),
    towerWall: r.range(0.45, 0.8),
    archShape: r.pick<ArchShape>(['round', 'pointed', 'parabolic', 'flat'], [0.4, 0.3, 0.2, 0.1]),
    archPier: r.range(0.9, 1.6),
    archSpring: r.range(2.4, 4.2),
    archDepth: r.range(0.55, 0.95),
    plinthModules: r.chance(0.4) ? 2 : 1,
    plinthTiers: r.int(2, 4),
    plinthTierH: r.range(0.3, 0.6),
    plinthStep: r.range(0.25, 0.55),
    plinthCrown: r.pick<PlinthCrown>(['column', 'socket', 'glyph-ring']),
    damage: r.range(0.15, 0.85),
    rubble: true,
  };
}
