// Multi-mip reversed-Z conservative min Hi-Z depth pyramid builder (#5376, #5374).
// Uses subgroupMin-style quad shuffle (16x4 workgroup, 0 barriers) on subgroup32 adapters when
// dimensions are multiples of 4, and portable 2x2 / odd-border 3x3 compute downsampling everywhere else.
// Steady-state encode() allocates zero GPU or JS objects.
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { computeHiZMipCount, hizMipExtent } from './cull-math.ts';
import pyramidWgsl from './pyramid.wgsl?raw';

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;

const UNIFORM_SLOT_BYTES = 256;
const MAX_MIP_SLOTS = 16;

const FUSED_HEADER = /* wgsl */ `
struct FusedHiZUniforms {
  srcWidth: u32,
  srcHeight: u32,
  mip0Width: u32,
  mip0Height: u32,
  mip1Width: u32,
  mip1Height: u32,
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> params: FusedHiZUniforms;
@group(0) @binding(1) var depthSrc: texture_depth_2d;
@group(0) @binding(2) var dstMip0: texture_storage_2d<r32float, write>;
@group(0) @binding(3) var dstMip1: texture_storage_2d<r32float, write>;
`;

const FUSED_BODY_SAMPLE = /* wgsl */ `
  let inBounds = gid.x < params.mip0Width && gid.y < params.mip0Height;
  var m0 = 1.0;
  if (inBounds) {
    let base = vec2<i32>(gid.xy * 2u);
    let d00 = textureLoad(depthSrc, base, 0);
    let d10 = textureLoad(depthSrc, base + vec2<i32>(1, 0), 0);
    let d01 = textureLoad(depthSrc, base + vec2<i32>(0, 1), 0);
    let d11 = textureLoad(depthSrc, base + vec2<i32>(1, 1), 0);
    m0 = min(min(d00, d10), min(d01, d11));
    textureStore(dstMip0, vec2<i32>(gid.xy), vec4<f32>(m0, 0.0, 0.0, 1.0));
  }
`;

const FUSED_SUBGROUP_WGSL = /* wgsl */ `enable subgroups;
${FUSED_HEADER}
@compute @workgroup_size(16, 4, 1)
fn csHiZFused(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
${FUSED_BODY_SAMPLE}
  let px = min(m0, subgroupShuffleXor(m0, 1u));
  let m1 = min(px, subgroupShuffleXor(px, 16u));
  if (((lid.x | lid.y) & 1u) == 0u) {
    let out1 = gid.xy >> vec2<u32>(1u);
    if (out1.x < params.mip1Width && out1.y < params.mip1Height) {
      textureStore(dstMip1, vec2<i32>(out1), vec4<f32>(m1, 0.0, 0.0, 1.0));
    }
  }
}
`;

const FUSED_SHARED_WGSL = /* wgsl */ `${FUSED_HEADER}
var<workgroup> quadTile: array<f32, 64>;

@compute @workgroup_size(16, 4, 1)
fn csHiZFused(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
${FUSED_BODY_SAMPLE}
  let idx = lid.y * 16u + lid.x;
  quadTile[idx] = m0;
  workgroupBarrier();
  if (((lid.x | lid.y) & 1u) == 0u) {
    let out1 = gid.xy >> vec2<u32>(1u);
    if (out1.x < params.mip1Width && out1.y < params.mip1Height) {
      let m1 = min(min(quadTile[idx], quadTile[idx + 1u]), min(quadTile[idx + 16u], quadTile[idx + 17u]));
      textureStore(dstMip1, vec2<i32>(out1), vec4<f32>(m1, 0.0, 0.0, 1.0));
    }
  }
}
`;

export const HIZ_PYRAMID_WGSL = pyramidWgsl;

export interface HiZPyramidOptions {
  /** Force disabling subgroup shuffle reduction even when the adapter supports it. */
  readonly forcePortable?: boolean;
  /** Debug label prefix for GPU resources. */
  readonly label?: string;
}

export interface HiZPyramid {
  readonly texture: GPUTexture | null;
  readonly textureView: GPUTextureView | null;
  readonly mipViews: readonly GPUTextureView[];
  readonly mipCount: number;
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly mip0Width: number;
  readonly mip0Height: number;
  readonly usesSubgroups: boolean;
  /** Ensures internal Hi-Z mip storage matches `srcWidth x srcHeight`, returning true on resize. */
  ensureSize(srcWidth: number, srcHeight: number): boolean;
  /** Encodes full conservative-min Hi-Z mip generation from `depthView` into `encoder`. */
  encode(
    encoder: GPUCommandEncoder,
    depthView: GPUTextureView,
    srcWidth: number,
    srcHeight: number,
    timestampWrites?: GPUComputePassTimestampWrites,
  ): void;
  destroy(): void;
}

/**
 * Creates a persistent multi-mip reversed-Z conservative `min` Hi-Z occlusion pyramid.
 * Reuses a single `r32float` mipmapped texture and prebuilt per-mip bind groups.
 */
export function createHiZPyramid(device: GPUDevice, opts: HiZPyramidOptions = {}): HiZPyramid {
  const label = opts.label ?? 'hiz-min';
  const usesSubgroups = !opts.forcePortable && deviceSupportsSubgroup32(device);

  const baseModule = device.createShaderModule({
    label: `${label}:base-wgsl`,
    code: pyramidWgsl,
  });
  const fusedModule = device.createShaderModule({
    label: `${label}:${usesSubgroups ? 'fused-subgroup' : 'fused-shared'}`,
    code: usesSubgroups ? FUSED_SUBGROUP_WGSL : FUSED_SHARED_WGSL,
  });

  const depthLayout = device.createBindGroupLayout({
    label: `${label}:depth-bgl`,
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'depth' } },
      {
        binding: 2,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'r32float' },
      },
    ],
  });

  const fusedLayout = device.createBindGroupLayout({
    label: `${label}:fused-bgl`,
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'depth' } },
      {
        binding: 2,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'r32float' },
      },
      {
        binding: 3,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'r32float' },
      },
    ],
  });

  const mipLayout = device.createBindGroupLayout({
    label: `${label}:mip-bgl`,
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      {
        binding: 1,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'unfilterable-float' },
      },
      {
        binding: 2,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'r32float' },
      },
    ],
  });

  const depthPipeline = device.createComputePipeline({
    label: `${label}:from-depth`,
    layout: device.createPipelineLayout({ bindGroupLayouts: [depthLayout] }),
    compute: { module: baseModule, entryPoint: 'csHiZFromDepth' },
  });

  const fusedPipeline = device.createComputePipeline({
    label: `${label}:fused`,
    layout: device.createPipelineLayout({ bindGroupLayouts: [fusedLayout] }),
    compute: { module: fusedModule, entryPoint: 'csHiZFused' },
  });

  const downsamplePipeline = device.createComputePipeline({
    label: `${label}:downsample`,
    layout: device.createPipelineLayout({ bindGroupLayouts: [mipLayout] }),
    compute: { module: baseModule, entryPoint: 'csHiZDownsample' },
  });

  const uniformBuf = device.createBuffer({
    label: `${label}:uniforms`,
    size: MAX_MIP_SLOTS * UNIFORM_SLOT_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  const uniformStaging = new Uint32Array(MAX_MIP_SLOTS * (UNIFORM_SLOT_BYTES / 4));

  let texture: GPUTexture | null = null;
  let textureView: GPUTextureView | null = null;
  let mipViews: GPUTextureView[] = [];
  let mipBindGroups: GPUBindGroup[] = [];
  let mipWidths: number[] = [];
  let mipHeights: number[] = [];
  let cachedDepthView: GPUTextureView | null = null;
  let cachedDepthBg: GPUBindGroup | null = null;
  let cachedFusedBg: GPUBindGroup | null = null;
  let curSrcW = 0;
  let curSrcH = 0;
  let curMip0W = 0;
  let curMip0H = 0;
  let curMipCount = 0;
  let destroyed = false;

  const ensureSize = (srcWidth: number, srcHeight: number): boolean => {
    if (destroyed) throw new Error('hiz: pyramid already destroyed');
    if (curSrcW === srcWidth && curSrcH === srcHeight && texture !== null) {
      return false;
    }
    texture?.destroy();
    cachedDepthView = null;
    cachedDepthBg = null;
    cachedFusedBg = null;

    curSrcW = srcWidth;
    curSrcH = srcHeight;
    curMipCount = computeHiZMipCount(srcWidth, srcHeight);
    if (curMipCount > MAX_MIP_SLOTS) {
      throw new Error(`hiz: mipCount ${curMipCount} exceeds MAX_MIP_SLOTS ${MAX_MIP_SLOTS}`);
    }
    const [m0W, m0H] = hizMipExtent(srcWidth, srcHeight, 0);
    curMip0W = m0W;
    curMip0H = m0H;

    texture = device.createTexture({
      label: `${label}:tex`,
      size: { width: m0W, height: m0H, depthOrArrayLayers: 1 },
      mipLevelCount: curMipCount,
      format: 'r32float',
      usage: GPU_TEX_BINDING | GPU_TEX_STORAGE | GPU_TEX_COPY_SRC,
    });
    textureView = texture.createView({ label: `${label}:full-view` });

    mipViews = [];
    mipWidths = [];
    mipHeights = [];
    for (let m = 0; m < curMipCount; m++) {
      const [mw, mh] = hizMipExtent(srcWidth, srcHeight, m);
      mipWidths.push(mw);
      mipHeights.push(mh);
      mipViews.push(
        texture.createView({
          label: `${label}:mip${m}`,
          dimension: '2d',
          baseMipLevel: m,
          mipLevelCount: 1,
        }),
      );
    }

    // Slot 0 = depth->mip0 (or fused depth->mip0+mip1); slots 1..mipCount-1 = mip[m-1]->mip[m]
    const fusedEligible = (srcWidth & 3) === 0 && (srcHeight & 3) === 0 && curMipCount >= 2;
    if (fusedEligible) {
      uniformStaging[0] = srcWidth;
      uniformStaging[1] = srcHeight;
      uniformStaging[2] = m0W;
      uniformStaging[3] = m0H;
      uniformStaging[4] = mipWidths[1] ?? 1;
      uniformStaging[5] = mipHeights[1] ?? 1;
      uniformStaging[6] = 0;
      uniformStaging[7] = 0;
    } else {
      uniformStaging[0] = srcWidth;
      uniformStaging[1] = srcHeight;
      uniformStaging[2] = m0W;
      uniformStaging[3] = m0H;
    }

    mipBindGroups = [];
    for (let m = 1; m < curMipCount; m++) {
      const slot = m * (UNIFORM_SLOT_BYTES / 4);
      uniformStaging[slot] = mipWidths[m - 1] ?? 1;
      uniformStaging[slot + 1] = mipHeights[m - 1] ?? 1;
      uniformStaging[slot + 2] = mipWidths[m] ?? 1;
      uniformStaging[slot + 3] = mipHeights[m] ?? 1;

      const srcV = mipViews[m - 1];
      const dstV = mipViews[m];
      if (!srcV || !dstV) throw new Error(`hiz: missing mip view at ${m}`);
      mipBindGroups.push(
        device.createBindGroup({
          label: `${label}:mip-bg-${m}`,
          layout: mipLayout,
          entries: [
            {
              binding: 0,
              resource: { buffer: uniformBuf, offset: m * UNIFORM_SLOT_BYTES, size: 16 },
            },
            { binding: 1, resource: srcV },
            { binding: 2, resource: dstV },
          ],
        }),
      );
    }

    device.queue.writeBuffer(
      uniformBuf,
      0,
      uniformStaging,
      0,
      curMipCount * (UNIFORM_SLOT_BYTES / 4),
    );
    return true;
  };

  const encode = (
    encoder: GPUCommandEncoder,
    depthView: GPUTextureView,
    srcWidth: number,
    srcHeight: number,
    timestampWrites?: GPUComputePassTimestampWrites,
  ): void => {
    ensureSize(srcWidth, srcHeight);
    if (!mipViews[0]) return;

    const fusedEligible = (srcWidth & 3) === 0 && (srcHeight & 3) === 0 && curMipCount >= 2;
    if (cachedDepthView !== depthView) {
      cachedDepthView = depthView;
      cachedDepthBg = device.createBindGroup({
        label: `${label}:depth-bg`,
        layout: depthLayout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuf, offset: 0, size: 16 } },
          { binding: 1, resource: depthView },
          { binding: 2, resource: mipViews[0] },
        ],
      });
      cachedFusedBg =
        fusedEligible && mipViews[1]
          ? device.createBindGroup({
              label: `${label}:fused-bg`,
              layout: fusedLayout,
              entries: [
                { binding: 0, resource: { buffer: uniformBuf, offset: 0, size: 32 } },
                { binding: 1, resource: depthView },
                { binding: 2, resource: mipViews[0] },
                { binding: 3, resource: mipViews[1] },
              ],
            })
          : null;
    }

    const pass = encoder.beginComputePass({
      label: `${label}:compute`,
      ...(timestampWrites ? { timestampWrites } : {}),
    });

    let startMip = 1;
    if (fusedEligible && cachedFusedBg) {
      pass.setPipeline(fusedPipeline);
      pass.setBindGroup(0, cachedFusedBg);
      pass.dispatchWorkgroups(Math.ceil(curMip0W / 16), Math.ceil(curMip0H / 4), 1);
      startMip = 2;
    } else if (cachedDepthBg) {
      pass.setPipeline(depthPipeline);
      pass.setBindGroup(0, cachedDepthBg);
      pass.dispatchWorkgroups(Math.ceil(curMip0W / 8), Math.ceil(curMip0H / 8), 1);
    }

    if (startMip < curMipCount) {
      pass.setPipeline(downsamplePipeline);
      for (let m = startMip; m < curMipCount; m++) {
        const bg = mipBindGroups[m - 1];
        const mw = mipWidths[m] ?? 1;
        const mh = mipHeights[m] ?? 1;
        if (!bg) continue;
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(mw / 8), Math.ceil(mh / 8), 1);
      }
    }

    pass.end();
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    texture?.destroy();
    uniformBuf.destroy();
    texture = null;
    textureView = null;
    mipViews = [];
    mipBindGroups = [];
    cachedDepthView = null;
    cachedDepthBg = null;
    cachedFusedBg = null;
  };

  return {
    get texture() {
      return texture;
    },
    get textureView() {
      return textureView;
    },
    get mipViews() {
      return mipViews;
    },
    get mipCount() {
      return curMipCount;
    },
    get srcWidth() {
      return curSrcW;
    },
    get srcHeight() {
      return curSrcH;
    },
    get mip0Width() {
      return curMip0W;
    },
    get mip0Height() {
      return curMip0H;
    },
    usesSubgroups,
    ensureSize,
    encode,
    destroy,
  };
}
