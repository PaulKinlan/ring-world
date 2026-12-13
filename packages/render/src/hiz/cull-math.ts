// Reversed-Z conservative min Hi-Z occlusion math for CPU & WGSL shaders (#5376, #5374).
// Reversed-Z maps near = 1.0, far/sky = 0.0. Storing conservative `min` depth across footprints
// lets culling compare `zBoxMax < minFootprint(zHiz)`: occluded only if the AABB's nearest corner
// lies strictly behind the farthest occluder pixel in its screen-space footprint.

export interface ProjectedAabbRect {
  readonly uMin: number;
  readonly vMin: number;
  readonly uMax: number;
  readonly vMax: number;
  /** Maximum NDC Z across the 8 box corners in reversed-Z (`[0, 1]`, nearest point to camera). */
  readonly zBoxMax: number;
  /** True when the box straddles/touches the near plane or lies outside clip W <= 0. */
  readonly forceVisible: boolean;
}

/** Computes the number of half-res-to-1x1 mip levels in a Hi-Z pyramid for a `width x height` target. */
export function computeHiZMipCount(width: number, height: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`hiz: invalid source dimensions ${width}x${height}`);
  }
  const mip0W = Math.max(1, width >> 1);
  const mip0H = Math.max(1, height >> 1);
  let w = mip0W;
  let h = mip0H;
  let levels = 1;
  while (w > 1 || h > 1) {
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    levels++;
  }
  return levels;
}

/** Returns `[width, height]` of Hi-Z mip level `mip` (`0` is half-res of `srcWidth x srcHeight`). */
export function hizMipExtent(srcWidth: number, srcHeight: number, mip: number): [number, number] {
  if (!Number.isInteger(mip) || mip < 0) {
    throw new Error(`hiz: invalid mip level ${mip}`);
  }
  const mip0W = Math.max(1, srcWidth >> 1);
  const mip0H = Math.max(1, srcHeight >> 1);
  return [Math.max(1, mip0W >> mip), Math.max(1, mip0H >> mip)];
}

/**
 * Selects the coarsest Hi-Z mip level whose 2x2 footprint covers the projected UV rectangle.
 * Guaranteed conservative because each mip level uses 2x2 (or 3x3 on odd bounds) min reduction.
 */
export function selectHiZMipLevel(
  uMin: number,
  vMin: number,
  uMax: number,
  vMax: number,
  mip0Width: number,
  mip0Height: number,
  mipCount: number,
): number {
  const pxW = Math.max(0, uMax - uMin) * mip0Width;
  const pxH = Math.max(0, vMax - vMin) * mip0Height;
  const maxSpan = Math.max(pxW, pxH);
  if (maxSpan <= 1) return 0;
  const level = Math.ceil(Math.log2(maxSpan));
  return Math.max(0, Math.min(mipCount - 1, level));
}

/**
 * Projects a world/camera-relative AABB by a column-major 4x4 `viewProj` matrix into
 * WebGPU top-down `[0, 1]` UV bounds and nearest reversed-Z `zBoxMax`.
 * Sets `forceVisible = true` if any corner reaches `clip.w <= nearW` or intersects the near plane.
 */
export function projectAabbToScreenRect(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  viewProj: ArrayLike<number>,
  nearWEpsilon = 1e-4,
): ProjectedAabbRect {
  let ndcMinX = 1;
  let ndcMaxX = -1;
  let ndcMinY = 1;
  let ndcMaxY = -1;
  let zBoxMax = 0;

  const m0 = viewProj[0] ?? 0;
  const m1 = viewProj[1] ?? 0;
  const m2 = viewProj[2] ?? 0;
  const m3 = viewProj[3] ?? 0;
  const m4 = viewProj[4] ?? 0;
  const m5 = viewProj[5] ?? 0;
  const m6 = viewProj[6] ?? 0;
  const m7 = viewProj[7] ?? 0;
  const m8 = viewProj[8] ?? 0;
  const m9 = viewProj[9] ?? 0;
  const m10 = viewProj[10] ?? 0;
  const m11 = viewProj[11] ?? 0;
  const m12 = viewProj[12] ?? 0;
  const m13 = viewProj[13] ?? 0;
  const m14 = viewProj[14] ?? 0;
  const m15 = viewProj[15] ?? 0;

  for (let c = 0; c < 8; c++) {
    const x = (c & 1) === 0 ? minX : maxX;
    const y = (c & 2) === 0 ? minY : maxY;
    const z = (c & 4) === 0 ? minZ : maxZ;
    const cx = m0 * x + m4 * y + m8 * z + m12;
    const cy = m1 * x + m5 * y + m9 * z + m13;
    const cz = m2 * x + m6 * y + m10 * z + m14;
    const cw = m3 * x + m7 * y + m11 * z + m15;

    if (cw <= nearWEpsilon || cz >= cw) {
      return {
        uMin: 0,
        vMin: 0,
        uMax: 1,
        vMax: 1,
        zBoxMax: 1,
        forceVisible: true,
      };
    }

    const invW = 1 / cw;
    const nx = cx * invW;
    const ny = cy * invW;
    const nz = cz * invW;

    if (nx < ndcMinX) ndcMinX = nx;
    if (nx > ndcMaxX) ndcMaxX = nx;
    if (ny < ndcMinY) ndcMinY = ny;
    if (ny > ndcMaxY) ndcMaxY = ny;
    if (nz > zBoxMax) zBoxMax = nz;
  }

  // Entirely outside screen frustum -> caller can already frustum-cull; clamp UV conservatively.
  const uMin = Math.max(0, Math.min(1, 0.5 + 0.5 * ndcMinX));
  const uMax = Math.max(0, Math.min(1, 0.5 + 0.5 * ndcMaxX));
  const vMin = Math.max(0, Math.min(1, 0.5 - 0.5 * ndcMaxY));
  const vMax = Math.max(0, Math.min(1, 0.5 - 0.5 * ndcMinY));

  return {
    uMin,
    vMin,
    uMax,
    vMax,
    zBoxMax: Math.max(0, Math.min(1, zBoxMax)),
    forceVisible: false,
  };
}

/**
 * Returns `true` iff a box whose nearest corner is `zBoxMax` is strictly behind the
 * farthest occluder `hizSampleMin` across its screen-space footprint (`zBoxMax < hizSampleMin`).
 */
export function isReversedZAabbOccluded(
  zBoxMax: number,
  hizSampleMin: number,
  biasEpsilon = 0,
): boolean {
  if (hizSampleMin <= 0) return false;
  return zBoxMax < hizSampleMin - biasEpsilon;
}

/**
 * CPU reference conservative `min` downsample matching the WGSL Hi-Z builder (uses 2x2 reduction
 * when source dimensions are even and 3x3 clamped taps whenever either dimension is odd).
 */
export function reduceMinReversedZCpu(
  src: Float32Array,
  srcWidth: number,
  srcHeight: number,
): { dst: Float32Array; width: number; height: number } {
  const dstWidth = Math.max(1, srcWidth >> 1);
  const dstHeight = Math.max(1, srcHeight >> 1);
  const dst = new Float32Array(dstWidth * dstHeight);
  const oddX = srcWidth >= 3 && (srcWidth & 1) !== 0;
  const oddY = srcHeight >= 3 && (srcHeight & 1) !== 0;
  const maxX = srcWidth - 1;
  const maxY = srcHeight - 1;

  for (let y = 0; y < dstHeight; y++) {
    const sy0 = Math.min(y * 2, maxY);
    const sy1 = Math.min(y * 2 + 1, maxY);
    const sy2 = Math.min(y * 2 + 2, maxY);
    for (let x = 0; x < dstWidth; x++) {
      const sx0 = Math.min(x * 2, maxX);
      const sx1 = Math.min(x * 2 + 1, maxX);
      let m = Math.min(
        src[sy0 * srcWidth + sx0] ?? 0,
        src[sy0 * srcWidth + sx1] ?? 0,
        src[sy1 * srcWidth + sx0] ?? 0,
        src[sy1 * srcWidth + sx1] ?? 0,
      );
      if (oddX) {
        const sx2 = Math.min(x * 2 + 2, maxX);
        m = Math.min(m, src[sy0 * srcWidth + sx2] ?? 0, src[sy1 * srcWidth + sx2] ?? 0);
        if (oddY) {
          m = Math.min(m, src[sy2 * srcWidth + sx2] ?? 0);
        }
      }
      if (oddY) {
        m = Math.min(m, src[sy2 * srcWidth + sx0] ?? 0, src[sy2 * srcWidth + sx1] ?? 0);
      }
      dst[y * dstWidth + x] = m;
    }
  }
  return { dst, width: dstWidth, height: dstHeight };
}

/**
 * Queries a CPU mip chain `[mip0, mip1, ...]` at a projected rectangle using the exact
 * coarsest-level 4-corner texel `min` rule used by `HIZ_OCCLUSION_WGSL`.
 */
export function sampleCpuHiZMin(
  mips: readonly { readonly dst: Float32Array; readonly width: number; readonly height: number }[],
  rect: ProjectedAabbRect,
): number {
  if (rect.forceVisible || mips.length === 0) return 0;
  const m0 = mips[0];
  if (!m0) return 0;
  const mip = selectHiZMipLevel(
    rect.uMin,
    rect.vMin,
    rect.uMax,
    rect.vMax,
    m0.width,
    m0.height,
    mips.length,
  );
  const level = mips[mip];
  if (!level) return 0;
  const x0 = Math.max(0, Math.min(level.width - 1, Math.floor(rect.uMin * level.width)));
  const x1 = Math.max(0, Math.min(level.width - 1, Math.floor(rect.uMax * level.width)));
  const y0 = Math.max(0, Math.min(level.height - 1, Math.floor(rect.vMin * level.height)));
  const y1 = Math.max(0, Math.min(level.height - 1, Math.floor(rect.vMax * level.height)));
  return Math.min(
    level.dst[y0 * level.width + x0] ?? 0,
    level.dst[y0 * level.width + x1] ?? 0,
    level.dst[y1 * level.width + x0] ?? 0,
    level.dst[y1 * level.width + x1] ?? 0,
  );
}

/** Reusable WGSL helper snippet matching `projectAabbToScreenRect` / `isReversedZAabbOccluded`. */
export const HIZ_OCCLUSION_WGSL = /* wgsl */ `
fn isAabbOccludedByHiZ(
  aabbMin: vec3<f32>,
  aabbMax: vec3<f32>,
  viewProj: mat4x4<f32>,
  hizTex: texture_2d<f32>,
  mip0Size: vec2<f32>,
  mipCount: u32,
  biasEpsilon: f32,
) -> bool {
  var ndcMin = vec2<f32>(1.0, 1.0);
  var ndcMax = vec2<f32>(-1.0, -1.0);
  var zBoxMax = 0.0;

  for (var c: u32 = 0u; c < 8u; c = c + 1u) {
    let p = vec3<f32>(
      select(aabbMin.x, aabbMax.x, (c & 1u) != 0u),
      select(aabbMin.y, aabbMax.y, (c & 2u) != 0u),
      select(aabbMin.z, aabbMax.z, (c & 4u) != 0u),
    );
    let clip = viewProj * vec4<f32>(p, 1.0);
    if (clip.w <= 1e-4 || clip.z >= clip.w) {
      return false;
    }
    let ndc = clip.xyz / clip.w;
    ndcMin = min(ndcMin, ndc.xy);
    ndcMax = max(ndcMax, ndc.xy);
    zBoxMax = max(zBoxMax, ndc.z);
  }

  let uMin = clamp(0.5 + 0.5 * ndcMin.x, 0.0, 1.0);
  let uMax = clamp(0.5 + 0.5 * ndcMax.x, 0.0, 1.0);
  let vMin = clamp(0.5 - 0.5 * ndcMax.y, 0.0, 1.0);
  let vMax = clamp(0.5 - 0.5 * ndcMin.y, 0.0, 1.0);

  let spanPx = max((uMax - uMin) * mip0Size.x, (vMax - vMin) * mip0Size.y);
  let rawMip = select(0u, u32(ceil(log2(max(spanPx, 1.0)))), spanPx > 1.0);
  let mip = min(rawMip, mipCount - 1u);

  let mipDims = vec2<i32>(textureDimensions(hizTex, i32(mip)));
  let maxCoord = mipDims - vec2<i32>(1, 1);
  let fDims = vec2<f32>(mipDims);
  let x0 = clamp(i32(floor(uMin * fDims.x)), 0, maxCoord.x);
  let x1 = clamp(i32(floor(uMax * fDims.x)), 0, maxCoord.x);
  let y0 = clamp(i32(floor(vMin * fDims.y)), 0, maxCoord.y);
  let y1 = clamp(i32(floor(vMax * fDims.y)), 0, maxCoord.y);

  let d00 = textureLoad(hizTex, vec2<i32>(x0, y0), i32(mip)).x;
  let d10 = textureLoad(hizTex, vec2<i32>(x1, y0), i32(mip)).x;
  let d01 = textureLoad(hizTex, vec2<i32>(x0, y1), i32(mip)).x;
  let d11 = textureLoad(hizTex, vec2<i32>(x1, y1), i32(mip)).x;
  let hizMin = min(min(d00, d10), min(d01, d11));
  if (hizMin <= 0.0) {
    return false;
  }
  return clamp(zBoxMax, 0.0, 1.0) < (hizMin - biasEpsilon);
}
`;
