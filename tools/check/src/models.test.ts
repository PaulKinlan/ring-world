import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkModels, MODEL_CHECK_LIMITS } from './models.ts';

function makeMinimalRuntimeGlb(opts: { lod0Tris: number; padBytes?: number }): Uint8Array {
  const gltf = {
    asset: { version: '2.0' },
    meshes: [
      {
        primitives: [{ attributes: { POSITION: 0 }, indices: 1 }],
        extras: {
          arcward: {
            lods: [
              { firstIndex: 0, indexCount: opts.lod0Tris * 3 },
              { firstIndex: opts.lod0Tris * 3, indexCount: 3 },
              { firstIndex: opts.lod0Tris * 3 + 3, indexCount: 3 },
            ],
            radius: 1.5,
          },
        },
      },
    ],
    accessors: [{ count: 12, min: [0, 0, 0], max: [1, 1, 1] }, { count: opts.lod0Tris * 3 }],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedJsonLen = (jsonBytes.byteLength + 3) & ~3;
  const binLen = opts.padBytes ?? 4;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + binLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, paddedJsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < paddedJsonLen; i++) out[20 + i] = 0x20;
  const binOff = 20 + paddedJsonLen;
  dv.setUint32(binOff, binLen, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  return out;
}

describe('checkModels repo gate (#1112)', () => {
  it('passes on an empty assets/models/ with valid manifest.json', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-models-empty-'));
    try {
      const dir = join(tmp, 'assets', 'models');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: 1, models: [] }));
      expect(checkModels(tmp)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects missing SOURCE.md, over-budget triangles, over-budget file bytes, and out-of-sync manifest', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-models-bad-'));
    try {
      const modelsDir = join(tmp, 'assets', 'models');
      const goodDir = join(modelsDir, 'prop', 'good');
      const overTriDir = join(modelsDir, 'prop', 'over-tri');
      const overByteDir = join(modelsDir, 'prop', 'over-byte');
      const noSourceDir = join(modelsDir, 'prop', 'no-source');
      for (const d of [goodDir, overTriDir, overByteDir, noSourceDir])
        mkdirSync(d, { recursive: true });

      const goodGlb = makeMinimalRuntimeGlb({ lod0Tris: 20 });
      const goodHash = createHash('sha256').update(goodGlb).digest('hex').slice(0, 8);
      writeFileSync(join(goodDir, `good.${goodHash}.glb`), goodGlb);
      writeFileSync(
        join(goodDir, 'SOURCE.md'),
        '- Id: prop/good\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );

      const overTriGlb = makeMinimalRuntimeGlb({
        lod0Tris: MODEL_CHECK_LIMITS.prop.maxTrianglesPerLod[0] + 10,
      });
      const overTriHash = createHash('sha256').update(overTriGlb).digest('hex').slice(0, 8);
      writeFileSync(join(overTriDir, `over-tri.${overTriHash}.glb`), overTriGlb);
      writeFileSync(
        join(overTriDir, 'SOURCE.md'),
        '- Id: prop/over-tri\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );

      const overByteGlb = makeMinimalRuntimeGlb({
        lod0Tris: 10,
        padBytes: MODEL_CHECK_LIMITS.prop.maxFileBytes + 64,
      });
      const overByteHash = createHash('sha256').update(overByteGlb).digest('hex').slice(0, 8);
      writeFileSync(join(overByteDir, `over-byte.${overByteHash}.glb`), overByteGlb);
      writeFileSync(
        join(overByteDir, 'SOURCE.md'),
        '- Id: prop/over-byte\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );

      writeFileSync(join(noSourceDir, `no-source.${goodHash}.glb`), goodGlb);
      writeFileSync(join(modelsDir, 'manifest.json'), JSON.stringify({ version: 1, models: [] }));

      const errors = checkModels(tmp);
      expect(errors.some((e) => e.includes('missing SOURCE.md'))).toBe(true);
      expect(
        errors.some((e) =>
          e.includes(`exceeding limit ${MODEL_CHECK_LIMITS.prop.maxTrianglesPerLod[0]}`),
        ),
      ).toBe(true);
      expect(
        errors.some((e) => e.includes(`exceeds limit ${MODEL_CHECK_LIMITS.prop.maxFileBytes}`)),
      ).toBe(true);
      expect(errors.some((e) => e.includes("missing entry for discovered model 'prop/good'"))).toBe(
        true,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
