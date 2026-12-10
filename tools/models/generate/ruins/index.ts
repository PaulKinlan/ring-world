// The builder ruin kit: four modular pieces generated from a seed. Pass a builder culture's
// seed and every piece comes out in that culture's style; a different seed is a different
// culture. Pieces share a 4 m module: the wall is one module long, the arch two, the tower and
// plinth stand on one or two module cells, all centred on the origin with the base at y = 0.
import type { SourceMesh } from '@arcward/core';
import { buildArch } from './arch.ts';
import type { MeshBuilder } from './mesh.ts';
import { buildPlinth } from './plinth.ts';
import { type RuinStyle, ruinStyle } from './style.ts';
import { buildTower } from './tower.ts';
import { buildWall } from './wall.ts';

export { RUIN_MATERIAL, RUIN_MATERIALS } from './mesh.ts';
export { RUIN_MODULE_M, type RuinStyle, ruinStyle } from './style.ts';
export { RUIN_SINK_M } from './wall.ts';

export type RuinPieceKind = 'wall' | 'tower' | 'arch' | 'plinth';
export const RUIN_PIECE_KINDS: readonly RuinPieceKind[] = ['wall', 'tower', 'arch', 'plinth'];

export interface RuinPieceOptions {
  /** Fallen blocks lying round the piece (default true). Off, a piece stays inside its footprint. */
  rubble?: boolean;
}

const BUILDERS: Record<RuinPieceKind, (st: RuinStyle) => MeshBuilder> = {
  wall: buildWall,
  tower: buildTower,
  arch: buildArch,
  plinth: buildPlinth,
};

/**
 * One ruin piece as a SourceMesh: metres, +y up, origin at the centre of the base, closed
 * solids, material ids from RUIN_MATERIAL. The same kind and seed always give the same bytes.
 */
export function buildRuinPiece(
  kind: RuinPieceKind,
  seed: number,
  options: RuinPieceOptions = {},
): SourceMesh {
  if (typeof kind !== 'string' || !Object.hasOwn(BUILDERS, kind)) {
    throw new Error(`unknown ruin piece kind: ${String(kind)}`);
  }
  const build = BUILDERS[kind];
  const safeOpts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const rubble = Object.hasOwn(safeOpts, 'rubble') && safeOpts.rubble === false ? false : undefined;
  const st = ruinStyle(seed >>> 0);
  return build(rubble === false ? { ...st, rubble: false } : st).build();
}

/** Footprint of a piece on the module grid, in modules along x and z. */
export function ruinFootprint(kind: RuinPieceKind, seed: number): { x: number; z: number } {
  switch (kind) {
    case 'wall':
      return { x: 1, z: 1 };
    case 'arch':
      return { x: 2, z: 1 };
    case 'tower': {
      const m = ruinStyle(seed >>> 0).towerModules;
      return { x: m, z: m };
    }
    case 'plinth': {
      const m = ruinStyle(seed >>> 0).plinthModules;
      return { x: m, z: m };
    }
    default:
      throw new Error(`unknown ruin piece kind: ${String(kind)}`);
  }
}
