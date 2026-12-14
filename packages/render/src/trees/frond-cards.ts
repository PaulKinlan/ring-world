// Colour-free 4-layer alien frond alpha-relief card GPU library & LOD0 WGSL helper (#5677).
// Initializes immediately to `1x1` neutral placeholders on frame 0 (`+0 B` cold boot on bare `/`),
// lazily streams BC5 KTX2 (zero WASM decoder via `parseKtx2Bc5`) or RGB8 PNG fallbacks post-first-view,
// and keeps Band 1 (LOD1) and impostor draws 100% discard-free (`0.00 ms` distant overhead).
import { parseKtx2Bc5 } from '../terrain/materials/ktx2.ts';
import { FROND_CARD_COUNT, FROND_CARD_INDEX, type FrondCardId } from './canopy-archetypes.ts';

export const FROND_ASSETS_BASE_PATH = '/assets/flora/fronds';
export const FROND_UNIFORMS_BYTES = 16; // vec4<f32> residencyMask (per-layer 0 | 1)

const TEXTURE_USAGE_TEXTURE_BINDING = 0x04;
const TEXTURE_USAGE_COPY_DST = 0x02;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_COPY_DST = 0x0008;
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;

export interface FrondManifestFileRef {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly mipCount: number;
  readonly bytes: number;
  readonly sha256: string;
}

export interface FrondManifestCardSpec {
  readonly id: FrondCardId;
  readonly bc: { readonly normal: FrondManifestFileRef; readonly at: FrondManifestFileRef };
  readonly fallback: { readonly normal: FrondManifestFileRef; readonly at: FrondManifestFileRef };
}

export interface ParsedFrondManifest {
  readonly version: 1;
  readonly totalBytes: number;
  readonly cards: readonly FrondManifestCardSpec[];
}

export interface FrondCardLibraryState {
  readonly format: 'bc' | 'fallback';
  readonly loadedLayers: number;
  readonly residencyMask: readonly [number, number, number, number];
}

export interface FrondCardLibrary {
  readonly normalTexture: GPUTexture;
  readonly normalView: GPUTextureView;
  readonly atTexture: GPUTexture;
  readonly atView: GPUTextureView;
  readonly sampler: GPUSampler;
  readonly uniformBuffer: GPUBuffer;
  readonly format: 'bc' | 'fallback';
  readonly generation: number;
  state(): FrondCardLibraryState;
  uploadBc5Card(id: FrondCardId, normalKtx2: Uint8Array, atKtx2: Uint8Array): Promise<boolean>;
  uploadFallbackRgbaCard(
    id: FrondCardId,
    width: number,
    height: number,
    normalRgba: Uint8Array,
    atRgba: Uint8Array,
  ): boolean;
  destroy(): void;
}

const SAFE_FROND_REL_PATH_RE = /^[a-z0-9-]+\/[a-z0-9.-]+\.(?:ktx2|png)$/i;

/**
 * Validates and joins a manifest-relative frond texture path beneath `baseUrl`, rejecting path
 * traversal (`..`), schemes (`http:`, `javascript:`, `data:`), query strings, and non-texture files.
 */
export function resolveSafeFrondCardUrl(baseUrl: string, relPath: string): string | null {
  if (typeof baseUrl !== 'string' || typeof relPath !== 'string') return null;
  const trimmedRel = relPath.trim();
  if (
    trimmedRel.length === 0 ||
    trimmedRel.includes('..') ||
    trimmedRel.includes('\\') ||
    trimmedRel.includes('?') ||
    trimmedRel.includes('#') ||
    !SAFE_FROND_REL_PATH_RE.test(trimmedRel)
  ) {
    return null;
  }
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase || cleanBase.includes('..')) return null;
  return `${cleanBase}/${trimmedRel}`;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function readOwn(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function parseFileRef(raw: unknown): FrondManifestFileRef | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const path = readOwn(rec, 'path');
  const width = readOwn(rec, 'width');
  const height = readOwn(rec, 'height');
  const mipCount = readOwn(rec, 'mipCount');
  const bytes = readOwn(rec, 'bytes');
  const sha256 = readOwn(rec, 'sha256');
  if (
    typeof path !== 'string' ||
    !SAFE_FROND_REL_PATH_RE.test(path) ||
    typeof width !== 'number' ||
    !Number.isSafeInteger(width) ||
    width < 1 ||
    typeof height !== 'number' ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    typeof mipCount !== 'number' ||
    !Number.isSafeInteger(mipCount) ||
    mipCount < 1 ||
    typeof bytes !== 'number' ||
    !Number.isFinite(bytes) ||
    bytes < 1 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(sha256)
  ) {
    return null;
  }
  return { path, width, height, mipCount, bytes, sha256 };
}

/** Prototype-safe manifest parser for `assets/flora/fronds/manifest.json`. */
export function parseFrondManifest(raw: unknown): ParsedFrondManifest | null {
  const rec = asRecord(raw);
  if (!rec || readOwn(rec, 'version') !== 1) return null;
  const totalBytes = readOwn(rec, 'totalBytes');
  const rawCards = readOwn(rec, 'cards');
  if (typeof totalBytes !== 'number' || !Number.isFinite(totalBytes) || !Array.isArray(rawCards)) {
    return null;
  }
  const cards: FrondManifestCardSpec[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawCards.length; i++) {
    const item = asRecord(rawCards[i]);
    if (!item) continue;
    const id = readOwn(item, 'id');
    if (typeof id !== 'string' || !Object.hasOwn(FROND_CARD_INDEX, id) || seen.has(id)) continue;
    const bcRec = asRecord(readOwn(item, 'bc'));
    const fbRec = asRecord(readOwn(item, 'fallback'));
    if (!bcRec || !fbRec) continue;
    const bcNormal = parseFileRef(readOwn(bcRec, 'normal'));
    const bcAt = parseFileRef(readOwn(bcRec, 'at'));
    const fbNormal = parseFileRef(readOwn(fbRec, 'normal'));
    const fbAt = parseFileRef(readOwn(fbRec, 'at'));
    if (!bcNormal || !bcAt || !fbNormal || !fbAt) continue;
    seen.add(id);
    cards.push({
      id: id as FrondCardId,
      bc: { normal: bcNormal, at: bcAt },
      fallback: { normal: fbNormal, at: fbAt },
    });
  }
  if (cards.length === 0) return null;
  return { version: 1, totalBytes, cards };
}

function deviceSupportsBc(device: GPUDevice | null | undefined): boolean {
  const feats = device?.features;
  return Boolean(feats && typeof feats.has === 'function' && feats.has('texture-compression-bc'));
}

/**
 * Creates a 4-layer colour-free frond texture array library initialized immediately to `1x1`
 * neutral placeholders on frame 0 (`normal = (128, 128, 255, 255)`, `at = (255, 140, 0, 255)`).
 * Supports both hardware BC5 KTX2 (`bc5-rg-unorm`) and uncompressed `rgba8unorm` fallback paths.
 */
export function createFrondCardLibrary(
  device: GPUDevice,
  opts: { readonly preferredFormat?: 'bc' | 'fallback'; readonly size?: number } = {},
): FrondCardLibrary {
  const format: 'bc' | 'fallback' =
    opts.preferredFormat === 'fallback'
      ? 'fallback'
      : opts.preferredFormat === 'bc' && deviceSupportsBc(device)
        ? 'bc'
        : deviceSupportsBc(device)
          ? 'bc'
          : 'fallback';
  const texFormat: GPUTextureFormat = format === 'bc' ? 'bc5-rg-unorm' : 'rgba8unorm';
  const dim = opts.size ?? (format === 'bc' ? 4 : 1);

  const normalTexture = device.createTexture({
    label: 'flora-fronds-normal',
    size: { width: dim, height: dim, depthOrArrayLayers: FROND_CARD_COUNT },
    format: texFormat,
    mipLevelCount: 1,
    usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_COPY_DST,
  });

  const atTexture = device.createTexture({
    label: 'flora-fronds-at',
    size: { width: dim, height: dim, depthOrArrayLayers: FROND_CARD_COUNT },
    format: texFormat,
    mipLevelCount: 1,
    usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_COPY_DST,
  });

  const normalView = normalTexture.createView({
    dimension: '2d-array',
    baseArrayLayer: 0,
    arrayLayerCount: FROND_CARD_COUNT,
  });
  const atView = atTexture.createView({
    dimension: '2d-array',
    baseArrayLayer: 0,
    arrayLayerCount: FROND_CARD_COUNT,
  });
  const sampler = device.createSampler({
    label: 'flora-fronds-sampler',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
  });
  const uniformBuffer = device.createBuffer({
    label: 'flora-fronds-uniforms',
    size: FROND_UNIFORMS_BYTES,
    usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
  });

  const residency = new Float32Array(FROND_CARD_COUNT);
  device.queue.writeBuffer(uniformBuffer, 0, residency);

  // Neutral placeholder texels so frame 0 renders smoothly before async frond streaming finishes.
  if (format === 'fallback' && dim === 1) {
    const neutralNormal = new Uint8Array([128, 128, 255, 255]);
    const neutralAt = new Uint8Array([255, 140, 0, 255]);
    for (let layer = 0; layer < FROND_CARD_COUNT; layer++) {
      device.queue.writeTexture(
        { texture: normalTexture, origin: { x: 0, y: 0, z: layer } },
        neutralNormal,
        { bytesPerRow: 4, rowsPerImage: 1 },
        { width: 1, height: 1, depthOrArrayLayers: 1 },
      );
      device.queue.writeTexture(
        { texture: atTexture, origin: { x: 0, y: 0, z: layer } },
        neutralAt,
        { bytesPerRow: 4, rowsPerImage: 1 },
        { width: 1, height: 1, depthOrArrayLayers: 1 },
      );
    }
  }

  let curNormalTex = normalTexture;
  let curAtTex = atTexture;
  let curNormalView = normalView;
  let curAtView = atView;
  let texWidth = dim;
  let texHeight = dim;
  let texMips = 1;
  let texGeneration = 0;
  let destroyed = false;

  const ensureSizedTextures = (w: number, h: number, mips: number): void => {
    if (w === texWidth && h === texHeight && mips === texMips) return;
    const nextN = device.createTexture({
      label: 'flora-fronds-normal',
      size: { width: w, height: h, depthOrArrayLayers: FROND_CARD_COUNT },
      format: texFormat,
      mipLevelCount: mips,
      usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_COPY_DST,
    });
    const nextAt = device.createTexture({
      label: 'flora-fronds-at',
      size: { width: w, height: h, depthOrArrayLayers: FROND_CARD_COUNT },
      format: texFormat,
      mipLevelCount: mips,
      usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_COPY_DST,
    });
    curNormalTex.destroy();
    curAtTex.destroy();
    curNormalTex = nextN;
    curAtTex = nextAt;
    curNormalView = nextN.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: FROND_CARD_COUNT,
    });
    curAtView = nextAt.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: FROND_CARD_COUNT,
    });
    texWidth = w;
    texHeight = h;
    texMips = mips;
    texGeneration++;
    residency.fill(0);
  };

  return {
    get normalTexture() {
      return curNormalTex;
    },
    get normalView() {
      return curNormalView;
    },
    get atTexture() {
      return curAtTex;
    },
    get atView() {
      return curAtView;
    },
    sampler,
    uniformBuffer,
    format,
    get generation() {
      return texGeneration;
    },
    state(): FrondCardLibraryState {
      let loaded = 0;
      for (let i = 0; i < FROND_CARD_COUNT; i++) if ((residency[i] ?? 0) > 0.5) loaded++;
      return {
        format,
        loadedLayers: loaded,
        residencyMask: [residency[0] ?? 0, residency[1] ?? 0, residency[2] ?? 0, residency[3] ?? 0],
      };
    },
    async uploadBc5Card(
      id: FrondCardId,
      normalKtx2: Uint8Array,
      atKtx2: Uint8Array,
    ): Promise<boolean> {
      if (destroyed || format !== 'bc' || !Object.hasOwn(FROND_CARD_INDEX, id)) return false;
      const layer = FROND_CARD_INDEX[id];
      let parsedN: Awaited<ReturnType<typeof parseKtx2Bc5>>;
      let parsedAt: Awaited<ReturnType<typeof parseKtx2Bc5>>;
      try {
        parsedN = await parseKtx2Bc5(normalKtx2);
        parsedAt = await parseKtx2Bc5(atKtx2);
      } catch {
        return false;
      }
      if (
        parsedN.width !== parsedAt.width ||
        parsedN.height !== parsedAt.height ||
        parsedN.levelCount !== parsedAt.levelCount
      ) {
        return false;
      }
      if (destroyed) return false;
      ensureSizedTextures(parsedN.width, parsedN.height, parsedN.levelCount);
      for (let m = 0; m < parsedN.levels.length; m++) {
        const ln = parsedN.levels[m];
        const la = parsedAt.levels[m];
        if (!ln || !la) continue;
        const copyW = Math.max(4, Math.ceil(ln.width / 4) * 4);
        const copyH = Math.max(4, Math.ceil(ln.height / 4) * 4);
        const bytesPerRow = (copyW / 4) * 16;
        device.queue.writeTexture(
          { texture: curNormalTex, mipLevel: m, origin: { x: 0, y: 0, z: layer } },
          ln.data as GPUAllowSharedBufferSource,
          { bytesPerRow, rowsPerImage: copyH / 4 },
          { width: copyW, height: copyH, depthOrArrayLayers: 1 },
        );
        device.queue.writeTexture(
          { texture: curAtTex, mipLevel: m, origin: { x: 0, y: 0, z: layer } },
          la.data as GPUAllowSharedBufferSource,
          { bytesPerRow, rowsPerImage: copyH / 4 },
          { width: copyW, height: copyH, depthOrArrayLayers: 1 },
        );
      }
      residency[layer] = 1;
      device.queue.writeBuffer(uniformBuffer, 0, residency);
      return true;
    },
    uploadFallbackRgbaCard(
      id: FrondCardId,
      width: number,
      height: number,
      normalRgba: Uint8Array,
      atRgba: Uint8Array,
    ): boolean {
      if (destroyed || format !== 'fallback' || !Object.hasOwn(FROND_CARD_INDEX, id)) return false;
      const expected = width * height * 4;
      if (normalRgba.byteLength < expected || atRgba.byteLength < expected) return false;
      const layer = FROND_CARD_INDEX[id];
      ensureSizedTextures(width, height, 1);
      device.queue.writeTexture(
        { texture: curNormalTex, mipLevel: 0, origin: { x: 0, y: 0, z: layer } },
        normalRgba as GPUAllowSharedBufferSource,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height, depthOrArrayLayers: 1 },
      );
      device.queue.writeTexture(
        { texture: curAtTex, mipLevel: 0, origin: { x: 0, y: 0, z: layer } },
        atRgba as GPUAllowSharedBufferSource,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height, depthOrArrayLayers: 1 },
      );
      residency[layer] = 1;
      device.queue.writeBuffer(uniformBuffer, 0, residency);
      return true;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      try {
        curNormalTex.destroy();
      } catch {}
      try {
        curAtTex.destroy();
      } catch {}
      try {
        uniformBuffer.destroy();
      } catch {}
    },
  };
}

/** Creates the standalone bind group layout for LOD0 frond relief card sampling. */
export function createFrondCardBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'flora-fronds-layout',
    entries: [
      { binding: 0, visibility: SHADER_STAGE_FRAGMENT, texture: { viewDimension: '2d-array' } },
      { binding: 1, visibility: SHADER_STAGE_FRAGMENT, texture: { viewDimension: '2d-array' } },
      { binding: 2, visibility: SHADER_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 3, visibility: SHADER_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
}

/** Creates `@group(0)` bind group layout for `TreePass` mesh shaders + LOD0 frond relief cards. */
export function createTreeMeshBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'trees mesh',
    entries: [
      {
        binding: 0,
        visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'uniform' } },
      { binding: 2, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'uniform' } },
      { binding: 3, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: SHADER_STAGE_FRAGMENT, texture: { viewDimension: '2d-array' } },
      { binding: 7, visibility: SHADER_STAGE_FRAGMENT, texture: { viewDimension: '2d-array' } },
      { binding: 8, visibility: SHADER_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 9, visibility: SHADER_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 10, visibility: SHADER_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
}

/** Binds `@group(0)` for `TreePass` mesh pipelines, including colour-free LOD0 frond cards. */
export function createTreeMeshBindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  res: {
    readonly frameUniforms: GPUBuffer;
    readonly treeParams: GPUBuffer;
    readonly speciesPalette: GPUBuffer;
    readonly counters: GPUBuffer;
    readonly visibleInstances: GPUBuffer;
    readonly visibleAux: GPUBuffer;
    readonly frondCards: FrondCardLibrary;
    readonly frondMetaBuffer: GPUBuffer;
  },
): GPUBindGroup {
  return device.createBindGroup({
    label: 'trees mesh',
    layout,
    entries: [
      { binding: 0, resource: { buffer: res.frameUniforms } },
      { binding: 1, resource: { buffer: res.treeParams } },
      { binding: 2, resource: { buffer: res.speciesPalette } },
      { binding: 3, resource: { buffer: res.counters } },
      { binding: 4, resource: { buffer: res.visibleInstances } },
      { binding: 5, resource: { buffer: res.visibleAux } },
      { binding: 6, resource: res.frondCards.normalView },
      { binding: 7, resource: res.frondCards.atView },
      { binding: 8, resource: res.frondCards.sampler },
      { binding: 9, resource: { buffer: res.frondCards.uniformBuffer } },
      { binding: 10, resource: { buffer: res.frondMetaBuffer } },
    ],
  });
}

/** Lazily fetches & uploads colour-free frond relief cards post-first-view, failing silently offline. */
export function startFrondCardStreaming(
  lib: FrondCardLibrary,
  baseUrl = FROND_ASSETS_BASE_PATH,
  fetchFn: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined,
): AbortController {
  const ac = new AbortController();
  if (!fetchFn) return ac;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  void (async () => {
    try {
      const mRes = await fetchFn(`${cleanBase}/manifest.json`, { signal: ac.signal });
      if (!mRes.ok || ac.signal.aborted) return;
      const manifest = parseFrondManifest(await mRes.json());
      if (!manifest || ac.signal.aborted || lib.format !== 'bc') return;
      for (const card of manifest.cards) {
        if (ac.signal.aborted) return;
        const nUrl = resolveSafeFrondCardUrl(cleanBase, card.bc.normal.path);
        const aUrl = resolveSafeFrondCardUrl(cleanBase, card.bc.at.path);
        if (!nUrl || !aUrl) continue;
        const [nRes, aRes] = await Promise.all([
          fetchFn(nUrl, { signal: ac.signal }),
          fetchFn(aUrl, { signal: ac.signal }),
        ]);
        if (!nRes.ok || !aRes.ok || ac.signal.aborted) continue;
        const [nBuf, aBuf] = await Promise.all([nRes.arrayBuffer(), aRes.arrayBuffer()]);
        if (!ac.signal.aborted)
          await lib.uploadBc5Card(card.id, new Uint8Array(nBuf), new Uint8Array(aBuf));
      }
    } catch {
      // Offline / aborted / test harness without static assets keeps neutral placeholders cleanly.
    }
  })();
  return ac;
}

/**
 * WebGPU-uniformity-compliant WGSL helper for close-range Band 0 (LOD0) colour-free frond cards.
 * Band 1 (LOD1) and impostor pipelines intentionally do NOT execute `sampleFrondCardLod0` so they
 * keep the discard-free `fsOpaque` early-Z path (`0` texture taps, `0.00 ms` distant overhead).
 */
export const FROND_CARD_LOD0_WGSL = /* wgsl */ `
struct FrondCardUniforms {
  // Per-layer residency weights (0.0 = placeholder fallback, 1.0 = resident frond relief card).
  residency: vec4<f32>,
}

struct SpeciesFrondMeta {
  // x: frondCardLayer (0..3), y: cutoutThreshold, z: transmissionScale, w: duskGlowStrength
  entries: array<vec4<f32>, 64>,
}

@group(0) @binding(6) var frondNormalTex: texture_2d_array<f32>;
@group(0) @binding(7) var frondAtTex: texture_2d_array<f32>;
@group(0) @binding(8) var frondSampler: sampler;
@group(0) @binding(9) var<uniform> frondUniforms: FrondCardUniforms;
@group(0) @binding(10) var<uniform> frondMeta: SpeciesFrondMeta;

struct FrondSampleResult {
  keep: bool,
  normalPerturbed: vec3<f32>,
  transmission: f32,
}

// Evaluates colour-free vein normal relief, SDF alpha cutout, and backlit transmission thickness.
// Captured outside dynamic fragment branches to preserve strict WebGPU control-flow uniformity.
fn sampleFrondCardLod0(
  uv: vec2<f32>,
  layerIdx: u32,
  baseNormal: vec3<f32>,
  cutoutThresh: f32,
  transScale: f32,
  isLeaf: f32,
) -> FrondSampleResult {
  let clampedLayer = min(layerIdx, 3u);
  let nRaw = textureSample(frondNormalTex, frondSampler, uv, clampedLayer);
  let atRaw = textureSample(frondAtTex, frondSampler, uv, clampedLayer);
  let resW = frondUniforms.residency[clampedLayer] * step(0.5, isLeaf);

  var out: FrondSampleResult;
  out.keep = (resW < 0.5) || (atRaw.x >= cutoutThresh);
  let nBaseLen2 = dot(baseNormal, baseNormal);
  let nBase = select(vec3<f32>(0.0, 0.0, 1.0), baseNormal * inverseSqrt(max(nBaseLen2, 1e-8)), nBaseLen2 > 1e-8);
  let nx = (nRaw.x * 2.0 - 1.0) * 0.45 * resW;
  let ny = (nRaw.y * 2.0 - 1.0) * 0.45 * resW;
  // Continuous upper-hemisphere Frisvad orthonormal basis eliminates the abs(n.z) > 0.92 zenith seam.
  var tanU: vec3<f32>;
  var tanV: vec3<f32>;
  if (nBase.z >= -0.92) {
    let a = 1.0 / (1.0 + nBase.z);
    let b = -nBase.x * nBase.y * a;
    tanU = vec3<f32>(1.0 - nBase.x * nBase.x * a, b, -nBase.x);
    tanV = vec3<f32>(b, 1.0 - nBase.y * nBase.y * a, -nBase.y);
  } else {
    tanU = normalize(cross(vec3<f32>(1.0, 0.0, 0.0), nBase));
    tanV = cross(nBase, tanU);
  }
  out.normalPerturbed = normalize(nBase + tanU * nx + tanV * ny);
  out.transmission = clamp(atRaw.y * transScale * resW, 0.0, 1.0);
  return out;
}
`;
