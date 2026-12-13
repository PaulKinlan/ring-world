// Compute baker for the amortized 4-level toroidal terrain material clipmap (#5376, #5374).
// Pure core WebGPU WGSL (zero optional extensions). Writes sRGB-encoded linear albedo + roughness
// (`rgba8unorm` channel 0) and octahedral normal + cavity + material flags (`rgba8unorm` channel 1).

struct ClipmapBakeBlock {
  // x: worldOriginS (m), y: worldOriginU (m), z: texelM (m), w: level (f32)
  worldOriginAndStep: vec4<f32>,
  // x: dstX (texels), y: dstY (texels), z: arrayLayer, w: reserved
  dstAndMeta: vec4<u32>,
};

struct ClipmapBakeParams {
  // x: waterLevelM, y: circumferenceM (0 = unbounded plane), z: blockCount, w: seed
  worldMeta: vec4<f32>,
  blocks: array<ClipmapBakeBlock, 16>,
};

@group(0) @binding(0) var<uniform> bake: ClipmapBakeParams;
@group(0) @binding(1) var albedoRoughnessDst: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var normalFlagsDst: texture_storage_2d_array<rgba8unorm, write>;

fn cmLinearToSrgb(c: vec3<f32>) -> vec3<f32> {
  let x = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = x * 12.92;
  let hi = 1.055 * pow(max(x, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
  return select(hi, lo, x <= vec3<f32>(0.0031308));
}

fn cmOctEncode(nIn: vec3<f32>) -> vec2<f32> {
  let l1 = abs(nIn.x) + abs(nIn.y) + abs(nIn.z);
  let n = nIn / max(l1, 1e-6);
  var p = n.xy;
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sy = select(-1.0, 1.0, p.y >= 0.0);
    p = (vec2<f32>(1.0) - abs(p.yx)) * vec2<f32>(sx, sy);
  }
  return clamp(p * 0.5 + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
}

fn cmEvalTerrain(sIn: f32, u: f32, seed: f32, circumM: f32) -> vec4<f32> {
  // Smooth ring-periodic terrain field: x=heightM, y=dHdS, z=dHdU, w=moisture [0, 1].
  var s = sIn;
  if (circumM > 1.0) {
    s = sIn - circumM * floor(sIn / circumM);
  }
  let p = seed * 0.37;
  let k0s = 0.031;
  let k0u = 0.027;
  let k1s = 0.11;
  let k1u = 0.095;
  let k2s = 0.38;
  let k2u = 0.34;

  let a0 = s * k0s + u * k0u + p;
  let b0 = s * 0.019 - u * 0.024 + p * 0.7;
  let a1 = s * k1s - u * k1u + p * 1.3;
  let a2 = s * k2s + u * k2u + p * 2.1;

  let h = 24.0 + 18.0 * sin(a0) * cos(b0) + 5.5 * sin(a1) + 1.2 * cos(a2);
  let dhds =
    18.0 * (k0s * cos(a0) * cos(b0) - 0.019 * sin(a0) * sin(b0)) +
    5.5 * k1s * cos(a1) -
    1.2 * k2s * sin(a2);
  let dhdu =
    18.0 * (-k0u * sin(a0) * cos(b0) + 0.024 * sin(a0) * sin(b0)) -
    5.5 * k1u * cos(a1) -
    1.2 * k2u * sin(a2);
  let moist = clamp(0.5 + 0.35 * sin(s * 0.043 + p) + 0.15 * cos(u * 0.051), 0.0, 1.0);
  return vec4<f32>(h, dhds, dhdu, moist);
}

@compute @workgroup_size(8, 8, 1)
fn cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  let blockIdx = gid.z;
  if (blockIdx >= u32(bake.worldMeta.z) || gid.x >= 64u || gid.y >= 64u) {
    return;
  }
  let blk = bake.blocks[blockIdx];
  let texelM = blk.worldOriginAndStep.z;
  let worldS = blk.worldOriginAndStep.x + (f32(gid.x) + 0.5) * texelM;
  let worldU = blk.worldOriginAndStep.y + (f32(gid.y) + 0.5) * texelM;

  let sample = cmEvalTerrain(worldS, worldU, bake.worldMeta.w, bake.worldMeta.y);
  let h = sample.x;
  let grad = sample.yz;
  let moist = sample.w;
  let waterLevel = bake.worldMeta.x;
  let slope = length(grad);

  // Classify terrain surface matching Arcward material palette (water/sand/grass/rock/snow).
  var albedo = vec3<f32>(0.11, 0.24, 0.08);
  var roughness: f32 = 0.88;
  var matFlag: f32 = 2.0 / 255.0; // grass

  let rockBlend = smoothstep(0.45, 1.05, slope);
  let snowBlend = smoothstep(32.0, 44.0, h) * (1.0 - smoothstep(0.95, 1.55, slope));
  let sandCol = vec3<f32>(0.54, 0.45, 0.30);
  let grassCol = mix(vec3<f32>(0.14, 0.23, 0.07), vec3<f32>(0.08, 0.22, 0.09), moist);
  let rockCol = vec3<f32>(0.22, 0.20, 0.19);
  let snowCol = vec3<f32>(0.84, 0.87, 0.91);

  if (h <= waterLevel + 0.02) {
    albedo = vec3<f32>(0.02, 0.08, 0.10);
    roughness = 0.05;
    matFlag = 0.0;
  } else {
    let shoreT = smoothstep(waterLevel + 0.02, waterLevel + 2.4, h);
    albedo = mix(sandCol, grassCol, shoreT);
    roughness = mix(0.90, 0.86, shoreT);
    matFlag = select(2.0 / 255.0, 1.0 / 255.0, shoreT < 0.5);

    albedo = mix(albedo, rockCol, rockBlend);
    roughness = mix(roughness, 0.78, rockBlend);
    if (rockBlend > 0.5) {
      matFlag = 3.0 / 255.0;
    }

    albedo = mix(albedo, snowCol, snowBlend);
    roughness = mix(roughness, 0.65, snowBlend);
    if (snowBlend > 0.5) {
      matFlag = 4.0 / 255.0;
    }
  }

  let nrm = normalize(vec3<f32>(-grad.x, -grad.y, 1.0));
  let oct = cmOctEncode(nrm);
  let cavity = clamp(1.0 - slope * 0.35, 0.25, 1.0);
  let dstCoord = vec2<i32>(i32(blk.dstAndMeta.x + gid.x), i32(blk.dstAndMeta.y + gid.y));
  let layer = i32(blk.dstAndMeta.z);

  textureStore(albedoRoughnessDst, dstCoord, layer, vec4<f32>(cmLinearToSrgb(albedo), roughness));
  textureStore(normalFlagsDst, dstCoord, layer, vec4<f32>(oct.x, oct.y, cavity, matFlag));
}
