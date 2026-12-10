// 8-direction terrain horizon occlusion compute shader matching demos/proof-of-look MAP_DERIVE.
// Reads an unfilterable-float height texture (`r32float`) and stores visibility in [0, 1] (`1` =
// open sky) into an `r32float` storage texture (with optional symmetric border inset for 67 -> 65 tiles).

const HORIZON_DIRECTIONS: u32 = 8u;
// Precomputed (cos, sin) for k * (PI/4) + 0.3, k = 0..7 (eliminates 16 trig calls per texel).
const HORIZON_DIRS = array<vec2<f32>, 8>(
  vec2<f32>(0.9553364891, 0.2955202067),
  vec2<f32>(0.4665645526, 0.8844871500),
  vec2<f32>(-0.2955202067, 0.9553364891),
  vec2<f32>(-0.8844871500, 0.4665645526),
  vec2<f32>(-0.9553364891, -0.2955202067),
  vec2<f32>(-0.4665645526, -0.8844871500),
  vec2<f32>(0.2955202067, -0.9553364891),
  vec2<f32>(0.8844871500, -0.4665645526),
);
// Exact pre-rounded integer step offsets for the default 8 directions x 7 radii (1..64).
const HORIZON_LUT_STEPS: u32 = 7u;
const HORIZON_OFFSETS = array<vec2<i32>, 56>(
  vec2<i32>(1, 0), vec2<i32>(2, 1), vec2<i32>(4, 1), vec2<i32>(8, 2), vec2<i32>(15, 5), vec2<i32>(31, 9), vec2<i32>(61, 19),
  vec2<i32>(0, 1), vec2<i32>(1, 2), vec2<i32>(2, 4), vec2<i32>(4, 7), vec2<i32>(7, 14), vec2<i32>(15, 28), vec2<i32>(30, 57),
  vec2<i32>(0, 1), vec2<i32>(-1, 2), vec2<i32>(-1, 4), vec2<i32>(-2, 8), vec2<i32>(-5, 15), vec2<i32>(-9, 31), vec2<i32>(-19, 61),
  vec2<i32>(-1, 0), vec2<i32>(-2, 1), vec2<i32>(-4, 2), vec2<i32>(-7, 4), vec2<i32>(-14, 7), vec2<i32>(-28, 15), vec2<i32>(-57, 30),
  vec2<i32>(-1, 0), vec2<i32>(-2, -1), vec2<i32>(-4, -1), vec2<i32>(-8, -2), vec2<i32>(-15, -5), vec2<i32>(-31, -9), vec2<i32>(-61, -19),
  vec2<i32>(0, -1), vec2<i32>(-1, -2), vec2<i32>(-2, -4), vec2<i32>(-4, -7), vec2<i32>(-7, -14), vec2<i32>(-15, -28), vec2<i32>(-30, -57),
  vec2<i32>(0, -1), vec2<i32>(1, -2), vec2<i32>(1, -4), vec2<i32>(2, -8), vec2<i32>(5, -15), vec2<i32>(9, -31), vec2<i32>(19, -61),
  vec2<i32>(1, 0), vec2<i32>(2, -1), vec2<i32>(4, -2), vec2<i32>(7, -4), vec2<i32>(14, -7), vec2<i32>(28, -15), vec2<i32>(57, -30),
);

struct HorizonParams {
  texelSizeM: f32,
  gain: f32,
  steps: u32,
  border: u32,
};

@group(0) @binding(0) var<uniform> params: HorizonParams;
@group(0) @binding(1) var heightIn: texture_2d<f32>;
@group(0) @binding(2) var aoOut: texture_storage_2d<r32float, write>;

fn loadHeight(coord: vec2<i32>, maxCoord: vec2<i32>) -> f32 {
  return textureLoad(heightIn, clamp(coord, vec2<i32>(0), maxCoord), 0).x;
}

@compute @workgroup_size(8, 8)
fn csHorizon(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outSize = textureDimensions(aoOut);
  if (gid.x >= outSize.x || gid.y >= outSize.y) {
    return;
  }
  let maxCoord = vec2<i32>(textureDimensions(heightIn)) - vec2<i32>(1);
  let center = vec2<i32>(gid.xy) + vec2<i32>(i32(params.border));
  let h0 = loadHeight(center, maxCoord);
  let invTexel = 1.0 / max(1e-4, params.texelSizeM);
  let useLut = params.steps <= HORIZON_LUT_STEPS;

  var occ: f32 = 0.0;
  if (useLut) {
    if (params.steps == HORIZON_LUT_STEPS) {
      // Unrolling the default 7-step LUT path lets Metal issue all 7 height loads concurrently
      // and avoids serial loop-carried invDist multiplications (invTexel applied once per ray).
      for (var k: u32 = 0u; k < HORIZON_DIRECTIONS; k = k + 1u) {
        let lutBase = k * HORIZON_LUT_STEPS;
        let h1 = loadHeight(center + HORIZON_OFFSETS[lutBase], maxCoord) - h0;
        let h2 = loadHeight(center + HORIZON_OFFSETS[lutBase + 1u], maxCoord) - h0;
        let h3 = loadHeight(center + HORIZON_OFFSETS[lutBase + 2u], maxCoord) - h0;
        let h4 = loadHeight(center + HORIZON_OFFSETS[lutBase + 3u], maxCoord) - h0;
        let h5 = loadHeight(center + HORIZON_OFFSETS[lutBase + 4u], maxCoord) - h0;
        let h6 = loadHeight(center + HORIZON_OFFSETS[lutBase + 5u], maxCoord) - h0;
        let h7 = loadHeight(center + HORIZON_OFFSETS[lutBase + 6u], maxCoord) - h0;
        var maxSlope: f32 = max(max(h1, h2 * 0.5), max(h3 * 0.25, h4 * 0.125));
        maxSlope = max(maxSlope, max(h5 * 0.0625, max(h6 * 0.03125, h7 * 0.015625))) * invTexel;
        let clampedSlope = clamp(maxSlope, 0.0, 1e4);
        occ = occ + clampedSlope * inverseSqrt(1.0 + clampedSlope * clampedSlope);
      }
    } else {
      for (var k: u32 = 0u; k < HORIZON_DIRECTIONS; k = k + 1u) {
        let lutBase = k * HORIZON_LUT_STEPS;
        var maxSlope: f32 = 0.0;
        var invDist: f32 = invTexel;
        for (var s: u32 = 0u; s < params.steps; s = s + 1u) {
          let dh = loadHeight(center + HORIZON_OFFSETS[lutBase + s], maxCoord) - h0;
          maxSlope = max(maxSlope, dh * invDist);
          invDist = invDist * 0.5;
        }
        let clampedSlope = clamp(maxSlope, 0.0, 1e4);
        occ = occ + clampedSlope * inverseSqrt(1.0 + clampedSlope * clampedSlope);
      }
    }
  } else {
    for (var k: u32 = 0u; k < HORIZON_DIRECTIONS; k = k + 1u) {
      let dir = HORIZON_DIRS[k];
      var maxSlope: f32 = 0.0;
      var r: f32 = 1.0;
      var invDist: f32 = invTexel;
      for (var s: u32 = 0u; s < params.steps; s = s + 1u) {
        let stepOffset = vec2<i32>(round(dir * r));
        let dh = loadHeight(center + stepOffset, maxCoord) - h0;
        maxSlope = max(maxSlope, dh * invDist);
        r = r * 2.0;
        invDist = invDist * 0.5;
      }
      let clampedSlope = clamp(maxSlope, 0.0, 1e4);
      occ = occ + clampedSlope * inverseSqrt(1.0 + clampedSlope * clampedSlope);
    }
  }
  let rawAo = 1.0 - (occ * (1.0 / f32(HORIZON_DIRECTIONS))) * params.gain;
  let ao = select(1.0, clamp(rawAo, 0.0, 1.0), rawAo >= 0.0);
  textureStore(aoOut, vec2<i32>(gid.xy), vec4<f32>(ao, 0.0, 0.0, 1.0));
}
