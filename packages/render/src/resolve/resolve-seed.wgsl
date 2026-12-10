// Zero-barrier, zero-workgroup-memory subgroup bloom seed for the compute temporal resolve
// (Refs #4722). Appended after resolve-compute.wgsl with `enable subgroups;` prepended ONLY
// for the `csResolveSeed` shader module on devices with `subgroups` and `subgroupMinSize >= 32`.
//
// Each 32-thread workgroup (`@workgroup_size(32, 1, 1)`) covers an 8x4 output tile (two 4x4
// quarter-res bloom cells). Deriving `(lx, ly)` directly from `subgroup_invocation_id` makes
// XOR shuffle pairs spec-exact on every SIMD32/wave64 driver:
//   - `^ 1u` and `^ 8u`: exact 2x2 quad averages matching PostPass's 4 bilinear taps at 4:1,
//   - `^ 2u` and `^ 16u`: Karis-weighted 4x4 cell sum packed as `vec4<f32>(q * w, w)`,
//   - lanes 0 and 4 write the left and right 1/4-res cells to `bloomSeedOut`.
// PostPass then runs only a lightweight 1/4 -> 1/8 `csDown` pass, skipping the full-res
// resolved history readback (~41.5 MB at Retina 2880x1800) with zero workgroupBarrier() stalls.

struct BloomSeedParams {
  // x: Karis firefly strength k (0 = plain box), y: seed width (1/4 res), z: seed height, w: unused.
  cfg: vec4<f32>,
};

@group(0) @binding(8) var bloomSeedOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<uniform> seedParams: BloomSeedParams;

const SEED_LUMA: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const SEED_MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

fn seedSanitize(c: vec3<f32>) -> vec3<f32> {
  return min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), SEED_MAX_FP16);
}

@compute @workgroup_size(32, 1, 1)
fn csResolveSeed(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(subgroup_invocation_id) sgId: u32,
) {
  let storageDim = vec2<i32>(textureDimensions(historyOut));
  let outDim = min(
    vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5)),
    storageDim,
  );
  let lx = sgId & 7u;
  let ly = sgId >> 3u;
  let outCoord = vec2<i32>(i32(wid.x * 8u + lx), i32(wid.y * 4u + ly));
  var seedCol = vec3<f32>(0.0);
  if (outCoord.x < outDim.x && outCoord.y < outDim.y) {
    let resolved = resolveAt(outCoord);
    textureStore(historyOut, outCoord, resolved);
    seedCol = seedSanitize(resolved.rgb);
  }
  // 2x2 averages via 2 register shuffles (all 32 lanes participate uniformly; no early return).
  var q = (seedCol + subgroupShuffleXor(seedCol, 1u)) * 0.5;
  q = (q + subgroupShuffleXor(q, 8u)) * 0.5;

  // 4x4 Karis-weighted cell reduction via 2 vec4 register shuffles:
  // lane 0 accumulates the left 4x4 cell (lx in 0..3), lane 4 the right 4x4 cell (lx in 4..7).
  let k = seedParams.cfg.x;
  let w = select(1.0, 1.0 / (1.0 + dot(q, SEED_LUMA * k)), k > 0.0);
  var acc = vec4<f32>(q * w, w);
  acc += subgroupShuffleXor(acc, 2u);
  acc += subgroupShuffleXor(acc, 16u);

  if (sgId == 0u || sgId == 4u) {
    let cellX = wid.x * 2u + (sgId >> 2u);
    let cellY = wid.y;
    let seedW = u32(max(seedParams.cfg.y, 0.0));
    let seedH = u32(max(seedParams.cfg.z, 0.0));
    if (cellX < seedW && cellY < seedH) {
      let cell = acc.rgb * (1.0 / max(acc.w, 1e-6));
      textureStore(
        bloomSeedOut,
        vec2<i32>(i32(cellX), i32(cellY)),
        vec4<f32>(min(cell, SEED_MAX_FP16), 1.0),
      );
    }
  }
}
