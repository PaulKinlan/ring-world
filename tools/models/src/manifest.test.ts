import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MODEL_LIMITS,
  MODEL_LOD_COUNT,
  MODEL_MANIFEST_VERSION,
  type SourceMesh,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { parseModelsCliArgs, runModelsCli } from './cli.ts';
import { decodeModelGlb, encodeModelGlb } from './glb/glb.ts';
import { bakeMasks } from './glb/masks.ts';
import {
  checkModelsDir,
  DEFAULT_MODEL_PIPELINE_OPS,
  formatSourceMd,
  importModel,
  loadGeneratorMesh,
  packSharedLods,
  sha256Prefix8,
} from './manifest.ts';

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-models-cli-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function makeCubeGeneratorCode(): string {
  return `
export default function generate() {
  // Simple closed tetrahedron/box-like mesh (4 verts, 4 tris) with 1 material slot.
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 0, 1,
    0.33, 1, 0.33,
  ]);
  const normals = new Float32Array([
    0, -1, 0,
    1, 0, 0,
    0, 0, 1,
    0, 1, 0,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 0.5, 0.5]);
  const materialIds = new Uint8Array([0, 0, 0, 0]);
  const indices = new Uint32Array([
    0, 1, 2,
    0, 3, 1,
    1, 3, 2,
    2, 3, 0,
  ]);
  return {
    mesh: { positions, normals, uvs, materialIds, indices },
    materials: ['stone'],
  };
}
`;
}

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('tools-model-import-cli (#1112)', () => {
  it('parses import/check CLI flags including --export and typed --arg', () => {
    const parsed = parseModelsCliArgs([
      'import',
      'tools/models/generate/ruins/index.ts',
      '--export',
      'buildRuinPiece',
      '--arg',
      'wall',
      '--arg',
      '1',
      '--id',
      'ruin/wall-1',
      '--kind',
      'ruin',
      '--licence',
      'Arcward procedural',
      '--materials',
      'stone,trim',
    ]);
    expect(parsed.subcommand).toBe('import');
    expect(parsed.exportName).toBe('buildRuinPiece');
    expect(parsed.generatorArgs).toEqual(['wall', 1]);
    expect(parsed.id).toBe('ruin/wall-1');
    expect(parsed.materials).toEqual(['stone', 'trim']);
  });

  it('imports a generator through real buildLods/bakeMasks/encodeModelGlb, writes SOURCE.md + manifest.json, and passes both CLI check and tools/check', async () => {
    await withTempDir(async (root) => {
      const genPath = join(root, 'gen-prop.mjs');
      const modelsDir = join(root, 'assets', 'models');
      mkdirSync(modelsDir, { recursive: true });
      writeFileSync(genPath, makeCubeGeneratorCode());

      const imp = await runModelsCli(
        [
          'import',
          genPath,
          '--id',
          'prop/test-marker',
          '--kind',
          'prop',
          '--licence',
          'CC0-1.0',
          '--dir',
          modelsDir,
        ],
        root,
      );
      expect(imp.code).toBe(0);
      expect(imp.stderr).toEqual([]);
      expect(imp.stdout[0]).toContain('imported prop/test-marker');

      const manifestPath = join(modelsDir, 'manifest.json');
      const sourcePath = join(modelsDir, 'prop', 'test-marker', 'SOURCE.md');
      expect(existsSync(manifestPath)).toBe(true);
      expect(existsSync(sourcePath)).toBe(true);

      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      expect(manifest.version).toBe(MODEL_MANIFEST_VERSION);
      expect(manifest.models).toHaveLength(1);
      expect(manifest.models[0].id).toBe('prop/test-marker');
      expect(manifest.models[0].lods).toHaveLength(MODEL_LOD_COUNT);
      expect(manifest.models[0].materials).toEqual(['stone']);

      // Re-decoding the written runtime GLB succeeds with valid 3-LOD ranges.
      const glbBytes = new Uint8Array(readFileSync(join(modelsDir, manifest.models[0].file)));
      const decoded = decodeModelGlb(glbBytes);
      expect(decoded.lods).toHaveLength(MODEL_LOD_COUNT);
      const jsonLen = new DataView(
        glbBytes.buffer,
        glbBytes.byteOffset,
        glbBytes.byteLength,
      ).getUint32(12, true);
      const gltfJson = new TextDecoder().decode(glbBytes.subarray(20, 20 + jsonLen));
      expect(gltfJson).toContain('EXT_meshopt_compression');

      // `pnpm models check` passes cleanly.
      const chk = await runModelsCli(['check', '--dir', modelsDir], root);
      expect(chk.code).toBe(0);

      // Mutating manifest.json causes `models check` to fail.
      writeFileSync(manifestPath, '{"version":1,"models":[]}\n');
      const drift = await runModelsCli(['check', '--dir', modelsDir], root);
      expect(drift.code).toBe(1);
      expect(drift.stderr.join('\n')).toContain('manifest.json: out of sync');

      // Removing SOURCE.md fails check per AGENTS.md Rule 5.
      rmSync(sourcePath);
      const missingSource = checkModelsDir(modelsDir);
      expect(missingSource.errors.join('\n')).toContain('missing SOURCE.md');
    });
  });

  it('refuses models exceeding triangle or byte limits with both value and limit in the error message', async () => {
    await withTempDir(async (root) => {
      const modelsDir = join(root, 'assets', 'models');
      mkdirSync(modelsDir, { recursive: true });

      // Build a valid runtime GLB with LOD 2 exceeding prop's 250-triangle limit (300 tris).
      const triCount = 300;
      const positions = new Float32Array(triCount * 3 * 3);
      const normals = new Float32Array(triCount * 3 * 3);
      const uvs = new Float32Array(triCount * 3 * 2);
      const materialIds = new Uint8Array(triCount * 3);
      const indices = new Uint32Array(triCount * 3);
      for (let t = 0; t < triCount; t++) {
        const b = t * 3;
        positions[b * 3] = t * 0.01;
        positions[(b + 1) * 3] = t * 0.01 + 0.005;
        positions[(b + 2) * 3] = t * 0.01;
        positions[(b + 2) * 3 + 1] = 0.01;
        for (let k = 0; k < 3; k++) {
          normals[(b + k) * 3 + 2] = 1;
          indices[b + k] = b + k;
        }
      }
      const mesh = { positions, normals, uvs, materialIds, indices };
      const masks = bakeMasks(mesh);
      const glb = encodeModelGlb(mesh, masks, {
        lods: [
          { firstIndex: 0, indexCount: triCount * 3 },
          { firstIndex: 0, indexCount: triCount * 3 },
          { firstIndex: 0, indexCount: triCount * 3 },
        ],
      });
      const overGlbPath = join(root, 'over-prop.glb');
      writeFileSync(overGlbPath, glb);

      await expect(
        importModel({
          sourcePath: overGlbPath,
          id: 'prop/too-dense',
          kind: 'prop',
          licence: 'CC0-1.0',
          modelsDir,
          command: 'pnpm models import over-prop.glb',
          ops: DEFAULT_MODEL_PIPELINE_OPS,
        }),
      ).rejects.toThrow(
        `300 triangles, exceeding limit ${MODEL_LIMITS.prop.maxTrianglesPerLod[2]}`,
      );

      // File byte limit check: pass an oversized GLB (> 1 MiB).
      const bigPad = new Uint8Array(MODEL_LIMITS.prop.maxFileBytes + 64);
      bigPad.set(glb, 0);
      const bigGlbPath = join(root, 'too-big.glb');
      writeFileSync(bigGlbPath, bigPad);
      await expect(
        importModel({
          sourcePath: bigGlbPath,
          id: 'prop/too-big',
          kind: 'prop',
          licence: 'CC0-1.0',
          modelsDir,
          command: 'pnpm models import too-big.glb',
          ops: {
            ...DEFAULT_MODEL_PIPELINE_OPS,
            decodeModelGlb: () => decodeModelGlb(glb),
          },
        }),
      ).rejects.toThrow(
        `${bigPad.byteLength} bytes exceeds limit ${MODEL_LIMITS.prop.maxFileBytes} bytes`,
      );
    });
  });

  it('imports real committed personal-ship and ruin-kit generators end-to-end', async () => {
    await withTempDir(async (root) => {
      const modelsDir = join(root, 'assets', 'models');
      mkdirSync(modelsDir, { recursive: true });

      const shipRes = await runModelsCli(
        [
          'import',
          resolve(REPO_ROOT, 'tools/models/generate/personal-ship.ts'),
          '--id',
          'craft/personal-ship',
          '--kind',
          'craft',
          '--licence',
          'Arcward procedural',
          '--materials',
          'hull,trim,glass,thruster,underside',
          '--dir',
          modelsDir,
        ],
        REPO_ROOT,
      );
      expect(shipRes.stderr).toEqual([]);
      expect(shipRes.code).toBe(0);

      const ruinRes = await runModelsCli(
        [
          'import',
          resolve(REPO_ROOT, 'tools/models/generate/ruins/index.ts'),
          '--export',
          'buildRuinPiece',
          '--arg',
          'plinth',
          '--arg',
          '1',
          '--id',
          'ruin/plinth-1',
          '--kind',
          'ruin',
          '--licence',
          'Arcward procedural',
          '--materials',
          'primary,secondary,accent,metal,trim,stone,marking,glass',
          '--dir',
          modelsDir,
        ],
        REPO_ROOT,
      );
      expect(ruinRes.stderr).toEqual([]);
      expect(ruinRes.code).toBe(0);

      const chk = await runModelsCli(['check', '--dir', modelsDir], REPO_ROOT);
      expect(chk.stderr).toEqual([]);
      expect(chk.code).toBe(0);
    });
  });

  it('rejects missing CLI option values and requires trailing SHA-256 hash suffix on .glb filenames', async () => {
    for (const flag of [
      '--id',
      '--kind',
      '--licence',
      '--export',
      '--materials',
      '--dir',
      '--out',
    ]) {
      expect(() => parseModelsCliArgs(['import', 'gen.ts', flag])).toThrow(
        `${flag} requires a value`,
      );
    }

    await withTempDir((root) => {
      const modelsDir = join(root, 'assets', 'models');
      const modelDir = join(modelsDir, 'prop', 'spoof');
      mkdirSync(modelDir, { recursive: true });
      const mesh = {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
        uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
        materialIds: new Uint8Array([0, 0, 0]),
        indices: new Uint32Array([0, 1, 2]),
      };
      const bytes = encodeModelGlb(mesh, bakeMasks(mesh), {
        lods: [
          { firstIndex: 0, indexCount: 3 },
          { firstIndex: 0, indexCount: 3 },
          { firstIndex: 0, indexCount: 3 },
        ],
      });
      // Embed the actual SHA-256 prefix in the middle (not trailing `.hash.glb`) — must fail hash check!
      const fakeSuffixName = `spoof.${sha256Prefix8(bytes)}.glb.extra.glb`;
      writeFileSync(join(modelDir, fakeSuffixName), bytes);
      writeFileSync(
        join(modelDir, 'SOURCE.md'),
        [
          '# prop/spoof',
          '- Id: prop/spoof',
          '- Kind: prop',
          '- Source: gen.ts',
          '- Licence: MIT',
          '- Materials: stone',
          `- File: ${fakeSuffixName}`,
          '- Command: pnpm models import gen.ts',
        ].join('\n'),
      );
      const checked = checkModelsDir(modelsDir);
      expect(checked.errors.some((e) => e.includes('filename hash does not match'))).toBe(true);
    });
  });

  it('guards prototype-chain export lookup, SOURCE.md injection, shared LOD buffers, mismatched File:, and symlinks', async () => {
    expect(() => sha256Prefix8('abc' as unknown as Uint8Array)).toThrow(TypeError);

    const sanitized = formatSourceMd({
      id: 'prop/clean',
      kind: 'prop',
      source: 'gen.ts\n- Id: prop/evil',
      licence: 'CC0-1.0\r\n- Kind: station',
      materials: ['stone'],
      file: 'clean.00000000.glb',
      command: 'pnpm models import\n- Id: prop/forged',
    });
    expect(sanitized.match(/^- Id:/gm)).toHaveLength(1);
    expect(sanitized.match(/^- Kind:/gm)).toHaveLength(1);

    const baseMesh: SourceMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      materialIds: new Uint8Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const separateMesh: SourceMesh = {
      ...baseMesh,
      positions: new Float32Array(baseMesh.positions),
    };
    expect(() =>
      packSharedLods([baseMesh, baseMesh] as unknown as [SourceMesh, SourceMesh, SourceMesh]),
    ).toThrow(RangeError);
    expect(() => packSharedLods([baseMesh, separateMesh, baseMesh])).toThrow(
      /does not share vertex buffers/,
    );

    await withTempDir(async (root) => {
      const genPath = join(root, 'gen-proto.mjs');
      const modelsDir = join(root, 'assets', 'models');
      mkdirSync(modelsDir, { recursive: true });
      writeFileSync(genPath, makeCubeGeneratorCode());

      await expect(loadGeneratorMesh(genPath, { exportName: 'toString' })).rejects.toThrow(
        /export 'toString' not found/,
      );
      await expect(loadGeneratorMesh('   ')).rejects.toThrow(/non-empty string/);

      await expect(
        importModel({
          sourcePath: genPath,
          id: 'prop/inject',
          kind: 'prop',
          licence: 'MIT\n- Id: prop/forged',
          modelsDir,
          command: 'pnpm models import',
        }),
      ).rejects.toThrow(/single line/);

      await expect(
        importModel(null as unknown as Parameters<typeof importModel>[0]),
      ).rejects.toThrow(/must be an object/);

      // Verify File: mismatch is caught and symlink cycles under modelsDir do not loop.
      const modelDir = join(modelsDir, 'prop', 'mismatch');
      mkdirSync(modelDir, { recursive: true });
      const bytes = encodeModelGlb(baseMesh, bakeMasks(baseMesh), {
        lods: [
          { firstIndex: 0, indexCount: 3 },
          { firstIndex: 0, indexCount: 3 },
          { firstIndex: 0, indexCount: 3 },
        ],
      });
      const realFile = `mismatch.${sha256Prefix8(bytes)}.glb`;
      writeFileSync(join(modelDir, realFile), bytes);
      writeFileSync(
        join(modelDir, 'SOURCE.md'),
        [
          '# prop/mismatch',
          '- Id: prop/mismatch',
          '- Kind: prop',
          '- Source: gen.ts',
          '- Licence: MIT',
          '- Materials: stone',
          '- File: wrong.00000000.glb',
          '- Command: pnpm models import gen.ts',
        ].join('\n'),
      );
      symlinkSync(modelsDir, join(modelDir, 'loop'));

      const checked = checkModelsDir(
        modelsDir,
        decodeModelGlb,
        null as unknown as { write?: boolean },
      );
      expect(checked.errors.some((e) => e.includes('does not match runtime GLB'))).toBe(true);
    });
  });
});
