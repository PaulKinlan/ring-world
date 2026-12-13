import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { FAUNA_BODY_PLANS, type FaunaBodyPlan, type FaunaImportNodeInput } from './fauna-import.ts';
import {
  FAUNA_EXACT_RDO,
  FAUNA_MR_RDO,
  FAUNA_NORMAL_RDO,
  FAUNA_SEAM_RATIO_MAX,
  FAUNA_TILT_MAX,
} from './fauna-skin-codec.ts';
import {
  type BuildMeshoptFaunaPackOptions,
  type BuildMeshoptFaunaPackResult,
  buildMeshoptFaunaPack,
  FAUNA_PACK_MAX_BYTES,
  FAUNA_SKIN_BC5_SIZE,
  FAUNA_SKIN_FALLBACK_SIZE,
  FAUNA_SKIN_GLOBAL_SUFFIX,
  FAUNA_SKIN_MR_MAX_BYTES,
  FAUNA_SKIN_NORMAL_MAX_BYTES,
  FAUNA_SKIN_SPECS,
  type FaunaModelManifestEntryWithSkin,
  type FaunaRoughnessProfile,
  type FaunaSkinFileRef,
  type FaunaSkinManifestRef,
  type FaunaSkinSpec,
  type PackedFaunaSkin,
  type PackFaunaSkinOptions,
  packFaunaSkinPlanes,
} from './fauna-skins.ts';
import { EXT_MESHOPT_COMPRESSION } from './meshopt.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Deterministic seamless toroidal relief plate (RGB24) for unit tests. */
function makeSeamlessPlate(
  size: number,
  freq = 6,
  tint: readonly [number, number, number] = [1, 1, 1],
): Uint8Array {
  const out = new Uint8Array(size * size * 3);
  const twoPi = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    const v = (y / size) * twoPi;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * twoPi;
      const h =
        0.5 +
        0.24 * Math.sin(u * freq) * Math.cos(v * freq) +
        0.14 * Math.sin((u + v) * (freq * 2)) +
        0.08 * Math.cos((u * 3 - v * 2) * freq);
      const val = Math.max(0, Math.min(255, Math.round(h * 255)));
      const o = (y * size + x) * 3;
      out[o] = Math.min(255, Math.round(val * tint[0]));
      out[o + 1] = Math.min(255, Math.round(val * tint[1]));
      out[o + 2] = Math.min(255, Math.round(val * tint[2]));
    }
  }
  return out;
}

/** Deterministic closed unit box mesh in fauna frame (`+x` fwd, `+z` up). */
function makeUnitBoxNode(name: string): FaunaImportNodeInput {
  const positions = new Float32Array([
    // +Z top
    -0.5, -0.25, 0.5, 0.5, -0.25, 0.5, 0.5, 0.25, 0.5, -0.5, 0.25, 0.5,
    // -Z bottom
    -0.5, -0.25, 0, -0.5, 0.25, 0, 0.5, 0.25, 0, 0.5, -0.25, 0,
    // +X front
    0.5, -0.25, 0, 0.5, 0.25, 0, 0.5, 0.25, 0.5, 0.5, -0.25, 0.5,
    // -X back
    -0.5, -0.25, 0, -0.5, -0.25, 0.5, -0.5, 0.25, 0.5, -0.5, 0.25, 0,
    // +Y right
    -0.5, 0.25, 0, -0.5, 0.25, 0.5, 0.5, 0.25, 0.5, 0.5, 0.25, 0,
    // -Y left
    -0.5, -0.25, 0, 0.5, -0.25, 0, 0.5, -0.25, 0.5, -0.5, -0.25, 0.5,
  ]);
  const uvs = new Float32Array(24 * 2);
  for (let i = 0; i < 6; i++) {
    const o = i * 8;
    uvs.set([0, 0, 1, 0, 1, 1, 0, 1], o);
  }
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15, 16, 17, 18, 16,
    18, 19, 20, 21, 22, 20, 22, 23,
  ]);
  return { name, positions, uvs, indices };
}

function readGlbJson(bytes: Uint8Array): Record<string, unknown> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(dv.getUint32(0, true)).toBe(0x46546c67);
  const jsonLen = dv.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as Record<
    string,
    unknown
  >;
}

describe('fauna-skins offline colour-free BC5 packer (#5648)', () => {
  it('exports valid archetype specs and RDO presets', () => {
    expect(FAUNA_SKIN_BC5_SIZE).toBe(512);
    expect(FAUNA_SKIN_FALLBACK_SIZE).toBe(256);
    expect(FAUNA_SEAM_RATIO_MAX).toBe(1.35);
    expect(FAUNA_TILT_MAX).toBe(0.04);
    expect(FAUNA_NORMAL_RDO.flatEps).toBeGreaterThan(0);
    expect(FAUNA_MR_RDO.flatEps).toBeGreaterThan(0);
    expect(FAUNA_EXACT_RDO.flatEps).toBe(0);
    expect(FAUNA_SKIN_GLOBAL_SUFFIX).toContain('zero painted colours');
    for (const plan of FAUNA_BODY_PLANS) {
      const spec: FaunaSkinSpec = FAUNA_SKIN_SPECS[plan];
      const rp: FaunaRoughnessProfile = spec.roughnessProfile;
      expect(spec.id).toBe(`fauna/${plan}`);
      expect(spec.promptLead.length).toBeGreaterThan(40);
      expect(rp.minRoughness).toBeLessThan(rp.maxRoughness);
    }
  });

  it('packs deterministic BC5 KTX2 + RGB8 PNG skins within strict byte budgets', () => {
    const plate = makeSeamlessPlate(512, 8);
    const opts: PackFaunaSkinOptions = { repairSeam: false };
    const a: PackedFaunaSkin = packFaunaSkinPlanes('glider', plate, 512, opts);
    const b: PackedFaunaSkin = packFaunaSkinPlanes('glider', plate, 512, opts);
    expect(Buffer.compare(a.normalKtx2, b.normalKtx2)).toBe(0);
    expect(Buffer.compare(a.mrKtx2, b.mrKtx2)).toBe(0);
    expect(Buffer.compare(a.normalPng, b.normalPng)).toBe(0);
    expect(Buffer.compare(a.mrPng, b.mrPng)).toBe(0);

    expect(a.normalKtx2.byteLength).toBeLessThanOrEqual(FAUNA_SKIN_NORMAL_MAX_BYTES);
    expect(a.mrKtx2.byteLength).toBeLessThanOrEqual(FAUNA_SKIN_MR_MAX_BYTES);
    expect(a.seamless.passed).toBe(true);
    expect(Math.abs(a.meanNx)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(a.meanNy)).toBeLessThanOrEqual(0.03);

    // KTX2 header checks: VK_FORMAT_BC5_UNORM_BLOCK=141, 512x512, 10 mips, ZLIB=3
    const dv = new DataView(a.normalKtx2.buffer, a.normalKtx2.byteOffset, a.normalKtx2.byteLength);
    expect(dv.getUint32(12, true)).toBe(141);
    expect(dv.getUint32(20, true)).toBe(512);
    expect(dv.getUint32(24, true)).toBe(512);
    expect(dv.getUint32(40, true)).toBe(10);
    expect(dv.getUint32(44, true)).toBe(3);

    // PNG signature check
    expect(Array.from(a.normalPng.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(Array.from(a.mrPng.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it('rejects discontinuous edge seams unless repairSeam is enabled', () => {
    const size = 256;
    const broken = new Uint8Array(size * size * 3);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        // Sharp step right across the toroidal wrap boundary (x=0 vs x=size-1).
        const v = Math.round(((x / size) * 0.8 + 0.1) * 255);
        const o = (y * size + x) * 3;
        broken[o] = v;
        broken[o + 1] = v;
        broken[o + 2] = v;
      }
    }
    expect(() => packFaunaSkinPlanes('shoaler', broken, size, { repairSeam: false })).toThrow(
      /failed seamlessness gate/,
    );
    const repaired = packFaunaSkinPlanes('shoaler', broken, size, { repairSeam: true });
    expect(repaired.repaired).toBe(true);
    expect(repaired.seamless.passed).toBe(true);
    expect(repaired.seamless.seamRatioH).toBeLessThanOrEqual(FAUNA_SEAM_RATIO_MAX);
  });

  it('builds a full 5-archetype Meshopt GLB + skin pack with Rule 5 provenance', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'arcward-fauna-pack-'));
    tempDirs.push(outDir);
    const plate = makeSeamlessPlate(256, 5);
    const srcHash = sha256(plate);
    const platesByPlan = {} as Record<
      FaunaBodyPlan,
      { readonly rgb24: Uint8Array; readonly size: number; readonly sourceSha256: string }
    >;
    const meshesByPlan = {} as Record<FaunaBodyPlan, readonly FaunaImportNodeInput[]>;
    for (const plan of FAUNA_BODY_PLANS) {
      platesByPlan[plan] = { rgb24: plate, size: 256, sourceSha256: srcHash };
      meshesByPlan[plan] = [makeUnitBoxNode(plan)];
    }

    const packOpts: BuildMeshoptFaunaPackOptions = { outDir, platesByPlan, meshesByPlan };
    const res: BuildMeshoptFaunaPackResult = buildMeshoptFaunaPack(packOpts);
    expect(res.entries).toHaveLength(5);
    expect(res.totalBytes).toBeLessThanOrEqual(FAUNA_PACK_MAX_BYTES);
    expect(res.maxPositionErrorM).toBeLessThanOrEqual(1e-5);
    expect(existsSync(res.manifestPath)).toBe(true);
    expect(existsSync(join(outDir, 'README.md'))).toBe(true);

    for (const entry of res.entries) {
      const glbBytes = new Uint8Array(readFileSync(join(outDir, entry.file)));
      const gltf = readGlbJson(glbBytes);
      expect(gltf.extensionsRequired).toContain(EXT_MESHOPT_COMPRESSION);
      for (const k of ['materials', 'textures', 'images', 'samplers']) {
        expect(gltf[k]).toBeUndefined();
      }
      expect(existsSync(join(outDir, entry.plan, 'SOURCE.md'))).toBe(true);
      expect(existsSync(join(outDir, entry.plan, 'prompt.json'))).toBe(true);
      expect(entry.skin).toBeDefined();
      const sk = entry.skin;
      if (!sk) throw new Error(`missing skin on ${entry.id}`);
      expect(sha256(new Uint8Array(readFileSync(join(outDir, sk.normalBc.file))))).toBe(
        sk.normalBc.sha256,
      );
      expect(sha256(new Uint8Array(readFileSync(join(outDir, sk.mrBc.file))))).toBe(sk.mrBc.sha256);
    }
  });

  it('validates the committed assets/models/fauna/ pack budgets, digests, and provenance', async () => {
    const faunaDir = join(REPO_ROOT, 'assets', 'models', 'fauna');
    const manifestPath = join(faunaDir, 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      version: number;
      models: FaunaModelManifestEntryWithSkin[];
    };
    expect(manifest.models).toHaveLength(5);

    let totalBytes = 0;
    const seenPlans = new Set<string>();
    const verifyAll = (): number => {
      let bytesSum = 0;
      for (const entry of manifest.models) {
        seenPlans.add(entry.plan);
        const glbPath = join(faunaDir, entry.file);
        expect(existsSync(glbPath)).toBe(true);
        const glbBytes = new Uint8Array(readFileSync(glbPath));
        expect(glbBytes.byteLength).toBe(entry.bytes);
        expect(entry.file.endsWith(`.${sha256(glbBytes).slice(0, 8)}.glb`)).toBe(true);
        const gltf = readGlbJson(glbBytes);
        expect(gltf.extensionsRequired).toContain(EXT_MESHOPT_COMPRESSION);
        for (const forbidden of ['materials', 'textures', 'images', 'samplers']) {
          expect(gltf[forbidden]).toBeUndefined();
        }
        expect(entry.lods).toHaveLength(3);
        bytesSum += glbBytes.byteLength;

        expect(entry.skin).toBeDefined();
        const sk: FaunaSkinManifestRef | undefined = entry.skin;
        if (!sk) throw new Error(`missing skin on ${entry.id}`);
        expect(sk.normalBc.bytes).toBeLessThanOrEqual(FAUNA_SKIN_NORMAL_MAX_BYTES);
        expect(sk.mrBc.bytes).toBeLessThanOrEqual(FAUNA_SKIN_MR_MAX_BYTES);
        const skinRefs: readonly FaunaSkinFileRef[] = [
          sk.normalBc,
          sk.mrBc,
          sk.normalFallback,
          sk.mrFallback,
        ];
        for (const ref of skinRefs) {
          const bytes = new Uint8Array(readFileSync(join(faunaDir, ref.file)));
          expect(bytes.byteLength).toBe(ref.bytes);
          expect(sha256(bytes)).toBe(ref.sha256);
          bytesSum += bytes.byteLength;
        }

        const sourceMd = readFileSync(join(faunaDir, entry.plan, 'SOURCE.md'), 'utf8');
        const promptJson = readFileSync(join(faunaDir, entry.plan, 'prompt.json'), 'utf8');
        expect(sourceMd).toContain('Licence: CC0-1.0');
        expect(promptJson).toContain('"generatorModel": "nano-banana-3"');
        // Strict hygiene: zero absolute filesystem paths in committed provenance.
        expect(`${sourceMd}\n${promptJson}`).not.toMatch(/file:\/\/|\/home\/|\/var\/|\/tmp\//i);
      }
      totalBytes = bytesSum;
      return bytesSum;
    };
    const m = await measureBudget(verifyAll, { rounds: 2, warmups: 1 });
    // Budget: 8 ms per model load (Rule 9: assert at 10x ceiling via perfkit).
    console.info(
      `[fauna-skins.test] verified 5 committed archetypes (${(totalBytes / 1024).toFixed(1)} KB) in ${m.ms.toFixed(2)} ms (${m.normalisedMs.toFixed(2)} ms norm)`,
    );
    expect(m.normalisedMs).toBeLessThan(80 * 5);
    expect(totalBytes).toBeLessThanOrEqual(FAUNA_PACK_MAX_BYTES);
    expect(seenPlans).toEqual(new Set(FAUNA_BODY_PLANS));
  });
});
