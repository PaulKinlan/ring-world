// Colour-free WGSL material library for 3D models (`render-model-weathering`).
// Exports `modelSurface()` reading ONLY the 4-byte vertex mask word (`materialId`, `ao`,
// `edgeWear`, `spare`), world-space geometry, per-instance `tintSeed`, and the uniform
// `ModelMaterialUniforms` block — zero colour textures or baked vertex colours.

/** Default bind group index for `ModelMaterialUniforms` (`@group(1) @binding(0)`). */
export const DEFAULT_MODEL_MATERIAL_BIND_GROUP = 1;

/** Raw WGSL snippet defining `ModelMaterialUniforms`, `ModelSurface`, and `modelSurface()`. */
export const MODEL_MATERIAL_WGSL = /* wgsl */ `
struct ModelMaterialUniforms {
  // palette[i].rgb = linear base albedo from culturePalette(seed), .w = base metallic
  palette: array<vec4<f32>, 8>,
  // pbrMeta[i] = (baseRoughness, wearFactor, rustWeight, patinaWeight)
  pbrMeta: array<vec4<f32>, 8>,
  // (total, stains, rust, patina)
  weatherA: vec4<f32>,
  // (roughnessBoost, edgeWearScale, cultureSeedHash, accumStrength)
  weatherB: vec4<f32>,
  // (r, g, b, roughness) from render-surface-materials province set
  accumColor: vec4<f32>,
  // (thresholdMin, thresholdMax, kindCode [0=dust, 1=snow, 2=moss], accumConditionScale)
  accumParams: vec4<f32>,
  rustColor: vec4<f32>,
  patinaColor: vec4<f32>,
  stainColor: vec4<f32>,
};

@group(1) @binding(0) var<uniform> modelMat: ModelMaterialUniforms;

struct ModelSurface {
  albedo: vec3<f32>,
  roughness: f32,
  metallic: f32,
  ao: f32,
};

fn modelMatHash3(p: vec3<f32>) -> f32 {
  let d = dot(p, vec3<f32>(127.1, 311.7, 74.7));
  return fract(sin(d) * 43758.5453123);
}

fn modelMatNoise3(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);

  let n000 = modelMatHash3(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = modelMatHash3(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = modelMatHash3(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = modelMatHash3(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = modelMatHash3(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = modelMatHash3(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = modelMatHash3(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = modelMatHash3(i + vec3<f32>(1.0, 1.0, 1.0));

  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

fn unpackModelMaskWord(maskWord: u32) -> vec4<f32> {
  return vec4<f32>(
    f32(maskWord & 0xffu) / 255.0,
    f32((maskWord >> 8u) & 0xffu) / 255.0,
    f32((maskWord >> 16u) & 0xffu) / 255.0,
    f32((maskWord >> 24u) & 0xffu) / 255.0,
  );
}

// Evaluates colour-free PBR model material from:
//   - masks: unorm8x4 vertex attribute matching MODEL_VERTEX_LAYOUT @location(3)
//            (.x = materialId / 255, .y = ambientOcclusion, .z = edgeWear, .w = spare)
//   - worldPos: camera-relative or model-local metres for procedural weathering grain
//   - worldNormal: surface shading normal
//   - upDir: local ring-up direction (+h)
//   - tintSeed: per-instance variation scalar (0..1) from MODEL_INSTANCE_FIELD.tintSeed
fn modelSurface(
  masks: vec4<f32>,
  worldPos: vec3<f32>,
  worldNormal: vec3<f32>,
  upDir: vec3<f32>,
  tintSeed: f32,
) -> ModelSurface {
  let matId = min(u32(round(clamp(masks.x, 0.0, 1.0) * 255.0)), 7u);
  let ao = clamp(masks.y, 0.0, 1.0);
  let edgeWearRaw = clamp(masks.z, 0.0, 1.0);

  let pal = modelMat.palette[matId];
  let pbr = modelMat.pbrMeta[matId];

  // 1. Per-instance subtle value, warmth, and roughness shift from tintSeed + culture hash.
  let seedHash = modelMat.weatherB.z;
  let t0 = fract(sin(tintSeed * 91.345 + seedHash * 17.13) * 47453.5453);
  let t1 = fract(sin(tintSeed * 157.89 + seedHash * 43.71) * 29712.1507);
  let t2 = fract(sin(tintSeed * 241.17 + seedHash * 61.37) * 61351.2913);
  let valShift = 1.0 + (t0 - 0.5) * 0.16;
  let warmShift = (t1 - 0.5) * 0.12;

  var albedo = clamp(
    pal.rgb * vec3<f32>(valShift + warmShift, valShift, valShift - warmShift),
    vec3<f32>(0.0),
    vec3<f32>(1.0),
  );
  var metallic = pal.w;
  var roughness = clamp(pbr.x + (t2 - 0.5) * 0.08, 0.06, 0.98);

  // 2. Colour-free 3D spatial micro-variation (zero textures).
  let macroN = modelMatNoise3(worldPos * 0.65);
  let detailN = modelMatNoise3(worldPos * 2.4 + vec3<f32>(13.1, -7.4, 5.7));
  let fbm = macroN * 0.65 + detailN * 0.35;
  let streakN = modelMatNoise3(vec3<f32>(worldPos.x * 1.9 + 3.2, worldPos.y * 1.9 - 1.7, worldPos.z * 0.45));

  let nLen = length(worldNormal);
  let uLen = length(upDir);
  let n = select(vec3<f32>(0.0, 0.0, 1.0), worldNormal / nLen, nLen > 1e-5);
  let upVec = select(vec3<f32>(0.0, 0.0, 1.0), upDir / uLen, uLen > 1e-5);
  let upDot = clamp(dot(n, upVec), -1.0, 1.0);
  let cavity = 1.0 - ao;

  // 3. Edge wear: brightens bare alloy on metals or scuffs chalky edges on masonry/ceramic.
  let wear = clamp(edgeWearRaw * modelMat.weatherB.y * (0.75 + 0.5 * detailN), 0.0, 1.0);
  if (metallic > 0.4) {
    let bareMetal = clamp(albedo * 1.28 + vec3<f32>(0.08), vec3<f32>(0.0), vec3<f32>(1.0));
    albedo = mix(albedo, bareMetal, wear * pbr.y * 0.7);
    roughness = mix(roughness, max(0.14, roughness * 0.65), wear * 0.55);
    metallic = clamp(metallic + wear * 0.12, 0.0, 1.0);
  } else {
    let scuffed = clamp(albedo * 1.18 + vec3<f32>(0.06, 0.06, 0.05), vec3<f32>(0.0), vec3<f32>(1.0));
    albedo = mix(albedo, scuffed, wear * pbr.y * 0.55);
    roughness = clamp(roughness + wear * 0.12, 0.06, 0.98);
  }

  // 4. Weathering by ring condition (none -> stains -> rust & patina -> heavy).
  let stainMask = clamp(
    modelMat.weatherA.y * (0.35 + 0.65 * cavity) * (0.55 + 0.45 * streakN) * (1.0 - 0.35 * max(0.0, upDot)),
    0.0,
    1.0,
  );
  albedo = mix(albedo, modelMat.stainColor.rgb, stainMask * 0.62);
  roughness = clamp(roughness + stainMask * 0.14, 0.06, 0.98);

  let rustMask = clamp(
    modelMat.weatherA.z * pbr.z * smoothstep(0.28, 0.78, fbm + cavity * 0.32 + edgeWearRaw * 0.25),
    0.0,
    1.0,
  );
  albedo = mix(albedo, modelMat.rustColor.rgb, rustMask * 0.85);
  roughness = mix(roughness, modelMat.rustColor.w, rustMask * 0.75);
  metallic = mix(metallic, 0.04, rustMask * 0.9);

  let patinaMask = clamp(
    modelMat.weatherA.w * pbr.w * smoothstep(0.32, 0.82, detailN * 0.5 + macroN * 0.5 + max(0.0, upDot) * 0.22),
    0.0,
    1.0,
  );
  albedo = mix(albedo, modelMat.patinaColor.rgb, patinaMask * 0.68);
  roughness = mix(roughness, modelMat.patinaColor.w, patinaMask * 0.65);
  metallic = mix(metallic, 0.08, patinaMask * 0.7);

  roughness = clamp(roughness + modelMat.weatherB.x * (0.65 + 0.35 * fbm), 0.06, 0.98);

  // 5. Province dust, snow, or moss accumulation on upward-facing surfaces.
  let upSlope = smoothstep(modelMat.accumParams.x, modelMat.accumParams.y, upDot);
  let accumClump = 0.62 + 0.38 * smoothstep(0.18, 0.78, fbm + cavity * 0.28);
  let accumMask = clamp(
    upSlope * modelMat.weatherB.w * modelMat.accumParams.w * accumClump,
    0.0,
    1.0,
  );
  albedo = mix(albedo, modelMat.accumColor.rgb, accumMask);
  roughness = mix(roughness, modelMat.accumColor.w, accumMask);
  metallic = mix(metallic, 0.0, accumMask);

  // 6. Ambient occlusion cavity shading (preserving raw ao on output for indirect terms).
  let cavityShade = 0.58 + 0.42 * ao;
  albedo = albedo * cavityShade;

  return ModelSurface(albedo, roughness, metallic, ao);
}

// Convenience wrapper accepting a packed little-endian u32 mask word.
fn modelSurfaceWord(
  maskWord: u32,
  worldPos: vec3<f32>,
  worldNormal: vec3<f32>,
  upDir: vec3<f32>,
  tintSeed: f32,
) -> ModelSurface {
  return modelSurface(unpackModelMaskWord(maskWord), worldPos, worldNormal, upDir, tintSeed);
}
`;

const DEFAULT_GROUP_RE = /@group\(1\)\s+@binding\(/g;

/**
 * Returns `MODEL_MATERIAL_WGSL` with its uniform buffer bound at `@group(group)` (`0..3`),
 * avoiding collisions across both `render-model-pass` and standalone test harnesses.
 */
export function modelMaterialWgsl(group: number = DEFAULT_MODEL_MATERIAL_BIND_GROUP): string {
  if (!Number.isInteger(group) || group < 0 || group > 3) {
    throw new RangeError(`modelMaterialWgsl: group must be an integer in 0..3, got ${group}`);
  }
  if (group === DEFAULT_MODEL_MATERIAL_BIND_GROUP) return MODEL_MATERIAL_WGSL;
  return MODEL_MATERIAL_WGSL.replace(DEFAULT_GROUP_RE, `@group(${group}) @binding(`);
}
