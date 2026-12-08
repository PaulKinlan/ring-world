// 8-direction terrain horizon occlusion compute shader matching demos/proof-of-look MAP_DERIVE.
// Reads an unfilterable-float height texture (`r32float`) and stores visibility in [0, 1] (`1` =
// open sky) into an `r32float` storage texture (with optional symmetric border inset for 67 -> 65 tiles).

const HORIZON_DIRECTIONS: u32 = 8u;
const ANGLE_STEP: f32 = 0.7853981633974483;
const ANGLE_OFFSET: f32 = 0.3;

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
  let texel = max(1e-4, params.texelSizeM);

  var occ: f32 = 0.0;
  for (var k: u32 = 0u; k < HORIZON_DIRECTIONS; k = k + 1u) {
    let ang = f32(k) * ANGLE_STEP + ANGLE_OFFSET;
    let dir = vec2<f32>(cos(ang), sin(ang));
    var maxSlope: f32 = 0.0;
    var r: f32 = 1.0;
    for (var s: u32 = 0u; s < params.steps; s = s + 1u) {
      let stepOffset = vec2<i32>(round(dir * r));
      let dh = loadHeight(center + stepOffset, maxCoord) - h0;
      maxSlope = max(maxSlope, dh / (r * texel));
      r = r * 2.0;
    }
    occ = occ + maxSlope * inverseSqrt(1.0 + maxSlope * maxSlope);
  }
  let ao = clamp(1.0 - (occ / f32(HORIZON_DIRECTIONS)) * params.gain, 0.0, 1.0);
  textureStore(aoOut, vec2<i32>(gid.xy), vec4<f32>(ao, 0.0, 0.0, 1.0));
}
