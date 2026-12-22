import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MODEL_LIMITS, MODEL_MASK, MODEL_MASK_BYTES } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeModelGlb } from '../glb/glb.ts';
import {
  buildExplorerSuitRecipe,
  EXPLORER_RELIEF_BC5_SIZE,
  EXPLORER_RELIEF_FALLBACK_SIZE,
  EXPLORER_RELIEF_PROMPT,
  EXPLORER_RELIEF_ROUGHNESS,
  EXPLORER_RELIEF_RUNTIME_SIZE,
  EXPLORER_SUIT_BONE,
  EXPLORER_SUIT_MATERIALS,
  EXPLORER_SUIT_MODEL_ID,
  generateExplorerReliefPlate,
  packExplorerSuitRelief,
  publishExplorerSuitAssets,
} from '../index.ts';
import { buildExplorerParts } from './explorer-suit-parts.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Wave 44-B Explorer Suit sculpt & PBR relief recipe (#5874)', () => {
  it('builds a grounded, colour-free 3-LOD articulated rig with bone IDs 0..11 and valid normals/bounds', () => {
    const parts = buildExplorerParts();
    expect(parts.length).toBeGreaterThanOrEqual(14);

    const suit = buildExplorerSuitRecipe();
    const limits = MODEL_LIMITS.prop.maxTrianglesPerLod;
    expect(suit.triangleCounts[0]).toBeGreaterThanOrEqual(3800);
    expect(suit.triangleCounts[0]).toBeLessThanOrEqual(limits[0]);
    expect(suit.triangleCounts[1]).toBeLessThanOrEqual(limits[1]);
    expect(suit.triangleCounts[2]).toBeLessThanOrEqual(limits[2]);
    expect(suit.triangleCounts[0]).toBeGreaterThan(suit.triangleCounts[1]);
    expect(suit.triangleCounts[1]).toBeGreaterThan(suit.triangleCounts[2]);

    // Grounded height around ~1.8 m, centered on X/Z.
    expect(suit.boundsM.min[1]).toBeCloseTo(0, 3);
    expect(suit.boundsM.max[1]).toBeGreaterThan(1.7);
    expect(suit.boundsM.max[1]).toBeLessThan(2.0);
    expect(Math.abs(suit.boundsM.min[0] + suit.boundsM.max[0])).toBeLessThan(0.01);

    const decoded = decodeModelGlb(suit.glb);
    expect(decoded.lods).toHaveLength(3);
    expect(decoded.positions.length / 3).toBe(suit.vertexCount);

    // Every bone (0..11) and key materials (primary, secondary, accent, metal, trim, glass) survive.
    const seenBones = new Set<number>();
    const seenMats = new Set<number>();
    for (let i = 0; i < suit.vertexCount; i++) {
      const mat = decoded.masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] ?? 0;
      const bone = decoded.masks[i * MODEL_MASK_BYTES + MODEL_MASK.spare] ?? 0;
      seenMats.add(mat);
      seenBones.add(bone);
    }
    for (const boneId of Object.values(EXPLORER_SUIT_BONE)) {
      expect(seenBones.has(boneId)).toBe(true);
    }
    expect(seenMats.has(0)).toBe(true); // primary armor
    expect(seenMats.has(1)).toBe(true); // woven suit
    expect(seenMats.has(2)).toBe(true); // beacon crystal
    expect(seenMats.has(3)).toBe(true); // brushed metal
    expect(seenMats.has(4)).toBe(true); // trim
    expect(seenMats.has(7)).toBe(true); // curved glass visor
    expect(suit.meshoptGlb.byteLength).toBeLessThan(suit.glb.byteLength);
  });

  it('generates colour-free toroidal-seamless PBR relief plates & Rule 5 provenance', () => {
    const plate = generateExplorerReliefPlate(EXPLORER_RELIEF_BC5_SIZE);
    expect(plate.size).toBe(EXPLORER_RELIEF_BC5_SIZE);
    expect(plate.rgb24.byteLength).toBe(EXPLORER_RELIEF_BC5_SIZE * EXPLORER_RELIEF_BC5_SIZE * 3);
    // Zero chroma: strictly R === G === B across the entire source plate.
    for (let i = 0; i < plate.rgb24.byteLength; i += 3) {
      expect(plate.rgb24[i]).toBe(plate.rgb24[i + 1]);
      expect(plate.rgb24[i]).toBe(plate.rgb24[i + 2]);
    }

    const relief = packExplorerSuitRelief(plate.rgb24, plate.size, {
      sourceSha256: plate.sourceSha256,
    });
    expect(relief.size).toBe(EXPLORER_RELIEF_BC5_SIZE);
    expect(relief.fallbackSize).toBe(EXPLORER_RELIEF_FALLBACK_SIZE);
    expect(relief.runtimeSize).toBe(EXPLORER_RELIEF_RUNTIME_SIZE);
    expect(relief.seamless.passed).toBe(true);
    expect(relief.seamless.tiltMagnitude).toBeLessThan(0.04);
    expect(relief.repaired).toBe(false);
    expect(EXPLORER_RELIEF_ROUGHNESS.minRoughness).toBeLessThan(
      EXPLORER_RELIEF_ROUGHNESS.maxRoughness,
    );

    const out = mkdtempSync(join(tmpdir(), 'explorer-suit-test-'));
    tempDirs.push(out);
    const published = publishExplorerSuitAssets({ outDir: out });
    expect(existsSync(published.glbPath)).toBe(true);
    expect(existsSync(join(out, 'SOURCE.md'))).toBe(true);
    expect(existsSync(join(out, 'prompt.json'))).toBe(true);
    expect(existsSync(join(out, 'README.md'))).toBe(true);

    const promptDoc = JSON.parse(readFileSync(join(out, 'prompt.json'), 'utf8')) as {
      id: string;
      prompt: string;
    };
    expect(promptDoc.id).toBe(EXPLORER_SUIT_MODEL_ID);
    expect(promptDoc.prompt).toBe(EXPLORER_RELIEF_PROMPT);
  }, 60_000); // Generates a full-size relief plate: about 3 s on an idle core.

  it('keeps checked-in assets/models/explorer/** synchronized with deterministic recipe output', () => {
    const dir = join(REPO_ROOT, 'assets/models/explorer');
    const sourceMd = readFileSync(join(dir, 'SOURCE.md'), 'utf8');
    expect(sourceMd).toContain(`Id: ${EXPLORER_SUIT_MODEL_ID}`);
    expect(sourceMd).toContain(`Materials: ${EXPLORER_SUIT_MATERIALS.join(', ')}`);

    const suit = buildExplorerSuitRecipe();
    const expectedHash8 = createHash('sha256').update(suit.meshoptGlb).digest('hex').slice(0, 8);
    const glbPath = join(dir, `explorer-suit.${expectedHash8}.glb`);
    expect(existsSync(glbPath)).toBe(true);
    expect(readFileSync(glbPath)).toEqual(Buffer.from(suit.meshoptGlb));
  });

  it('keeps paired L/R limb bones strictly symmetric across all 3 LODs with outward normals (#6578)', () => {
    const suit = buildExplorerSuitRecipe();
    const pairs: readonly [number, number][] = [
      [EXPLORER_SUIT_BONE.leftUpperArm, EXPLORER_SUIT_BONE.rightUpperArm],
      [EXPLORER_SUIT_BONE.leftForearm, EXPLORER_SUIT_BONE.rightForearm],
      [EXPLORER_SUIT_BONE.leftThigh, EXPLORER_SUIT_BONE.rightThigh],
      [EXPLORER_SUIT_BONE.leftShin, EXPLORER_SUIT_BONE.rightShin],
    ];
    for (const lod of suit.lods) {
      const counts = new Int32Array(12);
      for (let i = 0; i + 2 < lod.indices.length; i += 3) {
        const bone = suit.boneIds[lod.indices[i] ?? 0] ?? 0;
        counts[bone] = (counts[bone] ?? 0) + 1;
      }
      for (const [l, r] of pairs) {
        expect(counts[l]).toBeGreaterThan(0);
        expect(counts[l]).toBe(counts[r]);
      }
    }
    for (let i = 0; i < suit.vertexCount; i++) {
      const o = i * 3;
      const len = Math.hypot(
        suit.mesh.normals[o] ?? 0,
        suit.mesh.normals[o + 1] ?? 0,
        suit.mesh.normals[o + 2] ?? 0,
      );
      expect(len).toBeCloseTo(1, 3);
    }
  });
});
