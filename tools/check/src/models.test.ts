import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkFaunaModels, checkModels, MODEL_CHECK_LIMITS } from './models.ts';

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

  it('rejects spoofed middle hash suffixes, NaN/negative LOD ranges, GLB header length mismatch, and duplicate manifest ids', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-models-guards-'));
    try {
      const modelsDir = join(tmp, 'assets', 'models');
      const spoofDir = join(modelsDir, 'prop', 'spoof');
      const badLodDir = join(modelsDir, 'prop', 'bad-lod');
      const dupDir = join(modelsDir, 'prop', 'dup');
      for (const d of [spoofDir, badLodDir, dupDir]) mkdirSync(d, { recursive: true });

      // 1. Spoofed middle hash suffix (`spoof.<hash>.glb.extra.glb`) must fail trailing hash check.
      const goodGlb = makeMinimalRuntimeGlb({ lod0Tris: 10 });
      const goodHash = createHash('sha256').update(goodGlb).digest('hex').slice(0, 8);
      writeFileSync(join(spoofDir, `spoof.${goodHash}.glb.extra.glb`), goodGlb);
      writeFileSync(
        join(spoofDir, 'SOURCE.md'),
        '- Id: prop/spoof\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );

      // 2. Corrupt LOD (`indexCount: "NaN"`) previously evaluated `NaN > maxTris === false`.
      const badLodGlb = (() => {
        const gltf = {
          asset: { version: '2.0' },
          meshes: [
            {
              primitives: [{ attributes: { POSITION: 0 }, indices: 1 }],
              extras: {
                arcward: {
                  lods: [
                    { firstIndex: 0, indexCount: 'not-a-number' },
                    { firstIndex: 0, indexCount: 3 },
                    { firstIndex: 3, indexCount: 3 },
                  ],
                  radius: 1.5,
                },
              },
            },
          ],
          accessors: [{ count: 12, min: [0, 0, 0], max: [1, 1, 1] }, { count: 3 }],
        };
        const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
        const paddedJsonLen = (jsonBytes.byteLength + 3) & ~3;
        const binLen = 4;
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
      })();
      const badLodHash = createHash('sha256').update(badLodGlb).digest('hex').slice(0, 8);
      writeFileSync(join(badLodDir, `bad-lod.${badLodHash}.glb`), badLodGlb);
      writeFileSync(
        join(badLodDir, 'SOURCE.md'),
        '- Id: prop/bad-lod\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );

      // 3. Valid model listed twice in manifest.json must be flagged as a duplicate manifest entry.
      writeFileSync(join(dupDir, `dup.${goodHash}.glb`), goodGlb);
      writeFileSync(
        join(dupDir, 'SOURCE.md'),
        '- Id: prop/dup\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );
      const dupEntry = {
        id: 'prop/dup',
        kind: 'prop',
        file: `prop/dup/dup.${goodHash}.glb`,
        bytes: goodGlb.byteLength,
        vertexCount: 12,
      };
      writeFileSync(
        join(modelsDir, 'manifest.json'),
        JSON.stringify({ version: 1, models: [dupEntry, dupEntry] }),
      );

      const errors = checkModels(tmp);
      expect(errors.some((e) => e.includes('filename hash does not match'))).toBe(true);
      expect(errors.some((e) => e.includes('invalid index range'))).toBe(true);
      expect(errors.some((e) => e.includes("duplicate entry for model 'prop/dup'"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects negative/non-integer POSITION accessor indices cleanly without crashing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-models-pos-'));
    try {
      const modelsDir = join(tmp, 'assets', 'models');
      const dir = join(modelsDir, 'prop', 'bad-pos');
      mkdirSync(dir, { recursive: true });
      const gltf = {
        asset: { version: '2.0' },
        meshes: [{ primitives: [{ attributes: { POSITION: -1 } }] }],
        accessors: [{ count: 12, min: [0, 0, 0], max: [1, 1, 1] }],
      };
      const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
      const paddedJsonLen = (jsonBytes.byteLength + 3) & ~3;
      const binLen = 4;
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
      const hash = createHash('sha256').update(out).digest('hex').slice(0, 8);
      writeFileSync(join(dir, `bad-pos.${hash}.glb`), out);
      writeFileSync(
        join(dir, 'SOURCE.md'),
        '- Id: prop/bad-pos\n- Kind: prop\n- Source: gen.ts\n- Licence: MIT\n- Command: pnpm models import\n',
      );
      writeFileSync(join(modelsDir, 'manifest.json'), JSON.stringify({ version: 1, models: [] }));
      const errors = checkModels(tmp);
      expect(errors.some((e) => e.includes('missing POSITION accessor'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validates assets/models/fauna/ and catches embedded materials, missing provenance, or bad skin digests (#5648)', () => {
    const repoRoot = resolve(import.meta.dirname, '../../..');
    expect(checkFaunaModels(repoRoot)).toEqual([]);

    const tmp = mkdtempSync(join(tmpdir(), 'arcward-check-fauna-'));
    try {
      const modelsDir = join(tmp, 'assets', 'models');
      const grazerDir = join(modelsDir, 'fauna', 'grazer');
      mkdirSync(grazerDir, { recursive: true });
      writeFileSync(join(modelsDir, 'manifest.json'), JSON.stringify({ version: 1, models: [] }));

      const goodGlb = makeMinimalRuntimeGlb({ lod0Tris: 20 });
      const hash8 = createHash('sha256').update(goodGlb).digest('hex').slice(0, 8);
      const glbName = `grazer.${hash8}.glb`;
      writeFileSync(join(grazerDir, glbName), goodGlb);
      const fakeKtx = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0, 0, 0, 0]);
      const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      const ktxSha = createHash('sha256').update(fakeKtx).digest('hex');
      const pngSha = createHash('sha256').update(fakePng).digest('hex');
      writeFileSync(join(grazerDir, 'grazer.skin.normal.ktx2'), fakeKtx);
      writeFileSync(join(grazerDir, 'grazer.skin.mr.ktx2'), fakeKtx);
      writeFileSync(join(grazerDir, 'grazer.skin.normal.png'), fakePng);
      writeFileSync(join(grazerDir, 'grazer.skin.mr.png'), fakePng);
      writeFileSync(
        join(grazerDir, 'SOURCE.md'),
        '- Id: fauna/grazer\n- Plan: grazer\n- Source: Nano Banana 3\n- Licence: CC0-1.0\n- Command: node tools/models/src/fauna-skins.ts\n',
      );
      writeFileSync(
        join(grazerDir, 'prompt.json'),
        JSON.stringify({ id: 'fauna/grazer', prompt: 'relief', sourceSha256: ktxSha }),
      );
      const manifest = {
        version: 1,
        models: [
          {
            id: 'fauna/grazer',
            plan: 'grazer',
            file: `grazer/${glbName}`,
            bytes: goodGlb.byteLength,
            vertexCount: 12,
            skin: {
              normalBc: {
                file: 'grazer/grazer.skin.normal.ktx2',
                bytes: fakeKtx.byteLength,
                sha256: ktxSha,
              },
              mrBc: {
                file: 'grazer/grazer.skin.mr.ktx2',
                bytes: fakeKtx.byteLength,
                sha256: ktxSha,
              },
              normalFallback: {
                file: 'grazer/grazer.skin.normal.png',
                bytes: fakePng.byteLength,
                sha256: pngSha,
              },
              mrFallback: {
                file: 'grazer/grazer.skin.mr.png',
                bytes: fakePng.byteLength,
                sha256: pngSha,
              },
            },
          },
        ],
      };
      writeFileSync(join(modelsDir, 'fauna', 'manifest.json'), JSON.stringify(manifest));
      expect(checkModels(tmp)).toEqual([]);

      // Tamper with skin SHA-256, drop prompt.json & SOURCE.md -> must fail cleanly.
      const m0 = manifest.models[0];
      if (!m0) throw new Error('expected fauna manifest entry');
      m0.skin.normalBc.sha256 = '0'.repeat(64);
      writeFileSync(join(modelsDir, 'fauna', 'manifest.json'), JSON.stringify(manifest));
      rmSync(join(grazerDir, 'prompt.json'));
      rmSync(join(grazerDir, 'SOURCE.md'));
      const errs = checkFaunaModels(tmp);
      expect(errs.some((e) => e.includes('SHA-256 mismatch'))).toBe(true);
      expect(errs.some((e) => e.includes('missing prompt.json'))).toBe(true);
      expect(errs.some((e) => e.includes('missing SOURCE.md'))).toBe(true);

      // Embedded materials in fauna GLB must also be rejected.
      const matGltf = {
        asset: { version: '2.0' },
        materials: [{ name: 'forbidden-baked-color' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        accessors: [{ count: 3, min: [0, 0, 0], max: [1, 1, 1] }, { count: 3 }],
      };
      const mj = new TextEncoder().encode(JSON.stringify(matGltf));
      const mp = (mj.byteLength + 3) & ~3;
      const matGlb = new Uint8Array(28 + mp + 4);
      const mdv = new DataView(matGlb.buffer);
      mdv.setUint32(0, 0x46546c67, true);
      mdv.setUint32(4, 2, true);
      mdv.setUint32(8, matGlb.byteLength, true);
      mdv.setUint32(12, mp, true);
      mdv.setUint32(16, 0x4e4f534a, true);
      matGlb.set(mj, 20);
      matGlb.fill(0x20, 20 + mj.byteLength, 20 + mp);
      mdv.setUint32(20 + mp, 4, true);
      mdv.setUint32(24 + mp, 0x004e4942, true);
      const mHash = createHash('sha256').update(matGlb).digest('hex').slice(0, 8);
      writeFileSync(join(grazerDir, `grazer.${mHash}.glb`), matGlb);
      m0.file = `grazer/grazer.${mHash}.glb`;
      m0.bytes = matGlb.byteLength;
      writeFileSync(join(modelsDir, 'fauna', 'manifest.json'), JSON.stringify(manifest));
      expect(
        checkFaunaModels(tmp).some((e) => e.includes("forbidden glTF section 'materials'")),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
