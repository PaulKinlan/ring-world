import { describe, expect, it } from 'vitest';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import {
  BLADE_VERTEX_FLOATS,
  buildClumpMesh,
  buildRockMesh,
  clumpSliceForQuality,
  packRockIndirectResetArgs,
  ROCK_VERTEX_FLOATS,
  rockSliceForQuality,
} from './mesh.ts';
import {
  MATERIAL_BLOCK_FLOATS,
  MAX_GROUNDCOVER_SPECIES,
  materialMaskForSpecies,
  packMaterialClassifiers,
  packSpeciesUniforms,
  resolveGroundCoverSpecies,
  SPECIES_BLOCK_FLOATS,
  SPECIES_GPU_FLOATS,
} from './species.ts';

describe('groundcover species packing & clump mesh', () => {
  it('builds consistent low (3x2) and high (5x3) clump blade geometry in one shared buffer', () => {
    const mesh = buildClumpMesh();
    expect(mesh.vertices.length % BLADE_VERTEX_FLOATS).toBe(0);
    const totalVerts = mesh.vertices.length / BLADE_VERTEX_FLOATS;
    expect(mesh.low.indexCount).toBe(27); // 3 blades * 3 tris * 3 indices
    expect(mesh.high.indexCount).toBe(75); // 5 blades * 5 tris * 3 indices
    expect(mesh.indices.length).toBe(mesh.low.indexCount + mesh.high.indexCount);
    for (const idx of mesh.indices) {
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(totalVerts);
    }
    expect(clumpSliceForQuality(mesh, 'low')).toBe(mesh.low);
    expect(clumpSliceForQuality(mesh, 'high')).toBe(mesh.high);
  });

  it('builds watertight outward-CCW pebble (20-tri), low (80-tri), and high (320-tri) rock shells (#1059, #6245, #6298)', () => {
    const rock = buildRockMesh();
    expect(rock.vertices.length % ROCK_VERTEX_FLOATS).toBe(0);
    const totalVerts = rock.vertices.length / ROCK_VERTEX_FLOATS;
    expect(rock.pebble.vertexCountPerInstance).toBe(12);
    expect(rock.pebble.indexCount).toBe(20 * 3);
    expect(rock.low.vertexCountPerInstance).toBe(42);
    expect(rock.low.indexCount).toBe(80 * 3);
    expect(rock.high.vertexCountPerInstance).toBe(162);
    expect(rock.high.indexCount).toBe(320 * 3);
    expect(totalVerts).toBe(12 + 42 + 162);
    expect(rock.indices.length).toBe(
      rock.pebble.indexCount + rock.low.indexCount + rock.high.indexCount,
    );
    expect(rockSliceForQuality(rock, 'low')).toBe(rock.low);
    expect(rockSliceForQuality(rock, 'high')).toBe(rock.high);

    const lowArgs = new Uint32Array(10);
    const highArgs = new Uint32Array(10);
    packRockIndirectResetArgs(lowArgs, rock, 'low');
    packRockIndirectResetArgs(highArgs, rock, 'high');
    expect(Array.from(lowArgs)).toEqual([
      rock.low.indexCount,
      0,
      rock.low.indexOffset,
      0,
      0,
      rock.pebble.indexCount,
      0,
      rock.pebble.indexOffset,
      0,
      0,
    ]);
    expect(Array.from(highArgs)).toEqual([
      rock.high.indexCount,
      0,
      rock.high.indexOffset,
      0,
      0,
      rock.pebble.indexCount,
      0,
      rock.pebble.indexOffset,
      0,
      0,
    ]);

    for (let v = 0; v < totalVerts; v++) {
      const vx = rock.vertices[v * 4] as number;
      const vy = rock.vertices[v * 4 + 1] as number;
      const vz = rock.vertices[v * 4 + 2] as number;
      const bf = rock.vertices[v * 4 + 3] as number;
      expect(Math.hypot(vx, vy, vz)).toBeCloseTo(1, 5);
      expect(bf).toBeGreaterThanOrEqual(0);
      expect(bf).toBeLessThanOrEqual(1);
    }

    for (let t = 0; t < rock.indices.length; t += 3) {
      const ia = rock.indices[t] as number;
      const ib = rock.indices[t + 1] as number;
      const ic = rock.indices[t + 2] as number;
      expect(ia).toBeLessThan(totalVerts);
      expect(ib).toBeLessThan(totalVerts);
      expect(ic).toBeLessThan(totalVerts);
      const ax = rock.vertices[ia * 4] as number;
      const ay = rock.vertices[ia * 4 + 1] as number;
      const az = rock.vertices[ia * 4 + 2] as number;
      const bx = rock.vertices[ib * 4] as number;
      const by = rock.vertices[ib * 4 + 1] as number;
      const bz = rock.vertices[ib * 4 + 2] as number;
      const cx = rock.vertices[ic * 4] as number;
      const cy = rock.vertices[ic * 4 + 1] as number;
      const cz = rock.vertices[ic * 4 + 2] as number;
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const dotOut = nx * (ax + bx + cx) + ny * (ay + by + cy) + nz * (az + bz + cz);
      expect(dotOut).toBeGreaterThan(0);
    }
  });

  it('resolves all shipped groundcover species and scopes cleanly by province style', () => {
    const all = resolveGroundCoverSpecies();
    expect(all.length).toBeGreaterThanOrEqual(4);
    expect(all.length).toBeLessThanOrEqual(MAX_GROUNDCOVER_SPECIES);

    const redwold = resolveGroundCoverSpecies('redwold');
    expect(redwold.some((s) => s.id === 'scarlet-fern')).toBe(true);

    const bloom = resolveGroundCoverSpecies('bloom-downs');
    expect(bloom.some((s) => s.id === 'meadow-bloom')).toBe(true);
  });

  it('packs material centroids and groundcover species into aligned GPU uniform slices', () => {
    const matBuf = new Float32Array(MATERIAL_BLOCK_FLOATS);
    const matSpec = packMaterialClassifiers(DEFAULT_TERRAIN_MATERIALS, matBuf);
    expect(matSpec.waterId).toBe(0);
    expect(matSpec.materialCount).toBeGreaterThanOrEqual(6);
    // grass id = 2 should have non-zero green channel and roughness = 0.8
    expect(matBuf[2 * 4 + 1]).toBeGreaterThan(matBuf[2 * 4] ?? 0);
    expect(matBuf[2 * 4 + 3]).toBeCloseTo(0.8, 5);

    const species = resolveGroundCoverSpecies();
    const raw = new ArrayBuffer(SPECIES_BLOCK_FLOATS * 4);
    const f32 = new Float32Array(raw);
    const u32 = new Uint32Array(raw);
    const packedCount = packSpeciesUniforms(species, DEFAULT_TERRAIN_MATERIALS, f32, u32);
    expect(packedCount).toBe(species.length);

    for (let i = 0; i < packedCount; i++) {
      const sp = species[i];
      if (!sp) throw new Error('missing species');
      const o = i * SPECIES_GPU_FLOATS;
      expect(f32[o]).toBeGreaterThan(0);
      expect(f32[o]).toBeLessThan(1);
      expect(f32[o + 2]).toBeCloseTo(sp.heightM[0], 5);
      expect(f32[o + 3]).toBeCloseTo(sp.heightM[1], 5);
      expect(u32[o + 7]).toBe(materialMaskForSpecies(sp, DEFAULT_TERRAIN_MATERIALS));
      // Water material bit 0 must never be enabled for prototype groundcover species.
      expect(((u32[o + 7] ?? 0) & (1 << matSpec.waterId)) === 0).toBe(true);
      // leafA.w packs bladeWidthScale magnitude with sign encoding deciduous (+) vs evergreen (-).
      const signedWidth = f32[o + 15] ?? 0;
      expect(Math.abs(signedWidth)).toBeGreaterThanOrEqual(1);
      if (sp.leafHabit === 'deciduous') {
        expect(signedWidth).toBeGreaterThan(0);
      } else {
        expect(signedWidth).toBeLessThan(0);
      }
    }
  });
});
