// Reusable toroidal clipmap sampler helper (#5376, #5374).
// Uses unwrapped world derivatives (`dpdx(worldSU) * invSpanM`) passed to `textureSampleGrad`
// across `fract(uv)` so hardware filtering never sees wrap seams at `[0, 1)` boundaries.

struct ClipmapSampleInfo {
  // Per-level x: centerS (m), y: centerU (m), z: invSpanM (1/m), w: halfExtentM (m)
  levels: array<vec4<f32>, 4>,
  // x: fadeStart [0.80], y: fadeEnd [0.95], z: activeLevelCount (4), w: reserved
  control: vec4<f32>,
};

struct ClipmapSampleResult {
  albedo: vec3<f32>,
  roughness: f32,
  normal: vec3<f32>,
  cavity: f32,
  matFlags: f32,
  levelUsed: f32,
};

fn cmSrgbToLinear(srgb: vec3<f32>) -> vec3<f32> {
  let c = clamp(srgb, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = c * (1.0 / 12.92);
  let hi = pow(max((c + vec3<f32>(0.055)) * (1.0 / 1.055), vec3<f32>(0.0)), vec3<f32>(2.4));
  return select(hi, lo, c <= vec3<f32>(0.04045));
}

fn cmOctDecode(encoded: vec2<f32>) -> vec3<f32> {
  let f = encoded * 2.0 - vec2<f32>(1.0);
  var n = vec3<f32>(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, n.x >= 0.0);
    let sy = select(-1.0, 1.0, n.y >= 0.0);
    let folded = (vec2<f32>(1.0) - abs(n.yx)) * vec2<f32>(sx, sy);
    n.x = folded.x;
    n.y = folded.y;
  }
  return normalize(n);
}

fn cmSampleLevelGrad(
  worldSU: vec2<f32>,
  gradX: vec2<f32>,
  gradY: vec2<f32>,
  invSpanM: f32,
  layer: i32,
  albedoTex: texture_2d_array<f32>,
  normalFlagsTex: texture_2d_array<f32>,
  samp: sampler,
) -> ClipmapSampleResult {
  let uv = fract(worldSU * invSpanM);
  let dx = gradX * invSpanM;
  let dy = gradY * invSpanM;
  let albRough = textureSampleGrad(albedoTex, samp, uv, layer, dx, dy);
  let normFlags = textureSampleGrad(normalFlagsTex, samp, uv, layer, dx, dy);
  var res: ClipmapSampleResult;
  res.albedo = cmSrgbToLinear(albRough.rgb);
  res.roughness = albRough.a;
  res.normal = cmOctDecode(normFlags.rg);
  res.cavity = normFlags.b;
  res.matFlags = normFlags.a;
  res.levelUsed = f32(layer);
  return res;
}

fn sampleTerrainClipmap(
  worldSU: vec2<f32>,
  albedoTex: texture_2d_array<f32>,
  normalFlagsTex: texture_2d_array<f32>,
  samp: sampler,
  info: ClipmapSampleInfo,
) -> ClipmapSampleResult {
  // Compute continuous world derivatives in uniform control flow before level selection.
  let gradX = dpdx(worldSU);
  let gradY = dpdy(worldSU);
  let fadeStart = info.control.x;
  let fadeEnd = max(info.control.y, fadeStart + 1e-4);
  let maxLevel = min(3u, u32(max(1.0, info.control.z)) - 1u);

  var chosenLevel = maxLevel;
  var blendT: f32 = 0.0;
  for (var l: u32 = 0u; l < 4u; l = l + 1u) {
    let lv = info.levels[l];
    let delta = abs(worldSU - lv.xy);
    let normDist = max(delta.x, delta.y) / max(lv.w, 1e-4);
    if (normDist < fadeEnd || l >= maxLevel) {
      chosenLevel = l;
      if (l < maxLevel) {
        blendT = smoothstep(fadeStart, fadeEnd, normDist);
      }
      break;
    }
  }

  let primaryInfo = info.levels[chosenLevel];
  var out = cmSampleLevelGrad(
    worldSU,
    gradX,
    gradY,
    primaryInfo.z,
    i32(chosenLevel),
    albedoTex,
    normalFlagsTex,
    samp,
  );

  if (blendT > 1e-4 && chosenLevel < maxLevel) {
    let nextLevel = chosenLevel + 1u;
    let nextInfo = info.levels[nextLevel];
    let coarse = cmSampleLevelGrad(
      worldSU,
      gradX,
      gradY,
      nextInfo.z,
      i32(nextLevel),
      albedoTex,
      normalFlagsTex,
      samp,
    );
    out.albedo = mix(out.albedo, coarse.albedo, blendT);
    out.roughness = mix(out.roughness, coarse.roughness, blendT);
    out.normal = normalize(mix(out.normal, coarse.normal, blendT));
    out.cavity = mix(out.cavity, coarse.cavity, blendT);
    out.levelUsed = f32(chosenLevel) + blendT;
  }

  return out;
}
