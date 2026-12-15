// Unit, geometry-invariant, diversity, and CPU compile budget tests for the modular
// parametric spline-kit fauna assembler (`#5675`, Wave 40 Pillar 1B).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import specimens from '../../../workbench/species-catalog.ts';
import {
  FAUNA_BODY_PLANS,
  FAUNA_LOD_COUNT,
  FAUNA_MATERIAL_ID,
  FAUNA_PLAN_ID,
  FAUNA_VERTEX_BYTES,
  FAUNA_VERTEX_FLOATS,
  type FaunaBodyPlan,
} from '../types.ts';
import { SplineMeshBuilder } from './mesh-builder.ts';
import { addEllipsoid, addPlate } from './primitives.ts';
import {
  assembleModularFaunaMesh,
  createSampleMorphologyGenome,
  DORSAL_ORNAMENT_KINDS,
  HEAD_CREST_KINDS,
  hashMorphologyGenome,
  LEG_STANCES,
  MODULAR_FAUNA_LOD_TRI_LIMITS,
  type ModularFaunaMesh,
  type MorphologyGenome,
  SKULL_SHAPES,
  TAIL_TIP_KINDS,
  WING_OR_FIN_KINDS,
} from './public.ts';
import { addAirfoil } from './spline-kit.ts';

function verifyMeshInvariants(mesh: ModularFaunaMesh, label: string): void {
  expect(mesh.vertexBytes, `${label}: vertexBytes`).toBe(FAUNA_VERTEX_BYTES);
  expect(mesh.vertices.length % FAUNA_VERTEX_FLOATS, `${label}: stride multiple`).toBe(0);
  expect(mesh.lodRanges).toHaveLength(FAUNA_LOD_COUNT);
  expect(mesh.planId).toBe(FAUNA_PLAN_ID[mesh.bodyPlan]);

  // Body length normalized to ~1.0 in LOD0.
  const bodyLen = mesh.bounds.maxX - mesh.bounds.minX;
  expect(bodyLen, `${label}: normalized bodyLength`).toBeGreaterThanOrEqual(0.95);
  expect(bodyLen, `${label}: normalized bodyLength`).toBeLessThanOrEqual(1.05);

  const isGround = mesh.bodyPlan === 'grazer' || mesh.bodyPlan === 'burrower';
  if (isGround) {
    expect(Math.abs(mesh.bounds.minZ), `${label}: terrestrial minZ grounded`).toBeLessThanOrEqual(
      0.015,
    );
  }

  // Strictly monotonic LOD triangle counts within Design 72 envelopes.
  expect(mesh.triCounts[0]).toBeGreaterThan(mesh.triCounts[1]);
  expect(mesh.triCounts[1]).toBeGreaterThan(mesh.triCounts[2]);

  for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
    const r = mesh.lodRanges[lod];
    const lim = MODULAR_FAUNA_LOD_TRI_LIMITS[lod];
    if (!r || !lim) throw new Error(`missing lod ${lod}`);
    expect(r.lod).toBe(lod);
    expect(r.planId).toBe(mesh.planId);
    expect(r.baseVertex).toBe(0);
    expect(r.indexCount % 3).toBe(0);
    const tris = r.indexCount / 3;
    expect(tris, `${label} LOD${lod} triCount (${tris}) >= ${lim.min}`).toBeGreaterThanOrEqual(
      lim.min,
    );
    expect(tris, `${label} LOD${lod} triCount (${tris}) <= ${lim.max}`).toBeLessThanOrEqual(
      lim.max,
    );

    const used = new Set<number>();
    let badWinding = 0;
    let badAttr = 0;
    let minZ = Number.POSITIVE_INFINITY;

    for (let t = 0; t < r.indexCount; t += 3) {
      const i0 = (mesh.indices[r.firstIndex + t] ?? 0) + r.baseVertex;
      const i1 = (mesh.indices[r.firstIndex + t + 1] ?? 0) + r.baseVertex;
      const i2 = (mesh.indices[r.firstIndex + t + 2] ?? 0) + r.baseVertex;
      used.add(i0);
      used.add(i1);
      used.add(i2);

      const b0 = i0 * FAUNA_VERTEX_FLOATS;
      const b1 = i1 * FAUNA_VERTEX_FLOATS;
      const b2 = i2 * FAUNA_VERTEX_FLOATS;
      const e1x = (mesh.vertices[b1] ?? 0) - (mesh.vertices[b0] ?? 0);
      const e1y = (mesh.vertices[b1 + 1] ?? 0) - (mesh.vertices[b0 + 1] ?? 0);
      const e1z = (mesh.vertices[b1 + 2] ?? 0) - (mesh.vertices[b0 + 2] ?? 0);
      const e2x = (mesh.vertices[b2] ?? 0) - (mesh.vertices[b0] ?? 0);
      const e2y = (mesh.vertices[b2 + 1] ?? 0) - (mesh.vertices[b0 + 1] ?? 0);
      const e2z = (mesh.vertices[b2 + 2] ?? 0) - (mesh.vertices[b0 + 2] ?? 0);
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;

      for (const b of [b0, b1, b2]) {
        const dot =
          cx * (mesh.vertices[b + 4] ?? 0) +
          cy * (mesh.vertices[b + 5] ?? 0) +
          cz * (mesh.vertices[b + 6] ?? 0);
        if (!(dot > 0)) badWinding++;
      }
    }

    for (const vi of used) {
      const b = vi * FAUNA_VERTEX_FLOATS;
      for (let k = 0; k < FAUNA_VERTEX_FLOATS; k++) {
        if (!Number.isFinite(mesh.vertices[b + k])) badAttr++;
      }
      const z = mesh.vertices[b + 2] ?? 0;
      if (z < minZ) minZ = z;
      const tone = mesh.vertices[b + 3] ?? -1;
      const nLen = Math.hypot(
        mesh.vertices[b + 4] ?? 0,
        mesh.vertices[b + 5] ?? 0,
        mesh.vertices[b + 6] ?? 0,
      );
      const partId = mesh.vertices[b + 7] ?? -1;
      const u = mesh.vertices[b + 8] ?? -1;
      const v = mesh.vertices[b + 9] ?? -1;
      const ao = mesh.vertices[b + 10] ?? -1;
      const matId = mesh.vertices[b + 11] ?? -1;
      if (
        tone < 0 ||
        tone > 1 ||
        Math.abs(nLen - 1) > 1e-4 ||
        !Number.isInteger(partId) ||
        partId < 0 ||
        partId > 5 ||
        u < 0 ||
        u > 1 ||
        v < 0 ||
        v > 1 ||
        ao < 0.17 ||
        ao > 1 ||
        !Number.isInteger(matId) ||
        matId < 0 ||
        matId > 7 ||
        (matId === FAUNA_MATERIAL_ID.emissive && Math.abs(ao - 1) > 1e-5)
      ) {
        badAttr++;
      }
    }

    expect(badWinding, `${label} LOD${lod} outward CW winding`).toBe(0);
    expect(badAttr, `${label} LOD${lod} vertex attributes`).toBe(0);
    if (isGround) {
      expect(Math.abs(minZ), `${label} LOD${lod} minZ grounded`).toBeLessThanOrEqual(0.015);
    }
  }
}

function makeCustomGenome(
  base: MorphologyGenome,
  patch: Partial<{
    bodyPlan: FaunaBodyPlan;
    spineProfile: Partial<MorphologyGenome['spineProfile']>;
    limbTopology: Partial<MorphologyGenome['limbTopology']>;
    wingOrFin: Partial<MorphologyGenome['wingOrFin']>;
    headProfile: Partial<MorphologyGenome['headProfile']>;
    dorsalOrnament: Partial<MorphologyGenome['dorsalOrnament']>;
    surfaceMaterial: Partial<MorphologyGenome['surfaceMaterial']>;
  }>,
): MorphologyGenome {
  const merged: Omit<MorphologyGenome, 'genomeHash'> = {
    bodyPlan: patch.bodyPlan ?? base.bodyPlan,
    spineProfile: { ...base.spineProfile, ...patch.spineProfile },
    limbTopology: { ...base.limbTopology, ...patch.limbTopology },
    wingOrFin: { ...base.wingOrFin, ...patch.wingOrFin },
    headProfile: { ...base.headProfile, ...patch.headProfile },
    dorsalOrnament: { ...base.dorsalOrnament, ...patch.dorsalOrnament },
    surfaceMaterial: { ...base.surfaceMaterial, ...patch.surfaceMaterial },
  };
  return { ...merged, genomeHash: hashMorphologyGenome(merged) };
}

describe('modular parametric spline-kit fauna assembler (#5675)', () => {
  it('keeps a continuous neck, planted pairs and steering surfaces at every distance', () => {
    const animals: MorphologyGenome[] = [
      specimens[0].spec.morphology,
      specimens[1].spec.morphology,
      createSampleMorphologyGenome('burrower', 404),
      createSampleMorphologyGenome('glider', 303),
    ];
    expect(animals.slice(0, 2).map((g) => g.genomeHash)).toEqual([1230359982, 1529003594]);
    for (const g of animals) {
      const mesh = assembleModularFaunaMesh(g);
      verifyMeshInvariants(mesh, String(g.genomeHash));
      const v = mesh.vertices;
      const repeat = assembleModularFaunaMesh(g);
      expect(Buffer.from(v.buffer).equals(Buffer.from(repeat.vertices.buffer))).toBe(true);
      expect(Buffer.from(mesh.indices.buffer).equals(Buffer.from(repeat.indices.buffer))).toBe(
        true,
      );
      for (const range of mesh.lodRanges) {
        const offsets = Array.from(
          new Set(mesh.indices.subarray(range.firstIndex, range.firstIndex + range.indexCount)),
          (i) => i * FAUNA_VERTEX_FLOATS,
        );
        const part = (i: number) => Number(v[i + 7]);
        // No empty transverse slice between chest and skull.
        const spans: [number, number][] = [];
        const offset = (j: number) => Number(mesh.indices[j]) * FAUNA_VERTEX_FLOATS;
        for (let j = range.firstIndex; j < range.firstIndex + range.indexCount; j += 3) {
          if (part(offset(j)) !== 0) continue;
          const a = Number(v[offset(j)]),
            b = Number(v[offset(j + 1)]),
            c = Number(v[offset(j + 2)]);
          spans.push([Math.min(a, b, c), Math.max(a, b, c)]);
        }
        let front = 0,
          gap = 0;
        for (const [lo, hi] of spans.sort(([a], [b]) => a - b)) {
          gap = Math.max(gap, lo - front);
          front = Math.max(front, hi);
        }
        expect(gap, `${g.genomeHash} LOD${range.lod} neck gap`).toBe(0);
        if (g.bodyPlan === 'glider') {
          const tail = offsets.filter((i) => part(i) === 5);
          const end = Math.min(...tail.map((i) => Number(v[i])));
          expect(
            Math.max(
              ...tail
                .filter((i) => Number(v[i]) < end + 0.045)
                .map((i) => Math.abs(Number(v[i + 1]))),
            ),
          ).toBeGreaterThan(0.03);
          for (const wing of [1, 2])
            expect(
              new Set(offsets.filter((i) => part(i) === wing).map((i) => v[i + 1])).size,
            ).toBeGreaterThanOrEqual(3);
        } else {
          for (const side of [-1, 1]) {
            const feet = offsets.filter(
              (i) =>
                part(i) > 0 &&
                part(i) < 5 &&
                Number(v[i + 1]) * side > 0 &&
                Number(v[i + 2]) < 0.00001,
            );
            const xs = feet.map((i) => Number(v[i])).sort((a, b) => a - b);
            expect(xs.filter((x, i) => i === 0 || x - Number(xs[i - 1]) > 0.06)).toHaveLength(
              g.limbTopology.limbPairs,
            );
          }
        }
      }
    }
  });

  it('verifies outward CW winding, unit normals, 48 B stride, UVs, AO, grounding, and LOD tri budgets across 6 contrasting gallery species', () => {
    const gallery: readonly [string, MorphologyGenome][] = [
      [
        'low-g strider',
        createSampleMorphologyGenome('grazer', 101, { gravityG: 0.4, strangeness: 0.35 }),
      ],
      [
        'high-g armoured grazer',
        createSampleMorphologyGenome('grazer', 202, { gravityG: 2.1, strangeness: 0.45 }),
      ],
      [
        'thin-air sail-glider',
        createSampleMorphologyGenome('glider', 303, {
          gravityG: 1.4,
          airDensity: 0.4,
          strangeness: 0.75,
        }),
      ],
      [
        'alien multi-eye burrower',
        createSampleMorphologyGenome('burrower', 404, {
          gravityG: 1.2,
          strangeness: 0.9,
          nocturnal: true,
        }),
      ],
      [
        'luminous shoaler',
        createSampleMorphologyGenome('shoaler', 505, {
          gravityG: 1.0,
          strangeness: 0.85,
          nocturnal: true,
        }),
      ],
      [
        'Builder construct',
        createSampleMorphologyGenome('construct', 606, { gravityG: 1.0, strangeness: 0.65 }),
      ],
    ];

    const compiled = gallery.map(([name, g]) => {
      const m = assembleModularFaunaMesh(g);
      verifyMeshInvariants(m, name);
      return { name, mesh: m };
    });

    // Ensure distinct gallery species synthesize genuinely distinct silhouettes & topologies.
    const hashes = new Set(compiled.map((c) => c.mesh.genomeHash));
    expect(hashes.size).toBe(gallery.length);

    const gliderSpan = (compiled[2]?.mesh.bounds.maxY ?? 0) - (compiled[2]?.mesh.bounds.minY ?? 0);
    const shoalerSpan = (compiled[4]?.mesh.bounds.maxY ?? 0) - (compiled[4]?.mesh.bounds.minY ?? 0);
    expect(gliderSpan).toBeGreaterThan(shoalerSpan);

    // Verify fauna.wgsl partId locomotion zones are preserved on LOD0.
    const collectParts = (m: ModularFaunaMesh): Set<number> => {
      const s = new Set<number>();
      const r = m.lodRanges[0];
      for (let t = 0; t < r.indexCount; t++) {
        const vi = m.indices[r.firstIndex + t] ?? 0;
        s.add(m.vertices[vi * FAUNA_VERTEX_FLOATS + 7] ?? -1);
      }
      return s;
    };
    expect(collectParts(compiled[0]?.mesh as ModularFaunaMesh).has(1)).toBe(true); // grazer legs
    expect(collectParts(compiled[0]?.mesh as ModularFaunaMesh).has(5)).toBe(true); // grazer tail
    expect(collectParts(compiled[2]?.mesh as ModularFaunaMesh).has(1)).toBe(true); // glider left wing
    expect(collectParts(compiled[2]?.mesh as ModularFaunaMesh).has(2)).toBe(true); // glider right wing
    expect(collectParts(compiled[5]?.mesh as ModularFaunaMesh).has(1)).toBe(true); // construct rotating ring
  });

  it('satisfies strict LOD triangle envelopes across extreme minimal/maximal genomes and every anatomical enum variant', () => {
    const baseShoaler = createSampleMorphologyGenome('shoaler', 11, { strangeness: 0.1 });
    const baseBurrower = createSampleMorphologyGenome('burrower', 22, { strangeness: 0.95 });

    const extremeCases: readonly [string, MorphologyGenome][] = [
      [
        'extreme-minimal (0 legs, no wings, no crest, no ornament, 2 eyes, whip)',
        makeCustomGenome(baseShoaler, {
          limbTopology: { limbPairs: 0, legStance: 'fin' },
          wingOrFin: { kind: 'none' },
          headProfile: { eyeCount: 2, crestKind: 'none', skullShape: 'domed', neckRatio: 0.05 },
          dorsalOrnament: { kind: 'none', segmentCount: 0 },
          spineProfile: { tailTipKind: 'whip' },
          surfaceMaterial: { biolumIntensity: 0 },
        }),
      ],
      [
        'extreme-maximal (8 legs, double-vane wings, 8 spine plates, 6 eyes, antler, bifurcated tail, biolum=1)',
        makeCustomGenome(baseBurrower, {
          limbTopology: { limbPairs: 4, legStance: 'sprawled' },
          wingOrFin: { kind: 'double-vane', spanRatio: 1.6, aspectRatio: 5.5 },
          headProfile: { eyeCount: 6, crestKind: 'antler', skullShape: 'crested' },
          dorsalOrnament: { kind: 'spine-plates', segmentCount: 8, ridgeHeight: 0.12 },
          spineProfile: { tailTipKind: 'bifurcated' },
          surfaceMaterial: { biolumIntensity: 1.0 },
        }),
      ],
      [
        'extreme-maximal-carapace (8 legs, shell-carapace x8, frill, club tail)',
        makeCustomGenome(baseBurrower, {
          bodyPlan: 'grazer',
          limbTopology: { limbPairs: 4, legStance: 'columnar' },
          wingOrFin: { kind: 'membrane-sail' },
          headProfile: { eyeCount: 6, crestKind: 'frill', skullShape: 'snouted' },
          dorsalOrnament: { kind: 'shell-carapace', segmentCount: 8, ridgeHeight: 0.1 },
          spineProfile: { tailTipKind: 'club' },
          surfaceMaterial: { biolumIntensity: 0.9 },
        }),
      ],
    ];

    for (const [label, g] of extremeCases) {
      verifyMeshInvariants(assembleModularFaunaMesh(g), label);
    }

    // Sweep every enum variant across all 6 anatomical trait dimensions.
    const maxVariants = Math.max(
      TAIL_TIP_KINDS.length,
      LEG_STANCES.length,
      WING_OR_FIN_KINDS.length,
      SKULL_SHAPES.length,
      HEAD_CREST_KINDS.length,
      DORSAL_ORNAMENT_KINDS.length,
    );
    for (let i = 0; i < maxVariants; i++) {
      const plan = FAUNA_BODY_PLANS[i % FAUNA_BODY_PLANS.length] as FaunaBodyPlan;
      const g = makeCustomGenome(createSampleMorphologyGenome(plan, 700 + i), {
        spineProfile: { tailTipKind: TAIL_TIP_KINDS[i % TAIL_TIP_KINDS.length] },
        limbTopology: {
          legStance: LEG_STANCES[i % LEG_STANCES.length],
          limbPairs: (i % 5) as 0 | 1 | 2 | 3 | 4,
        },
        wingOrFin: { kind: WING_OR_FIN_KINDS[i % WING_OR_FIN_KINDS.length] },
        headProfile: {
          skullShape: SKULL_SHAPES[i % SKULL_SHAPES.length],
          crestKind: HEAD_CREST_KINDS[i % HEAD_CREST_KINDS.length],
          eyeCount: ([2, 4, 6] as const)[i % 3],
        },
        dorsalOrnament: {
          kind: DORSAL_ORNAMENT_KINDS[i % DORSAL_ORNAMENT_KINDS.length],
          segmentCount: 4,
        },
      });
      verifyMeshInvariants(assembleModularFaunaMesh(g), `enum-sweep-${i}-${plan}`);
    }
    // Exhaustive 50-species physics matrix across all 5 body plans x gravity/air/strangeness.
    const lodMin = [Infinity, Infinity, Infinity];
    const lodMax = [0, 0, 0];
    for (let s = 0; s < 50; s++) {
      const plan = FAUNA_BODY_PLANS[s % FAUNA_BODY_PLANS.length] as FaunaBodyPlan;
      const g = createSampleMorphologyGenome(plan, 2000 + s * 97, {
        gravityG: 0.35 + ((s * 37) % 100) * 0.02,
        airDensity: 0.35 + ((s * 53) % 100) * 0.02,
        strangeness: ((s * 19) % 101) / 100,
        nocturnal: s % 3 === 0,
      });
      const m = assembleModularFaunaMesh(g);
      verifyMeshInvariants(m, `matrix-${s}-${plan}`);
      for (let lod = 0; lod < 3; lod++) {
        lodMin[lod] = Math.min(lodMin[lod] as number, m.triCounts[lod] as number);
        lodMax[lod] = Math.max(lodMax[lod] as number, m.triCounts[lod] as number);
      }
    }
    console.info(
      `[modular-fauna] 50-species LOD tri ranges: LOD0=[${lodMin[0]}..${lodMax[0]}], LOD1=[${lodMin[1]}..${lodMax[1]}], LOD2=[${lodMin[2]}..${lodMax[2]}]`,
    );
  });

  it('compiles byte-identical output for identical genomes and meets the <= 1.2 ms per-species budget (10x CI guard)', async () => {
    const g = createSampleMorphologyGenome('glider', 999, {
      gravityG: 1.3,
      airDensity: 0.5,
      strangeness: 0.8,
      nocturnal: true,
    });
    const a = assembleModularFaunaMesh(g);
    const b = assembleModularFaunaMesh(g);
    expect(new Uint8Array(a.vertices.buffer)).toEqual(new Uint8Array(b.vertices.buffer));
    expect(new Uint8Array(a.indices.buffer)).toEqual(new Uint8Array(b.indices.buffer));
    expect(a.lodRanges).toEqual(b.lodRanges);

    // Real budget: <= 1.2 ms per species (all 3 LODs combined); 10x CI guard = 12.0 ms per Rule 9.
    const samples = FAUNA_BODY_PLANS.map((plan, idx) =>
      createSampleMorphologyGenome(plan, 1200 + idx * 37, { strangeness: 0.65, nocturnal: true }),
    );
    let cursor = 0;
    const timing = await measureBudget(
      () => {
        assembleModularFaunaMesh(samples[cursor++ % samples.length] as MorphologyGenome);
      },
      { rounds: 10, warmups: 5 },
    );
    console.info(
      `[modular-fauna] 3-LOD species compile: best=${timing.ms.toFixed(3)} ms (norm=${timing.normalisedMs.toFixed(3)} ms, factor=${timing.runnerFactor.toFixed(2)}, real budget=1.2 ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(12.0);
  });

  it('welds ellipsoid poles, lofts smooth contoured plates, and curves airfoils via Catmull-Rom (#6186)', () => {
    // 1. Welded ellipsoid poles: exactly 1 shared vertex at z = +rz and z = -rz.
    const bSphere = new SplineMeshBuilder();
    bSphere.beginLod();
    addEllipsoid(bSphere, [0, 0, 0], [0.2, 0.2, 0.2], {
      part: 0,
      segU: 10,
      segV: 6,
      tone: 0.5,
      mat: FAUNA_MATERIAL_ID.body,
    });
    bSphere.finishLod(0, false);
    let northCount = 0;
    let southCount = 0;
    for (let v = 0; v < bSphere.vertexCount; v++) {
      const base = v * FAUNA_VERTEX_FLOATS;
      const z = bSphere.verts[base + 2] ?? 0;
      if (z > 0.199) {
        northCount++;
        expect(bSphere.verts[base + 6]).toBeGreaterThan(0.99);
      } else if (z < -0.199) {
        southCount++;
        expect(bSphere.verts[base + 6]).toBeLessThan(-0.99);
      }
    }
    expect(northCount).toBe(1);
    expect(southCount).toBe(1);
    expect(bSphere.indexCount / 3).toBe(2 * 10 * (6 - 1));

    // 2. Smooth multi-ring contoured plate loft (not an 8-corner flat prism).
    const bPlate = new SplineMeshBuilder();
    bPlate.beginLod();
    addPlate(bPlate, [0, 0, 0], [0.1, 0.02, 0.08], {
      part: 0,
      tone: 0.4,
      topTone: 0.9,
      mat: FAUNA_MATERIAL_ID.crest,
      sides: 6,
      stacks: 2,
    });
    bPlate.finishLod(0, false);
    expect(bPlate.indexCount / 3).toBe(36);
    const zStops = new Set<number>();
    for (let v = 0; v < bPlate.vertexCount; v++) {
      zStops.add(Math.round((bPlate.verts[v * FAUNA_VERTEX_FLOATS + 2] ?? 0) * 1000));
    }
    // Base apex + mid rings + tip apex => >= 4 distinct Z levels.
    expect(zStops.size).toBeGreaterThanOrEqual(4);

    // 3. Catmull-Rom airfoil curvature + tapered outer wingtip extension.
    const bWing = new SplineMeshBuilder();
    bWing.beginLod();
    addAirfoil(
      bWing,
      [
        { le: [0.1, 0, 0], te: [-0.1, 0, 0], thick: 0.02, tone: 0.5, u: 0 },
        { le: [0.05, 0.3, 0.12], te: [-0.1, 0.3, 0.11], thick: 0.015, tone: 0.6, u: 0.4 },
        { le: [-0.04, 0.6, 0.08], te: [-0.14, 0.6, 0.07], thick: 0.01, tone: 0.7, u: 0.7 },
        { le: [-0.15, 0.9, -0.02], te: [-0.21, 0.9, -0.02], thick: 0.006, tone: 0.8, u: 1.0 },
      ],
      { part: 1, chordSegs: 4, spanSubdiv: 2 },
    );
    bWing.finishLod(0, false);
    let maxY = 0;
    let midSpanMaxZ = -Infinity;
    for (let v = 0; v < bWing.vertexCount; v++) {
      const base = v * FAUNA_VERTEX_FLOATS;
      const y = bWing.verts[base + 1] ?? 0;
      const z = bWing.verts[base + 2] ?? 0;
      if (y > maxY) maxY = y;
      if (y > 0.4 && y < 0.5 && z > midSpanMaxZ) midSpanMaxZ = z;
    }
    // Tip apex extends smoothly past the outer station at y = 0.9.
    expect(maxY).toBeGreaterThan(0.905);
    // Catmull-Rom arch rises above the linear chord between station 1 (z=0.12) and station 2 (z=0.08).
    expect(midSpanMaxZ).toBeGreaterThan(0.112);

    // 4. Stress check across 120 randomized genomes for strict LOD bounds & invariants.
    for (let s = 50; s < 170; s++) {
      const plan = FAUNA_BODY_PLANS[s % FAUNA_BODY_PLANS.length] as FaunaBodyPlan;
      const g = createSampleMorphologyGenome(plan, 3000 + s * 131, {
        gravityG: 0.35 + ((s * 41) % 100) * 0.02,
        airDensity: 0.35 + ((s * 59) % 100) * 0.02,
        strangeness: ((s * 23) % 101) / 100,
        nocturnal: s % 2 === 0,
      });
      verifyMeshInvariants(assembleModularFaunaMesh(g), `stress-${s}-${plan}`);
    }
  });
});
