// 64-bin log2 luminance histogram (star disc excluded) and temporal exposure adaptation.
// Prepended with FRAME_UNIFORMS_WGSL in exposure.ts for `csHistogram`.

const HISTOGRAM_BINS: u32 = 64u;
const LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);

struct ExposureParams {
  // x: minLog2Lum, y: maxLog2Lum, z: invLog2Range, w: keyValue
  logRange: vec4<f32>,
  // x: lowPercentile (0.5), y: highPercentile (0.9), z: adaptUpTauS (1.0), w: adaptDownTauS (3.0)
  percentiles: vec4<f32>,
  // x: dtS, y: minExposure, z: maxExposure, w: defaultExposure
  limits: vec4<f32>,
  // x: width, y: height, z: stride, w: resetFlag (> 0.5 snaps straight to target)
  sampling: vec4<f32>,
  // x: cos(starExclusionAngle) (> 1.5 disables), y: starRadianceCutoff, z: invWidth, w: invHeight
  star: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ExposureParams;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> histogram: array<atomic<u32>, 64>;

var<workgroup> localHist: array<atomic<u32>, 64>;
var<workgroup> wgCheckStar: u32;
var<workgroup> wgSunDir: vec3<f32>;

fn viewRayAt(px: vec2<f32>, invSize: vec2<f32>, invViewProj: mat4x4<f32>) -> vec3<f32> {
  let uv = (px + vec2<f32>(0.5)) * invSize;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let world = invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let len2 = dot(world.xyz, world.xyz);
  if (abs(world.w) <= 1e-6 || len2 <= 1e-12) {
    return vec3<f32>(0.0);
  }
  let sgn = select(-1.0, 1.0, world.w > 0.0);
  return world.xyz * (sgn * inverseSqrt(len2));
}

fn isPixelInStarCone(
  px: vec2<f32>,
  invSize: vec2<f32>,
  invViewProj: mat4x4<f32>,
  sunDirNorm: vec3<f32>,
  cosCutoff: f32,
) -> bool {
  let ray = viewRayAt(px, invSize, invViewProj);
  return dot(ray, sunDirNorm) > cosCutoff;
}

@compute @workgroup_size(16, 2, 1)
fn csHistogram(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  // Clear all 64 shared bins across the 32-thread SIMDgroup without a loop backedge.
  atomicStore(&localHist[li], 0u);
  atomicStore(&localHist[li + 32u], 0u);
  let stride = max(u32(max(params.sampling.z, 1.0)), 1u);
  if (li == 0u) {
    var checkStar = 0u;
    var sunDirNorm = vec3<f32>(0.0);
    if (params.star.x < 1.5 && frame.sunDir.w > 0.0 && frame.sunColor.w > 0.0) {
      let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
      if (sunLen2 > 0.5) {
        sunDirNorm = frame.sunDir.xyz * inverseSqrt(sunLen2);
        let halfSpan = 8.0 * f32(stride);
        let centerPx = (vec2<f32>(wid.xy * 16u) + vec2<f32>(7.5)) * f32(stride);
        let cRay = viewRayAt(centerPx, params.star.zw, frame.invViewProj);
        let r00 = viewRayAt(centerPx + vec2<f32>(-halfSpan, -halfSpan), params.star.zw, frame.invViewProj);
        let r10 = viewRayAt(centerPx + vec2<f32>(halfSpan, -halfSpan), params.star.zw, frame.invViewProj);
        let r01 = viewRayAt(centerPx + vec2<f32>(-halfSpan, halfSpan), params.star.zw, frame.invViewProj);
        let r11 = viewRayAt(centerPx + vec2<f32>(halfSpan, halfSpan), params.star.zw, frame.invViewProj);
        let tileCos = min(min(dot(cRay, r00), dot(cRay, r10)), min(dot(cRay, r01), dot(cRay, r11)));
        let starCos = params.star.x;
        if (tileCos > 0.0 && starCos > 0.0) {
          let tileSin = sqrt(max(1.0 - tileCos * tileCos, 0.0));
          let starSin = sqrt(max(1.0 - starCos * starCos, 0.0));
          let combinedCos = tileCos * starCos - tileSin * starSin;
          if (dot(cRay, sunDirNorm) > combinedCos) {
            checkStar = 1u;
          }
        } else {
          checkStar = 1u;
        }
      }
    }
    wgCheckStar = checkStar;
    wgSunDir = sunDirNorm;
  }
  workgroupBarrier();

  let texDims = textureDimensions(sceneTex, 0);
  let width = min(u32(max(params.sampling.x, 0.0)), texDims.x);
  let height = min(u32(max(params.sampling.y, 0.0)), texDims.y);
  let pxX = gid.x * stride;

  // Each (16, 2) workgroup still covers a 16x16 sample tile via 1x8 vertical stepping,
  // coalescing adjacent equal-bin pixels in registers before atomicAdd(&localHist).
  if (pxX < width) {
    let basePy = gid.y * (8u * stride);
    let checkStar = wgCheckStar != 0u;
    let logMin = params.logRange.x;
    let logInvSpan = params.logRange.z;
    let maxRad = params.star.y;
    let invSize = params.star.zw;
    let starCos = params.star.x;
    var lastBin: u32 = 0xffffffffu;
    var lastCnt: u32 = 0u;
    for (var oy: u32 = 0u; oy < 8u; oy = oy + 1u) {
      let py = basePy + oy * stride;
      if (py >= height) {
        break;
      }
      let px = vec2<u32>(pxX, py);
      if (checkStar && isPixelInStarCone(vec2<f32>(px), invSize, frame.invViewProj, wgSunDir, starCos)) {
        continue;
      }

      let rgb = textureLoad(sceneTex, vec2<i32>(px), 0).rgb;
      let lum = dot(rgb, LUMA_WEIGHTS);
      if (lum > 0.0 && lum <= maxRad) {
        let t = clamp((log2(lum) - logMin) * logInvSpan, 0.0, 1.0);
        let bin = min(HISTOGRAM_BINS - 1u, u32(floor(t * f32(HISTOGRAM_BINS))));
        if (bin == lastBin) {
          lastCnt = lastCnt + 1u;
        } else {
          if (lastCnt > 0u) {
            atomicAdd(&localHist[lastBin], lastCnt);
          }
          lastBin = bin;
          lastCnt = 1u;
        }
      }
    }
    if (lastCnt > 0u) {
      atomicAdd(&localHist[lastBin], lastCnt);
    }
  }

  workgroupBarrier();

  let c0 = atomicLoad(&localHist[li]);
  if (c0 > 0u) {
    atomicAdd(&histogram[li], c0);
  }
  let c1 = atomicLoad(&localHist[li + 32u]);
  if (c1 > 0u) {
    atomicAdd(&histogram[li + 32u], c1);
  }
}
