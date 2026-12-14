// Zero-barrier, zero-workgroup-memory subgroup bloom seed for the compute temporal resolve
// (Refs #4722, #4798). Appended after resolve-compute.wgsl with `enable subgroups;` prepended
// ONLY for `csResolveSeed` on devices with `subgroups` and `subgroupMinSize >= 32`.
//
// Each 64-thread workgroup (`@workgroup_size(64, 1, 1)`) covers a 16x4 output tile — matching
// `csResolve`'s exact 81,000-workgroup footprint at 2880x1800 so Metal 3 keeps full threadgroup
// occupancy without the 32-thread p95 dispatch cliff. Each 32-lane half covers an 8x4 tile
// (two 4x4 quarter-res bloom cells) in row-major order:
//   - On SIMD32 (Apple Metal 3, NVIDIA): two independent subgroups (`sg = subgroupBroadcastFirst(lid.x) >> 5u`,
//     `lane = sgId & 31u`), zero cross-subgroup sync.
//   - On Wave64+ (AMD RDNA/GCN): one subgroup (`sg = sgId >> 5u`, `lane = sgId & 31u`); XOR masks
//     `1u, 8u, 2u, 16u` never flip bit 5 (32), so both 32-lane halves reduce independently.
//   - `^ 1u` and `^ 8u`: exact 2x2 quad averages matching PostPass's 4 bilinear taps at 4:1.
//   - `^ 2u` and `^ 16u`: Karis-weighted 4x4 cell sum packed as `vec4<f32>(q * w, w)`.
//   - Cell leaders `((outCoord.x | outCoord.y) & 3) == 0` write the four 1/4-res cells to
//     `bloomSeedOut`, keeping `wid`/`lid`/`sgId`/`sgSize` dead before `resolveAt()` (zero extra
//     live registers across the resolve neighborhood fetch!).
// PostPass then runs only a lightweight 1/4 -> 1/8 `csDown` pass, skipping the ~41.5 MB full-res
// resolved history readback with zero `workgroupBarrier()` stalls and zero `var<workgroup>`.

struct BloomSeedParams {
  // x: Karis firefly strength k (0 = plain box), y: seed width (1/4 res), z: seed height, w: unused.
  cfg: vec4<f32>,
};

@group(0) @binding(8) var bloomSeedOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<uniform> seedParams: BloomSeedParams;

const SEED_LUMA: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const SEED_MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

fn seedSanitize(c: vec3<f32>) -> vec3<f32> {
  return min(c, SEED_MAX_FP16);
}

// In each 2x2 output quad fetch the centre and the two outward taps. The
// inward tap is the partner's centre, or its outward tap if upscaling mapped
// both lanes to the same texel. Exchange after conversion, in f32 registers
// so the f16 path needs no subgroup-f16 support. Preserve L/R/U/D sum order.
fn pairedCross(outCoord: vec2<i32>, input: ResolveInput) -> ResolveCross {
  let texel = input.texel;
  let odd = (outCoord & vec2<i32>(1)) != vec2<i32>(0);
  let outer = clamp(texel + select(vec2<i32>(-1), vec2<i32>(1), odd),
                    vec2<i32>(0), input.dim - vec2<i32>(1));
  let rawC = textureLoad(sceneColor, texel, 0).rgb;
  let rawX = textureLoad(sceneColor, vec2<i32>(outer.x, texel.y), 0).rgb;
  let rawY = textureLoad(sceneColor, vec2<i32>(texel.x, outer.y), 0).rgb;
  let expNow = max(frame.exposure.x, 1e-6);
  let knee = expNow * INV_TONE_KNEE;
  let centre = toWorkFast(rawC, expNow, knee);
  let x = toWorkFast(rawX, expNow, knee);
  let y = toWorkFast(rawY, expNow, knee);
  let sameX = !R_SCALE_ONE && subgroupShuffleXor(texel.x, 1u) == texel.x;
  let sameY = !R_SCALE_ONE && subgroupShuffleXor(texel.y, 8u) == texel.y;
  let innerX = hvec3(subgroupShuffleXor(vec3<f32>(select(centre, x, sameX)), 1u));
  let innerY = hvec3(subgroupShuffleXor(vec3<f32>(select(centre, y, sameY)), 8u));
  return ResolveCross(centre, select(x, innerX, odd.x), select(innerX, x, odd.x),
                      select(y, innerY, odd.y), select(innerY, y, odd.y));
}

@compute @workgroup_size(64, 1, 1)
fn csResolveSeed(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(subgroup_invocation_id) sgId: u32,
  @builtin(subgroup_size) sgSize: u32,
) {
  let storageDim = vec2<i32>(textureDimensions(historyOut));
  let outDim = min(
    vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5)),
    storageDim,
  );
  let sg = select(subgroupBroadcastFirst(lid.x) >> 5u, sgId >> 5u, sgSize >= 64u);
  let lane = sgId & 31u;
  let lx = sg * 8u + (lane & 7u);
  let ly = lane >> 3u;
  let outCoord = vec2<i32>(i32(wid.x * 16u + lx), i32(wid.y * 4u + ly));
  // Include padded lanes: the last valid lane of an odd row/column needs
  // its clamped partner. Supersampling can skip texels, so keep plain taps.
  let input = resolveInput(outCoord);
  let paired = R_SCALE_ONE || all(vec2<i32>(textureDimensions(sceneColor)) <= outDim);
  var taps: ResolveCross;
  if (paired) {
    taps = pairedCross(outCoord, input);
  }
  var seedCol = vec3<f32>(0.0);
  if (outCoord.x < outDim.x && outCoord.y < outDim.y) {
    let resolved = resolvePixel(outCoord, input, taps, paired);
    textureStore(historyOut, outCoord, resolved);
    seedCol = seedSanitize(resolved.rgb);
  }
  // 2x2 averages via 2 register shuffles (all lanes participate uniformly; no early return).
  var q = (seedCol + subgroupShuffleXor(seedCol, 1u)) * 0.5;
  q = (q + subgroupShuffleXor(q, 8u)) * 0.5;

  // 4x4 Karis-weighted cell reduction via 2 vec4 register shuffles:
  // lanes 0 and 4 in each 32-lane half hold the left and right 4x4 cell totals.
  let k = seedParams.cfg.x;
  let w = select(1.0, 1.0 / (1.0 + dot(q, SEED_LUMA * k)), k > 0.0);
  var acc = vec4<f32>(q * w, w);
  acc += subgroupShuffleXor(acc, 2u);
  acc += subgroupShuffleXor(acc, 16u);

  if (((outCoord.x | outCoord.y) & 3) == 0) {
    let cellX = outCoord.x >> 2;
    let cellY = outCoord.y >> 2;
    let seedW = i32(max(seedParams.cfg.y, 0.0));
    let seedH = i32(max(seedParams.cfg.z, 0.0));
    if (cellX < seedW && cellY < seedH) {
      let cell = acc.rgb * (1.0 / max(acc.w, 1e-6));
      textureStore(
        bloomSeedOut,
        vec2<i32>(cellX, cellY),
        vec4<f32>(min(cell, SEED_MAX_FP16), 1.0),
      );
    }
  }
}
