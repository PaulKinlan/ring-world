// Shared golden fingerprints for @arcward/worldgen tree shapes (all shipped tree species).

import { plantSpecies } from '@arcward/content';
import { GEN_VERSION } from '@arcward/core';
import { fingerprint64, seedFromName } from '@arcward/rng';
import type { TreeMesh } from './contract.ts';
import { growTree } from './grow.ts';

export interface GoldenTreeShapeEntry {
  id: string;
  speciesIndex: number;
  variant: number;
  lod0Tris: number;
  lod1Tris: number;
  heightM: number;
  radiusM: number;
  fingerprint: string;
}

export interface GoldenTreeShapesData {
  gen: string;
  ringSeed: string;
  species: GoldenTreeShapeEntry[];
}

export const GOLDEN_TREE_SEED = seedFromName('golden-worldgen-tree-shapes');

/** Compute a deterministic 64-bit fingerprint over all buffers, LOD slices, and bounds of a TreeMesh. */
export function fingerprintTreeMesh(mesh: TreeMesh): string {
  const posBytes = new Uint8Array(
    mesh.positions.buffer,
    mesh.positions.byteOffset,
    mesh.positions.byteLength,
  );
  const normBytes = new Uint8Array(
    mesh.normals.buffer,
    mesh.normals.byteOffset,
    mesh.normals.byteLength,
  );
  const attrBytes = new Uint8Array(mesh.attrs.buffer, mesh.attrs.byteOffset, mesh.attrs.byteLength);
  const idxBytes = new Uint8Array(
    mesh.indices.buffer,
    mesh.indices.byteOffset,
    mesh.indices.byteLength,
  );
  const meta = new Float64Array([
    mesh.species,
    mesh.variant,
    mesh.lods[0].first,
    mesh.lods[0].count,
    mesh.lods[1].first,
    mesh.lods[1].count,
    mesh.heightM,
    mesh.radiusM,
  ]);
  const metaBytes = new Uint8Array(meta.buffer);

  const total =
    posBytes.byteLength +
    normBytes.byteLength +
    attrBytes.byteLength +
    idxBytes.byteLength +
    metaBytes.byteLength;
  const buf = new Uint8Array(total);
  let off = 0;
  buf.set(posBytes, off);
  off += posBytes.byteLength;
  buf.set(normBytes, off);
  off += normBytes.byteLength;
  buf.set(attrBytes, off);
  off += attrBytes.byteLength;
  buf.set(idxBytes, off);
  off += idxBytes.byteLength;
  buf.set(metaBytes, off);
  return fingerprint64(buf);
}

/** Generate golden fingerprints for every shipped tree species, variant 0. */
export function goldenTreeShapeCases(): GoldenTreeShapesData {
  const all = plantSpecies();
  const entries: GoldenTreeShapeEntry[] = [];
  for (let i = 0; i < all.length; i++) {
    const sp = all[i];
    if (sp?.kind !== 'tree') continue;
    const mesh = growTree(sp, i, GOLDEN_TREE_SEED, 0);
    entries.push({
      id: sp.id,
      speciesIndex: i,
      variant: 0,
      lod0Tris: mesh.lods[0].count / 3,
      lod1Tris: mesh.lods[1].count / 3,
      heightM: mesh.heightM,
      radiusM: mesh.radiusM,
      fingerprint: fingerprintTreeMesh(mesh),
    });
  }
  return {
    gen: GEN_VERSION,
    ringSeed: GOLDEN_TREE_SEED.toString(),
    species: entries,
  };
}
