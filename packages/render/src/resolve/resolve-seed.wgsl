// Fused quarter-res bloom seed for the compute temporal resolve (Refs #4722), appended after
// resolve-compute.wgsl by pass.ts only for the `csResolveSeed` modules, so the default
// `csResolve` module stays barrier- and shared-memory-free.
//
// On >= 512 px outputs the post pass starts its bloom pyramid with a 4x4 Karis box
// (`csDownFirst` / `csDownFused`) and averages 2x2 of those quarter-res cells into the 1/8-res
// mip that `fsTonemap` samples. That reads the whole resolved image (8 B/px) back from memory
// a second time. Here each 8x8 workgroup resolves its 64 pixels, keeps the binary16-rounded
// results in workgroup memory, and writes the same 1/8-res cell straight away:
//   - four 2x2 averages per 4x4 cell (the four bilinear taps of the post pass, exact at 4:1),
//   - Karis weights 1 / (1 + luma * k) on those averages when k > 0, normalized,
//   - the plain mean of the workgroup's four 4x4 cells.
// The post pass then binds this texture as its bloom and skips the downsample dispatches.

struct BloomSeedParams {
  // x: Karis firefly strength k (0 = plain box), y: seed width, z: seed height, w: unused.
  cfg: vec4<f32>,
};

@group(0) @binding(8) var bloomSeedOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<uniform> seedParams: BloomSeedParams;

const SEED_LUMA: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);
const SEED_MAX_FP16: vec3<f32> = vec3<f32>(65504.0);

var<workgroup> seedTile: array<vec3<f32>, 64>;
var<workgroup> seedCells: array<vec3<f32>, 4>;

// What the post pass would read back from the rgba16float history: NaN and negatives
// stripped, clamped to the binary16 range, then rounded to binary16.
fn seedQuantize(c: vec3<f32>) -> vec3<f32> {
  let s = min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), SEED_MAX_FP16);
  let rg = unpack2x16float(pack2x16float(s.xy));
  let b = unpack2x16float(pack2x16float(vec2<f32>(s.z, 0.0))).x;
  return vec3<f32>(rg, b);
}

fn seedKaris(c: vec3<f32>, lk: vec3<f32>) -> f32 {
  return 1.0 / (1.0 + dot(c, lk));
}

@compute @workgroup_size(8, 8, 1)
fn csResolveSeed(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let storageDim = vec2<i32>(textureDimensions(historyOut));
  let outDim = min(
    vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5)),
    storageDim,
  );
  let outCoord = vec2<i32>(gid.xy);
  var seedCol = vec3<f32>(0.0);
  if (outCoord.x < outDim.x && outCoord.y < outDim.y) {
    let resolved = resolveAt(outCoord);
    textureStore(historyOut, outCoord, resolved);
    seedCol = seedQuantize(resolved.rgb);
  }
  seedTile[li] = seedCol;
  workgroupBarrier();

  if (li < 4u) {
    // Cell (li & 1, li >> 1) covers tile rows and columns [4c, 4c + 3].
    let base = (li >> 1u) * 32u + (li & 1u) * 4u;
    let a = (seedTile[base] + seedTile[base + 1u] + seedTile[base + 8u] + seedTile[base + 9u]) * 0.25;
    let b =
      (seedTile[base + 2u] + seedTile[base + 3u] + seedTile[base + 10u] + seedTile[base + 11u]) * 0.25;
    let c =
      (seedTile[base + 16u] + seedTile[base + 17u] + seedTile[base + 24u] + seedTile[base + 25u]) * 0.25;
    let d =
      (seedTile[base + 18u] + seedTile[base + 19u] + seedTile[base + 26u] + seedTile[base + 27u]) * 0.25;
    let k = seedParams.cfg.x;
    var cell = (a + b + c + d) * 0.25;
    if (k > 0.0) {
      let lk = SEED_LUMA * k;
      let wa = seedKaris(a, lk);
      let wb = seedKaris(b, lk);
      let wc = seedKaris(c, lk);
      let wd = seedKaris(d, lk);
      cell = (a * wa + b * wb + c * wc + d * wd) * (1.0 / max(wa + wb + wc + wd, 1e-6));
    }
    seedCells[li] = cell;
  }
  workgroupBarrier();

  if (li == 0u) {
    let seedW = u32(max(seedParams.cfg.y, 0.0));
    let seedH = u32(max(seedParams.cfg.z, 0.0));
    if (wid.x < seedW && wid.y < seedH) {
      let avg = (seedCells[0] + seedCells[1] + seedCells[2] + seedCells[3]) * 0.25;
      textureStore(bloomSeedOut, vec2<i32>(wid.xy), vec4<f32>(min(avg, SEED_MAX_FP16), 1.0));
    }
  }
}
