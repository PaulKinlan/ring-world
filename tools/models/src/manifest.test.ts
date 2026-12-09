import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runModelsCli } from './cli.ts';
import {
  checkModelsDir,
  importModel,
  MODEL_LIMITS,
  type DecodedModel,
  type ModelKind,
  type ModelLodRange,
  type ModelPipelineOps,
  type SourceMesh,
} from './manifest.ts';

function makeTestMesh(triCount = 12, matId = 0): SourceMesh {
  const vCount = triCount * 3;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const materialIds = new Uint8Array(vCount).fill(matId);
  const indices = new Uint32Array(vCount);
  for (let i = 0; i < vCount; i++) {
    positions[i * 3] = (i % 3) * 0.5;
    positions[i * 3 + 1] = Math.floor(i / 3) * 0.1;
    positions[i * 3 + 2] = 0;
    normals[i * 3 + 1] = 1;
    indices[i] = i;
  }
  return { positions, normals, uvs, materialIds, indices };
}

/** Deterministic mock GLB codec for unit-testing manifest/CLI gate logic in isolation. */
function makeMockOps(opts: { forceBytes?: number; forceLod0Tris?: number } = {}): ModelPipelineOps {
  return {
    buildLods(mesh: SourceMesh, _kind: ModelKind): [SourceMesh, SourceMesh, SourceMesh] {
      const lod0 = mesh;
      const lod1: SourceMesh = {
        ...mesh,
        indices: mesh.indices.slice(0, Math.max(3, Math.floor(mesh.indices.length / 6) * 3)),
      };
      const lod2: SourceMesh = { ...mesh, indices: mesh.indices.slice(0, 3) };
      return [lod0, lod1, lod2];
    },
    bakeMasks(mesh: SourceMesh): Uint8Array {
      const vCount = mesh.positions.length / 3;
      const masks = new Uint8Array(vCount * 4);
      for (let i = 0; i < vCount; i++) {
        masks[i * 4] = mesh.materialIds[i] ?? 0;
        masks[i * 4 + 1] = 255;
      }
      return masks;
    },
    encodeModelGlb(
      mesh: SourceMesh,
      masks: Uint8Array,
      encOpts?: { lods?: readonly ModelLodRange[] },
    ): Uint8Array {
      const lods = encOpts?.lods ?? [{ firstIndex: 0, indexCount: mesh.indices.length }];
      const payload = JSON.stringify({
        vCount: mesh.positions.length / 3,
        lods: opts.forceLod0Tris
          ? [{ firstIndex: 0, indexCount: opts.forceLod0Tris * 3 }, ...lods.slice(1)]
          : lods,
        maxMat: Math.max(0, ...masks.filter((_, i) => i % 4 === 0)),
      });
      const encoded = new TextEncoder().encode(payload);
      if (opts.forceBytes && opts.forceBytes > encoded.byteLength) {
        const padded = new Uint8Array(opts.forceBytes);
        padded.set(encoded);
        return padded;
      }
      return encoded;
    },
    decodeModelGlb(bytes: Uint8Array): DecodedModel {
      const end = bytes.indexOf(0);
      const slice = end >= 0 ? bytes.subarray(0, end) : bytes;
      const parsed = JSON.parse(new TextDecoder().decode(slice)) as {
        vCount: number;
        lods: ModelLodRange[];
        maxMat: number;
      };
      const masks = new Uint8Array(parsed.vCount * 4);
      if (parsed.vCount > 0) masks[0] = parsed.maxMat;
      return {
        positions: new Float32Array(parsed.vCount * 3),
        normalsOct: new Int16Array(parsed.vCount * 2),
        uvs: new Uint16Array(parsed.vCount * 2),
        masks,
        indices: new Uint16Array(parsed.lods.reduce((sum, l) => sum + l.indexCount, 0)),
        lods: parsed.lods,
        boundsM: { min: [0, 0, 0], max: [1, 1, 1], radius: 1.5 },
      };
    },
  };
}

describe('tools-model-import-cli manifest & CLI (#1112)', () => {
  it('passes check on an empty models directory with empty manifest.json', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-models-empty-'));
    try {
      writeFileSync(
        join(tmp, 'manifest.json'),
        `${JSON.stringify({ version: 1, models: [] }, null, 2)}\n`,
      );
      const res = checkModelsDir(tmp, makeMockOps().decodeModelGlb);
      expect(res.errors).toEqual([]);
      expect(res.manifest.models).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('imports a generator script, writes content-hashed .glb + SOURCE.md + manifest.json, and passes check', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-models-import-'));
    try {
      const genPath = join(tmp, 'gen.mjs');
      writeFileSync(
        genPath,
        `export default function build() {
          return {
            positions: new Float32Array([0,0,0, 1,0,0, 0,1,0, 0,0,1, 1,0,1, 0,1,1]),
            normals: new Float32Array([0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0]),
            uvs: new Float32Array([0,0, 1,0, 0,1, 0,0, 1,0, 0,1]),
            materialIds: new Uint8Array([0,0,0, 1,1,1]),
            indices: new Uint32Array([0,1,2, 3,4,5]),
          };
        }\n`,
      );
      const modelsDir = join(tmp, 'assets', 'models');
      mkdirSync(modelsDir, { recursive: true });
      const ops = makeMockOps();

      const cliRes = await runModelsCli(
        [
          'import',
          genPath,
          '--id',
          'ruin/arch-0',
          '--kind',
          'ruin',
          '--licence',
          'MIT',
          '--materials',
          'stone,moss',
          '--dir',
          modelsDir,
        ],
        tmp,
        ops,
      );
      expect(cliRes.code).toBe(0);
      expect(cliRes.stdout[0]).toContain('imported ruin/arch-0');

      const checkRes = await runModelsCli(['check', '--dir', modelsDir], tmp, ops);
      expect(checkRes.code).toBe(0);
      expect(checkRes.stdout[0]).toContain('models check passed (1 models');

      const sourceMd = readFileSync(join(modelsDir, 'ruin', 'arch-0', 'SOURCE.md'), 'utf8');
      expect(sourceMd).toContain('- Id: ruin/arch-0');
      expect(sourceMd).toContain('- Kind: ruin');
      expect(sourceMd).toContain('- Licence: MIT');
      expect(sourceMd).toContain('- Materials: stone, moss');

      // Removing SOURCE.md must fail check clearly.
      rmSync(join(modelsDir, 'ruin', 'arch-0', 'SOURCE.md'));
      const missingSource = checkModelsDir(modelsDir, ops.decodeModelGlb);
      expect(missingSource.errors.some((e) => e.includes('missing SOURCE.md'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses a model over triangle or byte limits with the actual number and the limit in the error message', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-models-limits-'));
    try {
      const genPath = join(tmp, 'tiny.mjs');
      writeFileSync(
        genPath,
        `export default () => ({
          positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]),
          normals: new Float32Array([0,1,0, 0,1,0, 0,1,0]),
          uvs: new Float32Array([0,0, 1,0, 0,1]),
          materialIds: new Uint8Array([0,0,0]),
          indices: new Uint32Array([0,1,2]),
        });\n`,
      );
      const modelsDir = join(tmp, 'models');
      mkdirSync(modelsDir, { recursive: true });

      const tooManyTris = MODEL_LIMITS.prop.maxTrianglesPerLod[0] + 150;
      await expect(
        importModel({
          sourcePath: genPath,
          id: 'prop/too-dense',
          kind: 'prop',
          licence: 'CC0-1.0',
          modelsDir,
          command: 'pnpm models import',
          ops: makeMockOps({ forceLod0Tris: tooManyTris }),
        }),
      ).rejects.toThrow(
        `${tooManyTris} triangles, exceeding limit ${MODEL_LIMITS.prop.maxTrianglesPerLod[0]}`,
      );

      const tooBigBytes = MODEL_LIMITS.prop.maxFileBytes + 512;
      await expect(
        importModel({
          sourcePath: genPath,
          id: 'prop/too-big',
          kind: 'prop',
          licence: 'CC0-1.0',
          modelsDir,
          command: 'pnpm models import',
          ops: makeMockOps({ forceBytes: tooBigBytes }),
        }),
      ).rejects.toThrow(`${tooBigBytes} bytes exceeds limit ${MODEL_LIMITS.prop.maxFileBytes}`);

      // Also verify makeTestMesh helper produces valid over-material rejection.
      const badMatMesh = makeTestMesh(4, 9);
      const badMatPath = join(tmp, 'bad-mat.mjs');
      writeFileSync(
        badMatPath,
        `export default () => ({
          positions: new Float32Array(${JSON.stringify(Array.from(badMatMesh.positions))}),
          normals: new Float32Array(${JSON.stringify(Array.from(badMatMesh.normals))}),
          uvs: new Float32Array(${JSON.stringify(Array.from(badMatMesh.uvs))}),
          materialIds: new Uint8Array(${JSON.stringify(Array.from(badMatMesh.materialIds))}),
          indices: new Uint32Array(${JSON.stringify(Array.from(badMatMesh.indices))}),
        });\n`,
      );
      await expect(
        importModel({
          sourcePath: badMatPath,
          id: 'prop/too-many-mats',
          kind: 'prop',
          licence: 'MIT',
          modelsDir,
          command: 'pnpm models import',
          ops: makeMockOps(),
        }),
      ).rejects.toThrow('material id 9 exceeds limit 7');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
