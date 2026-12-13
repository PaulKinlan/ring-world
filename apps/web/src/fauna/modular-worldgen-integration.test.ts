// End-to-end integration tests verifying live `@arcward/worldgen` `#5671` `generateFaunaCatalog`
// species compile cleanly through `@arcward/render` `#5675` `ModularFaunaAtlas` &
// `assembleModularFaunaMesh` with zero adapters and genuine Spore silhouette diversity across
// low-g, high-g, M-class, and G-class rings.
import type { RingKey } from '@arcward/core';
import {
  assembleModularFaunaMesh,
  FAUNA_LOD_COUNT,
  FAUNA_PLAN_ID,
  FAUNA_VERTEX_BYTES,
  FAUNA_VERTEX_FLOATS,
  type FaunaSpeciesRenderSpec,
  isModularFaunaEnabled,
  MAX_FAUNA_SPECIES_SLOTS,
  MODULAR_FAUNA_LOD_TRI_LIMITS,
  ModularFaunaAtlas,
  type ModularFaunaMesh,
  NO_MODULAR_FAUNA_FLAG,
  type MorphologyGenome as RenderMorphologyGenome,
} from '@arcward/render';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  type FaunaSpecies,
  generateFaunaCatalog,
  type MorphologyGenome as WorldgenMorphologyGenome,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';

// Compile-time bidirectional contract proof: `@arcward/worldgen` `MorphologyGenome` and
// `FaunaSpecies` are 100% structurally assignable to `@arcward/render` with zero adapter glue.
type AssertAssignable<To, From extends To> = From;
type _WorldgenToRenderGenome = AssertAssignable<RenderMorphologyGenome, WorldgenMorphologyGenome>;
type _RenderToWorldgenGenome = AssertAssignable<WorldgenMorphologyGenome, RenderMorphologyGenome>;
type _WorldgenSpeciesToRenderSpec = AssertAssignable<FaunaSpeciesRenderSpec, FaunaSpecies>;
const _contractGuard: [
  _WorldgenToRenderGenome | null,
  _RenderToWorldgenGenome | null,
  _WorldgenSpeciesToRenderSpec | null,
] = [null, null, null];
void _contractGuard;

interface MockBufferRecord {
  readonly size: number;
  destroyed: boolean;
  writtenBytes: number;
}

function createMockGpuDevice(): {
  readonly device: GPUDevice;
  readonly buffers: MockBufferRecord[];
} {
  const buffers: MockBufferRecord[] = [];
  const device = {
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      const rec: MockBufferRecord = {
        size: desc.size,
        destroyed: false,
        writtenBytes: 0,
      };
      buffers.push(rec);
      return {
        label: desc.label ?? '',
        size: rec.size,
        usage: desc.usage,
        destroy: vi.fn(() => {
          rec.destroyed = true;
        }),
        __rec: rec,
      } as unknown as GPUBuffer;
    }),
    queue: {
      writeBuffer: vi.fn(
        (
          buf: GPUBuffer,
          _offset: number,
          _src: BufferSource,
          _srcOffset?: number,
          size?: number,
        ) => {
          const rec = (buf as unknown as { __rec?: MockBufferRecord }).__rec;
          if (rec) rec.writtenBytes += size ?? 0;
        },
      ),
    },
  } as unknown as GPUDevice;
  return { device, buffers };
}

function assertLiveMeshInvariants(mesh: ModularFaunaMesh, label: string): void {
  expect(mesh.vertexBytes, `${label}: vertexBytes`).toBe(FAUNA_VERTEX_BYTES);
  expect(mesh.vertices.length % FAUNA_VERTEX_FLOATS, `${label}: stride multiple`).toBe(0);
  expect(mesh.lodRanges).toHaveLength(FAUNA_LOD_COUNT);
  expect(mesh.planId).toBe(FAUNA_PLAN_ID[mesh.bodyPlan]);

  const bodyLen = mesh.bounds.maxX - mesh.bounds.minX;
  expect(bodyLen, `${label}: bodyLength`).toBeGreaterThanOrEqual(0.95);
  expect(bodyLen, `${label}: bodyLength`).toBeLessThanOrEqual(1.05);

  if (mesh.bodyPlan === 'grazer' || mesh.bodyPlan === 'burrower') {
    expect(Math.abs(mesh.bounds.minZ), `${label}: grounded minZ`).toBeLessThanOrEqual(0.015);
  }

  expect(mesh.triCounts[0]).toBeGreaterThan(mesh.triCounts[1]);
  expect(mesh.triCounts[1]).toBeGreaterThan(mesh.triCounts[2]);

  for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
    const r = mesh.lodRanges[lod];
    const lim = MODULAR_FAUNA_LOD_TRI_LIMITS[lod];
    if (!r || !lim) throw new Error(`missing lod ${lod}`);
    const tris = r.indexCount / 3;
    expect(r.indexCount % 3).toBe(0);
    expect(tris, `${label} LOD${lod} tris=${tris}`).toBeGreaterThanOrEqual(lim.min);
    expect(tris, `${label} LOD${lod} tris=${tris}`).toBeLessThanOrEqual(lim.max);

    for (let i = 0; i < r.vertexCount; i++) {
      const b = (r.baseVertex + i) * FAUNA_VERTEX_FLOATS;
      const nx = mesh.vertices[b + 4] ?? 0;
      const ny = mesh.vertices[b + 5] ?? 0;
      const nz = mesh.vertices[b + 6] ?? 0;
      const nLen = Math.hypot(nx, ny, nz);
      expect(Number.isFinite(mesh.vertices[b] ?? Number.NaN)).toBe(true);
      expect(nLen).toBeGreaterThan(0.95);
      expect(nLen).toBeLessThan(1.05);
      const u = mesh.vertices[b + 8] ?? -1;
      const v = mesh.vertices[b + 9] ?? -1;
      const ao = mesh.vertices[b + 10] ?? -1;
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(ao).toBeGreaterThanOrEqual(0);
      expect(ao).toBeLessThanOrEqual(1);
    }
  }
}

describe('live @arcward/worldgen -> @arcward/render modular fauna integration (#5671 + #5675)', () => {
  const baseSpec = ringSpecFromName('wave40-spore-diversity', presets.small).spec;

  const ringConfigs = [
    {
      label: 'low-g-g-class',
      key: 'ring-low-g-g-class' as RingKey,
      spec: {
        ...baseSpec,
        gravityG: 0.35,
        atmosphere: { ...baseSpec.atmosphere, density: 1.5 },
        star: { ...baseSpec.star, colorRGB: [1.0, 0.96, 0.88] as [number, number, number] },
      },
      strangenessOverride: 0.4,
    },
    {
      label: 'high-g-g-class',
      key: 'ring-high-g-g-class' as RingKey,
      spec: {
        ...baseSpec,
        gravityG: 1.8,
        atmosphere: { ...baseSpec.atmosphere, density: 0.5 },
        star: { ...baseSpec.star, colorRGB: [1.0, 0.94, 0.82] as [number, number, number] },
      },
      strangenessOverride: 0.4,
    },
    {
      label: 'm-class-red-dwarf',
      key: 'ring-m-class-red-dwarf' as RingKey,
      spec: {
        ...ringSpecFromName('wave40-m-dwarf', presets.small).spec,
        gravityG: 0.85,
        star: { ...baseSpec.star, colorRGB: [1.0, 0.32, 0.12] as [number, number, number] },
      },
      strangenessOverride: 0.8,
    },
    {
      label: 'g-class-exotic',
      key: 'ring-g-class-exotic' as RingKey,
      spec: {
        ...ringSpecFromName('wave40-g-exotic', presets.small).spec,
        gravityG: 0.95,
        star: { ...baseSpec.star, colorRGB: [0.98, 0.97, 0.92] as [number, number, number] },
      },
      strangenessOverride: 0.9,
    },
  ] as const;

  const liveCatalogs = ringConfigs.map((cfg) => ({
    cfg,
    catalog: generateFaunaCatalog(cfg.spec, { strangenessOverride: cfg.strangenessOverride }),
  }));

  it('compiles every live generateFaunaCatalog species across low-g, high-g, M-class, and G-class rings with genuine silhouette diversity', () => {
    const { device, buffers } = createMockGpuDevice();
    const atlas = new ModularFaunaAtlas(device);

    const genomeHashes = new Set<number>();
    const silhouetteKeys = new Set<string>();
    const observedStances = new Set<string>();
    const observedWings = new Set<string>();
    const observedSkulls = new Set<string>();
    const observedCrests = new Set<string>();
    const observedOrnaments = new Set<string>();
    const lod0TriCounts = new Set<number>();
    let totalCompiledSpecies = 0;

    for (const { cfg, catalog } of liveCatalogs) {
      expect(catalog.species.length).toBeGreaterThanOrEqual(5);

      // Pass live `@arcward/worldgen` `catalog.species` directly into `ModularFaunaAtlas` (zero adapter!).
      atlas.syncRingSpecies(cfg.key, catalog.species);
      const hitsBefore = atlas.stats().totalCacheHits;
      atlas.syncRingSpecies(cfg.key, catalog.species);
      expect(atlas.stats().totalCacheHits).toBe(
        hitsBefore + Math.min(catalog.species.length, MAX_FAUNA_SPECIES_SLOTS),
      );

      for (const sp of catalog.species) {
        const label = `${cfg.label}/${sp.speciesKey}(${sp.bodyPlan})`;
        const mesh = assembleModularFaunaMesh(sp.morphology);
        assertLiveMeshInvariants(mesh, label);

        if (sp.id < MAX_FAUNA_SPECIES_SLOTS) {
          const slot = atlas.resolveSlot(sp.id);
          expect(slot, `${label}: atlas slot compiled`).not.toBeNull();
          expect(slot?.genomeHash).toBe(sp.morphology.genomeHash);
          expect(slot?.bodyPlan).toBe(sp.bodyPlan);
          expect(slot?.triCounts).toEqual(mesh.triCounts);
          expect(atlas.resolveLodRange(sp.id, 0)).toEqual(mesh.lodRanges[0]);
        }

        genomeHashes.add(sp.morphology.genomeHash);
        observedStances.add(sp.morphology.limbTopology.legStance);
        observedWings.add(sp.morphology.wingOrFin.kind);
        observedSkulls.add(sp.morphology.headProfile.skullShape);
        observedCrests.add(sp.morphology.headProfile.crestKind);
        observedOrnaments.add(sp.morphology.dorsalOrnament.kind);
        lod0TriCounts.add(mesh.triCounts[0]);

        const spanY = Math.round((mesh.bounds.maxY - mesh.bounds.minY) * 100);
        const spanZ = Math.round((mesh.bounds.maxZ - mesh.bounds.minZ) * 100);
        silhouetteKeys.add(`${sp.bodyPlan}:${mesh.triCounts[0]}:${spanY}:${spanZ}`);
        totalCompiledSpecies++;
      }

      expect(atlas.stats().activeSlots).toBeLessThanOrEqual(MAX_FAUNA_SPECIES_SLOTS);
      expect(atlas.stats().activeSlots).toBe(
        Math.min(catalog.species.length, MAX_FAUNA_SPECIES_SLOTS),
      );
    }

    // Genuine Spore diversity proven across live rings:
    expect(totalCompiledSpecies).toBeGreaterThanOrEqual(40);
    expect(genomeHashes.size).toBe(totalCompiledSpecies);
    expect(silhouetteKeys.size).toBeGreaterThanOrEqual(Math.floor(totalCompiledSpecies * 0.7));
    expect(observedStances.size).toBeGreaterThanOrEqual(4);
    expect(observedWings.size).toBeGreaterThanOrEqual(4);
    expect(observedSkulls.size).toBeGreaterThanOrEqual(4);
    expect(observedCrests.size).toBeGreaterThanOrEqual(4);
    expect(observedOrnaments.size).toBeGreaterThanOrEqual(4);
    expect(lod0TriCounts.size).toBeGreaterThanOrEqual(8);

    // `?flags=no-modular-fauna` cleanly clears GPU slots and restores fallback (`null` slot).
    atlas.setDisabledByFlag(!isModularFaunaEnabled(new Set([NO_MODULAR_FAUNA_FLAG])));
    expect(atlas.stats().activeSlots).toBe(0);
    expect(atlas.stats().disabledByFlag).toBe(true);
    expect(buffers.every((b) => b.destroyed)).toBe(true);

    atlas.destroy();
  });

  it('produces visibly taller/slenderer low-g silhouettes vs stockier high-g silhouettes and cool M-class bioluminescence', () => {
    const lowG = liveCatalogs[0]?.catalog;
    const highG = liveCatalogs[1]?.catalog;
    const mClass = liveCatalogs[2]?.catalog;
    expect(lowG && highG && mClass).toBeTruthy();

    const lowGrazer = lowG?.species.find((s) => s.bodyPlan === 'grazer');
    const highGrazer = highG?.species.find((s) => s.bodyPlan === 'grazer');
    const lowGlider = lowG?.species.find((s) => s.bodyPlan === 'glider');
    const highGlider = highG?.species.find((s) => s.bodyPlan === 'glider');
    expect(lowGrazer && highGrazer && lowGlider && highGlider).toBeTruthy();

    if (lowGrazer && highGrazer && lowGlider && highGlider) {
      const lowGrazerMesh = assembleModularFaunaMesh(lowGrazer.morphology);
      const highGrazerMesh = assembleModularFaunaMesh(highGrazer.morphology);
      expect(lowGrazer.morphology.limbTopology.legStance).toBe('digitigrade');
      expect(highGrazer.morphology.limbTopology.legStance).toBe('columnar');
      expect(lowGrazerMesh.bounds.maxZ).toBeGreaterThan(highGrazerMesh.bounds.maxZ);

      const lowGliderMesh = assembleModularFaunaMesh(lowGlider.morphology);
      const highGliderMesh = assembleModularFaunaMesh(highGlider.morphology);
      const lowSpan = lowGliderMesh.bounds.maxY - lowGliderMesh.bounds.minY;
      const highSpan = highGliderMesh.bounds.maxY - highGliderMesh.bounds.minY;
      expect(highSpan).toBeGreaterThan(lowSpan);
    }

    // M-class red dwarf species carry contrasting cool/cyan bioluminescence.
    if (mClass) {
      const mMeanBlue =
        mClass.species.reduce((acc, s) => acc + s.morphology.surfaceMaterial.biolumRgb[2], 0) /
        mClass.species.length;
      expect(mMeanBlue).toBeGreaterThan(0.35);
    }
  });
});
