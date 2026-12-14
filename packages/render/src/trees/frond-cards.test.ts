import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FROND_CARD_COUNT, FROND_CARD_IDS, FROND_CARD_INDEX } from './canopy-archetypes.ts';
import {
  createFrondCardBindGroupLayout,
  createFrondCardLibrary,
  createTreeMeshBindGroupLayout,
  FROND_ASSETS_BASE_PATH,
  FROND_CARD_LOD0_WGSL,
  parseFrondManifest,
  resolveSafeFrondCardUrl,
} from './frond-cards.ts';
import { TREE_MESH_SHADER_F16_WGSL, TREE_MESH_SHADER_WGSL } from './pass.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const COMMITTED_FRONDS_DIR = resolve(HERE, '../../../../assets/flora/fronds');

interface MockGpuRecorder {
  readonly device: GPUDevice;
  readonly textureCreations: GPUTextureDescriptor[];
  readonly textureWrites: number;
  readonly bufferWrites: number;
  readonly destroyedCount: number;
  readonly bglLayouts: GPUBindGroupLayoutDescriptor[];
}

function createMockGpuDevice(supportsBc: boolean): MockGpuRecorder {
  const textureCreations: GPUTextureDescriptor[] = [];
  const bglLayouts: GPUBindGroupLayoutDescriptor[] = [];
  let textureWrites = 0;
  let bufferWrites = 0;
  let destroyedCount = 0;

  const device = {
    features: new Set<string>(supportsBc ? ['texture-compression-bc'] : []),
    createTexture(desc: GPUTextureDescriptor) {
      textureCreations.push(desc);
      return {
        createView: () => ({ label: `${desc.label ?? 'tex'}-view` }),
        destroy: () => {
          destroyedCount++;
        },
      };
    },
    createSampler: (desc: GPUSamplerDescriptor) => ({ label: desc.label }),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      label: desc.label,
      destroy: () => {
        destroyedCount++;
      },
    }),
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      bglLayouts.push(desc);
      return { label: desc.label };
    },
    queue: {
      writeTexture() {
        textureWrites++;
      },
      writeBuffer() {
        bufferWrites++;
      },
    },
  } as unknown as GPUDevice;

  return {
    device,
    textureCreations,
    get textureWrites() {
      return textureWrites;
    },
    get bufferWrites() {
      return bufferWrites;
    },
    get destroyedCount() {
      return destroyedCount;
    },
    bglLayouts,
  };
}

describe('FrondCardLibrary colour-free 4-layer GPU loader & LOD0 WGSL (#5677)', () => {
  it('validates safe manifest-relative URLs and blocks traversal, schemes, queries, and non-textures', () => {
    expect(
      resolveSafeFrondCardUrl(
        FROND_ASSETS_BASE_PATH,
        'crimson-dome-frond/crimson-dome-frond.normal.ktx2',
      ),
    ).toBe('/assets/flora/fronds/crimson-dome-frond/crimson-dome-frond.normal.ktx2');

    const bad = [
      '../secrets.ktx2',
      'crimson-dome-frond/../../etc/passwd.png',
      'https://evil.example/a.ktx2',
      'javascript:alert(1).png',
      'data:image/png;base64,AAA.png',
      'crimson-dome-frond/a.ktx2?token=1',
      'crimson-dome-frond/a.ktx2#frag',
      'crimson-dome-frond\\a.ktx2',
      'crimson-dome-frond/a.svg',
      '',
    ];
    for (const rel of bad) {
      expect(resolveSafeFrondCardUrl(FROND_ASSETS_BASE_PATH, rel)).toBeNull();
    }
  });

  it('parses committed assets/flora/fronds/manifest.json and rejects malformed or prototype-polluted payloads', () => {
    const raw = JSON.parse(readFileSync(resolve(COMMITTED_FRONDS_DIR, 'manifest.json'), 'utf8'));
    const parsed = parseFrondManifest(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe(1);
    expect(parsed?.cards).toHaveLength(FROND_CARD_COUNT);

    expect(parseFrondManifest(null)).toBeNull();
    expect(parseFrondManifest({ version: 2, totalBytes: 0, cards: [] })).toBeNull();
    expect(
      parseFrondManifest({
        version: 1,
        totalBytes: 100,
        cards: [{ id: '__proto__', bc: {}, fallback: {} }],
      }),
    ).toBeNull();
  });

  it('initializes frame-0 neutral placeholders immediately and uploads real committed BC5 KTX2 frond cards', async () => {
    const rec = createMockGpuDevice(true);
    const lib = createFrondCardLibrary(rec.device);
    expect(lib.format).toBe('bc');
    expect(lib.state()).toEqual({
      format: 'bc',
      loadedLayers: 0,
      residencyMask: [0, 0, 0, 0],
    });
    expect(rec.textureCreations).toHaveLength(2);
    expect(rec.bufferWrites).toBe(1);

    // Corrupt KTX2 fails silently without crashing or changing residency.
    const badOk = await lib.uploadBc5Card(
      'crimson-dome-frond',
      new Uint8Array([1, 2, 3]),
      new Uint8Array([1, 2, 3]),
    );
    expect(badOk).toBe(false);
    expect(lib.state().loadedLayers).toBe(0);

    // Upload real packed BC5 KTX2 files from assets/flora/fronds/!
    for (const id of FROND_CARD_IDS) {
      const normalBytes = new Uint8Array(
        readFileSync(resolve(COMMITTED_FRONDS_DIR, id, `${id}.normal.ktx2`)),
      );
      const atBytes = new Uint8Array(
        readFileSync(resolve(COMMITTED_FRONDS_DIR, id, `${id}.at.ktx2`)),
      );
      const ok = await lib.uploadBc5Card(id, normalBytes, atBytes);
      expect(ok).toBe(true);
      expect(lib.state().residencyMask[FROND_CARD_INDEX[id]]).toBe(1);
    }
    expect(lib.state()).toEqual({
      format: 'bc',
      loadedLayers: 4,
      residencyMask: [1, 1, 1, 1],
    });
    // 4 cards * 10 mips * 2 textures = 80 writeTexture calls.
    expect(rec.textureWrites).toBe(80);

    const bgl = createFrondCardBindGroupLayout(rec.device);
    expect(bgl).toBeDefined();
    expect(rec.bglLayouts[0]?.entries).toHaveLength(4);

    lib.destroy();
    // Initial 4x4 pair destroyed on resize (+2), final 512x512 pair + uniform buffer destroyed (+3).
    expect(rec.destroyedCount).toBe(5);
  });

  it('initializes RGBA8 fallback library on non-BC GPUs and uploads uncompressed cards cleanly', () => {
    const rec = createMockGpuDevice(false);
    const lib = createFrondCardLibrary(rec.device);
    expect(lib.format).toBe('fallback');
    // 4 layers * 2 textures = 8 frame-0 placeholder writes.
    expect(rec.textureWrites).toBe(8);

    const pixels = new Uint8Array(4 * 4 * 4).fill(180);
    const ok = lib.uploadFallbackRgbaCard('turquoise-frond-fan', 4, 4, pixels, pixels);
    expect(ok).toBe(true);
    expect(lib.state().loadedLayers).toBe(1);
    expect(lib.state().residencyMask[FROND_CARD_INDEX['turquoise-frond-fan']]).toBe(1);

    // Mismatched buffer size rejected cleanly.
    expect(
      lib.uploadFallbackRgbaCard('mirror-willow-ribbon', 4, 4, new Uint8Array(12), pixels),
    ).toBe(false);
    lib.destroy();
  });

  it('keeps FROND_CARD_LOD0_WGSL free of discard, unsafe pow(), and zenith tangent-flip seams', () => {
    expect(FROND_CARD_LOD0_WGSL).toContain('fn sampleFrondCardLod0');
    expect(FROND_CARD_LOD0_WGSL).toContain('textureSample(frondNormalTex');
    expect(FROND_CARD_LOD0_WGSL).toContain('textureSample(frondAtTex');
    expect(FROND_CARD_LOD0_WGSL).toContain('nBase.z >= -0.92');
    expect(FROND_CARD_LOD0_WGSL).not.toContain('abs(baseNormal.z) > 0.92');
    expect(FROND_CARD_LOD0_WGSL).not.toMatch(/\bdiscard\b/);
    expect(FROND_CARD_LOD0_WGSL).not.toMatch(/\bpow\s*\(/);

    const rec = createMockGpuDevice(true);
    const meshBgl = createTreeMeshBindGroupLayout(rec.device);
    expect(meshBgl).toBeDefined();
    expect(rec.bglLayouts[0]?.entries).toHaveLength(11);

    // Composed mesh shaders guard Band 0 frond taps uniformly before any discard and keep fsOpaque discard-free.
    for (const wgsl of [TREE_MESH_SHADER_WGSL, TREE_MESH_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn sampleFrondCardLod0');
      const fsOpaqueBody = wgsl.slice(wgsl.indexOf('fn fsOpaque('), wgsl.indexOf('fn fs('));
      expect(fsOpaqueBody).toContain('(bucket.ids.x & 64u) == 0u');
      expect(fsOpaqueBody).not.toMatch(/\bdiscard\b/);
      const fsBody = wgsl.slice(wgsl.indexOf('fn fs('), wgsl.indexOf('struct TreeMeshPrepassVOut'));
      expect(fsBody.indexOf('sampleFrondCardLod0')).toBeGreaterThan(-1);
      expect(fsBody.indexOf('sampleFrondCardLod0')).toBeLessThan(fsBody.indexOf('discard;'));
      const preFadeBody = wgsl.slice(wgsl.indexOf('fn fsPrepassFade('));
      expect(preFadeBody.indexOf('sampleFrondCardLod0')).toBeGreaterThan(-1);
      expect(preFadeBody.indexOf('sampleFrondCardLod0')).toBeLessThan(
        preFadeBody.indexOf('discard;'),
      );
    }
  });
});
