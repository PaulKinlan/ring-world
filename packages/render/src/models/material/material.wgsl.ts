// `modelSurface()`: the colour-free model material. Reads no colour texture and no baked
// colour: base colour comes from the culture palette by material id, then edge wear, ambient
// occlusion, weathering by ring condition, province dust and snow, moss or drift on upward
// faces, varied per instance by the tint seed. It returns surface properties only; the pass
// lights them with the shared light model (34), so there is no private light here.

export interface ModelMaterialWgslOptions {
  /** Compile colour/weathering/noise math in hardware `f16` (`shader-f16`). Default: `false`. */
  useF16?: boolean;
  /**
   * Emit a top-level `enable f16;` directive when `useF16` is true.
   * Defaults to `useF16`; callers that already emit `enable f16;` at module line 1 pass `false`.
   */
  emitEnableDirective?: boolean;
}

function modelMaterialPrecisionHeader(useF16: boolean, emitEnable: boolean): string {
  if (useF16) {
    return `${emitEnable ? 'enable f16;\n' : ''}alias mmf16 = f16;\nalias mmvec2 = vec2<f16>;\nalias mmvec3 = vec3<f16>;\nalias mmvec4 = vec4<f16>;`;
  }
  return 'alias mmf16 = f32;\nalias mmvec2 = vec2<f32>;\nalias mmvec3 = vec3<f32>;\nalias mmvec4 = vec4<f32>;';
}

const MODEL_MATERIAL_HELPERS_BODY_WGSL = /* wgsl */ `
fn mmPcg3(v0: vec3<u32>) -> vec3<u32> {
  var v = v0 * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v = v ^ (v >> vec3<u32>(16u));
  v.x += v.y * v.z;
  return v;
}

fn mmHash3(p: vec3<i32>) -> f32 {
  return f32(mmPcg3(bitcast<vec3<u32>>(p)).x) * (1.0 / 4294967296.0);
}

// Value noise in [0, 1]. Lattice coordinates stay f32; Hermite & trilinear mix run in mmf16/mmvec4.
fn mmNoise(p: vec3<f32>) -> mmf16 {
  let i = vec3<i32>(floor(p));
  let f = mmvec3(fract(p));
  let u = f * f * (mmvec3(mmf16(3.0)) - mmf16(2.0) * f);
  let n000 = mmf16(mmHash3(i));
  let n100 = mmf16(mmHash3(i + vec3<i32>(1, 0, 0)));
  let n010 = mmf16(mmHash3(i + vec3<i32>(0, 1, 0)));
  let n110 = mmf16(mmHash3(i + vec3<i32>(1, 1, 0)));
  let n001 = mmf16(mmHash3(i + vec3<i32>(0, 0, 1)));
  let n101 = mmf16(mmHash3(i + vec3<i32>(1, 0, 1)));
  let n011 = mmf16(mmHash3(i + vec3<i32>(0, 1, 1)));
  let n111 = mmf16(mmHash3(i + vec3<i32>(1, 1, 1)));
  let x = mix(mmvec4(n000, n010, n001, n011), mmvec4(n100, n110, n101, n111), u.x);
  let y = mix(x.xz, x.yw, u.y);
  return mix(y.x, y.y, u.z);
}

fn mmFbm(p: vec3<f32>) -> mmf16 {
  return mmNoise(p) * mmf16(0.5333)
    + mmNoise(p * 2.03 + 17.1) * mmf16(0.2667)
    + mmNoise(p * 4.01 + 41.7) * mmf16(0.2);
}

// Early-exit 3-octave FBM for smoothstep(lo, hi, ...): skips upper octaves once the
// remaining octave weight (0.4667 or 0.2) cannot cross [lo, hi].
fn mmFbmBand(p: vec3<f32>, lo: mmf16, hi: mmf16) -> mmf16 {
  var res = mmNoise(p) * mmf16(0.5333);
  if (res + mmf16(0.4667) > lo && res < hi) {
    res += mmNoise(p * 2.03 + 17.1) * mmf16(0.2667);
    if (res + mmf16(0.2) > lo && res < hi) {
      res += mmNoise(p * 4.01 + 41.7) * mmf16(0.2);
    }
  }
  return res;
}

// Mirrors weatherStages() in weathering.ts: (stain, rust, heavy).
fn modelWeatherStages(amount: mmf16) -> mmvec3 {
  let a = clamp(amount, mmf16(0.0), mmf16(1.0));
  return mmvec3(
    smoothstep(mmf16(0.0), mmf16(0.35), a),
    smoothstep(mmf16(0.25), mmf16(0.7), a),
    smoothstep(mmf16(0.7), mmf16(1.0), a),
  );
}

// Mirrors accumulation() in province.ts. ramp = (start, full, peak, kind).
fn modelAccumulation(ramp: vec4<f32>, upFacing: mmf16) -> mmf16 {
  let peak = mmf16(clamp(select(0.0, ramp.z, ramp.z >= 0.0 && ramp.z <= 1.0), 0.0, 1.0));
  if (peak <= mmf16(0.0)) { return mmf16(0.0); }
  return smoothstep(mmf16(ramp.x), mmf16(ramp.y), upFacing) * peak;
}

fn mmLuma(c: mmvec3) -> mmf16 {
  return dot(c, mmvec3(mmf16(0.2126), mmf16(0.7152), mmf16(0.0722)));
}

// The palette role of local material id localId under a model's role word (names.ts).
fn modelMaterialRole(localId: u32, roles: u32) -> u32 {
  let id = min(localId, 7u);
  return min(((roles >> (id * 4u)) & 0xfu) ^ id, 7u);
}

// Micro-cavity AO contrast: deepens recessed crevices while keeping raised bevel edges crisp.
fn mmCavityAo(ao: mmf16, edge: mmf16) -> mmf16 {
  let cavity = ao * mix(mmf16(0.68), mmf16(1.0), ao);
  return clamp(cavity + edge * mmf16(0.06) * ao, mmf16(0.0), mmf16(1.0));
}

// Ordered finite [0, 1] guard (Metal 3 -ffast-math safe; avoids x == x).
fn mmSafeUnit(v: f32) -> mmf16 {
  let finite = v >= -1e6 && v <= 1e6;
  return mmf16(clamp(select(0.0, v, finite), 0.0, 1.0));
}

fn mmSafeRgb(v: vec3<f32>) -> mmvec3 {
  let finite = (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(64.0));
  return mmvec3(select(vec3<f32>(0.0), v, finite));
}

struct ModelSurfaceInput {
  // Model-space position in metres (+y up): stains and blotches stay put on the model.
  objPos: vec3<f32>,
  // Unit normal and the ring's local up (+h) in the same space, for cover on upward faces.
  normal: vec3<f32>,
  up: vec3<f32>,
  // The vertex masks as unorm8x4 reads them: (materialId / 255, ambient occlusion, edge wear, spare).
  masks: vec4<f32>,
  // 0..1 per instance (MODEL_INSTANCE_FIELD.tintSeed).
  tintSeed: f32,
  // This model's material map (names.ts): nibble i = role XOR i. 0 = local id is the role.
  roles: u32,
}

struct ModelSurface {
  albedo: vec3<f32>, // linear RGB
  roughness: f32,
  metallic: f32,
  occlusion: f32, // scales the ambient (sky and bounce) term only
}

struct ModelWearState {
  roughness: mmf16,
  wear: mmf16,
  streak: mmf16,
  crevice: mmf16,
  rustMask: mmf16,
  heavyMask: mmf16,
  dustW: mmf16,
  cover: mmf16,
  coverN: mmf16,
  microN: mmf16,
  stonePatina: mmf16,
}
`;

/**
 * Helper functions with no bindings: hashing, value noise and the pure mirrors of
 * `weatherStages` and `accumulation`. Safe to compose more than once (composeWgsl dedupes).
 */
export const MODEL_MATERIAL_HELPERS_WGSL = `${modelMaterialPrecisionHeader(false, false)}\n${MODEL_MATERIAL_HELPERS_BODY_WGSL}`;

/** The uniform block, `modelSurface()`, and `modelRoughness()`, bound at `@group(group) @binding(binding)`. */
export function modelMaterialWgsl(
  group: number,
  binding = 0,
  options?: ModelMaterialWgslOptions,
): string {
  const useF16 = options?.useF16 ?? false;
  const emitEnable = options?.emitEnableDirective ?? useF16;
  return /* wgsl */ `
${modelMaterialPrecisionHeader(useF16, emitEnable)}
${MODEL_MATERIAL_HELPERS_BODY_WGSL}

override MM_HAS_STAIN: bool = true;
override MM_HAS_RUST: bool = true;
override MM_HAS_HEAVY: bool = true;
override MM_HAS_DUST: bool = true;
override MM_HAS_COVER: bool = true;

struct ModelMaterial {
  palette: array<vec4<f32>, 8>, // rgb linear, roughness
  metallic: array<vec4<f32>, 2>, // one per material id
  weather: vec4<f32>, // amount, pristine edge wear, -, -
  dust: vec4<f32>, // rgb, amount
  cover: vec4<f32>, // rgb, roughness
  coverRamp: vec4<f32>, // start, full, peak, kind (0 none, 1 snow, 2 moss, 3 drift)
}

@group(${group}) @binding(${binding}) var<uniform> modelMaterial: ModelMaterial;

fn modelWearState(
  p: vec3<f32>,
  upFacing: mmf16,
  ao: mmf16,
  edge: mmf16,
  roleId: u32,
  baseRough: mmf16,
  amount: mmf16,
) -> ModelWearState {
  let isGlass = roleId == 7u;
  let isMetal = roleId == 3u;
  let isTrim = roleId == 4u;
  let isStone = roleId == 5u;
  let st = modelWeatherStages(amount);
  var rough = baseRough;

  // 0. Per-role close-up tactile micro-finish (zero extra passes; evaluated strictly by role).
  var microN = mmf16(0.5);
  var stonePatina = mmf16(0.0);
  if (isMetal || isTrim) {
    // Directional brushed-metal & anodized-trim micro-roughness variation.
    microN = mmNoise(vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0));
    if (isMetal) {
      rough = clamp(rough + (microN - mmf16(0.5)) * mmf16(0.14), mmf16(0.12), mmf16(0.85));
    } else {
      rough = clamp(mix(rough, mmf16(0.36), edge * mmf16(0.65)) + (microN - mmf16(0.5)) * mmf16(0.10), mmf16(0.20), mmf16(0.92));
    }
  } else if (isStone) {
    // High-frequency carved mineral grain and upward-facing patina/moss-dust accumulation.
    microN = mmNoise(p * 18.0 + vec3<f32>(3.7, 1.9, 7.1));
    stonePatina = smoothstep(mmf16(0.35), mmf16(0.88), upFacing + (microN - mmf16(0.5)) * mmf16(0.22))
      * (mmf16(0.14) + mmf16(0.28) * amount) * (mmf16(0.65) + mmf16(0.35) * (mmf16(1.0) - ao));
    rough = clamp(mix(rough + (mmf16(0.5) - microN) * mmf16(0.14), mmf16(0.94), stonePatina), mmf16(0.52), mmf16(1.0));
  }

  // Each noise below is evaluated only when the factor that scales its mask can be non-zero.
  // When it is zero the mask is 0 for any noise value and mix(a, b, 0.0) == a, so the
  // skipped noise (left at 0.0) cannot change the result.

  // 1. Edge wear: the finish rubs off edges and shows bare undercoat metal.
  let edgeWearBase = mmSafeUnit(modelMaterial.weather.y);
  let edgeStrength = edgeWearBase + (mmf16(1.0) - edgeWearBase) * amount;
  // smoothstep(0.35, ...) is 0 for edge * (0.6 + 0.8 * edgeN) <= 0.35, and edgeN <= 1, so edge <= 0.24 never wears.
  var edgeN = mmf16(0.0);
  if (!isGlass && edgeStrength != mmf16(0.0) && edge > mmf16(0.24)) {
    edgeN = mmNoise(p * 6.0);
  }
  let wear = select(smoothstep(mmf16(0.35), mmf16(0.85), edge * (mmf16(0.6) + mmf16(0.8) * edgeN)) * edgeStrength, mmf16(0.0), isGlass);
  rough = mix(rough, mmf16(0.32), wear);

  // 2. Stains: run-off streaks stretched down the model, grime gathering in crevices.
  var streakN = mmf16(0.0);
  if (MM_HAS_STAIN) {
    if (st.x > mmf16(0.0)) {
      streakN = mmFbmBand(vec3<f32>(p.x * 3.1, p.y * 0.35, p.z * 3.1), mmf16(0.478), mmf16(0.782));
    }
  }
  let streak = smoothstep(mmf16(0.48), mmf16(0.78), streakN) * st.x;
  let crevice = (mmf16(1.0) - ao) * st.x;
  rough = min(rough + mmf16(0.18) * streak + mmf16(0.1) * crevice, mmf16(1.0));

  // 3. Rust and patina: iron rusts, copper alloys turn green, paint fades chalky.
  let rustBias = mmf16(0.3) * (mmf16(1.0) - ao) + mmf16(0.15) * edge;
  let rustLo = mmf16(0.82) - mmf16(0.42) * st.y;
  let rustHi = mmf16(0.95) - mmf16(0.3) * st.y;
  var rustFbm = mmf16(0.0);
  if (MM_HAS_RUST) {
    if (st.y > mmf16(0.0)) {
      rustFbm = mmFbmBand(p * 2.3 + 5.0, rustLo - rustBias - mmf16(0.002), rustHi - rustBias + mmf16(0.002));
    }
  }
  let rustN = rustFbm + rustBias;
  let rustMask = smoothstep(rustLo, rustHi, rustN) * st.y;
  rough = mix(rough, mmf16(0.88), rustMask);

  // 4. Heavy: large blotches where the finish has failed and dirt is caked on.
  var heavyN = mmf16(0.0);
  if (MM_HAS_HEAVY) {
    if (st.z > mmf16(0.0)) {
      heavyN = mmFbmBand(p * 0.7 + 3.3, mmf16(0.378), mmf16(0.622));
    }
  }
  let heavyMask = smoothstep(mmf16(0.38), mmf16(0.62), heavyN) * st.z;
  rough = mix(rough, mmf16(0.95), heavyMask);

  // 5. Province dust: everywhere a little, mostly in crevices and on upward faces.
  let dustFacing = mmf16(0.45) * (mmf16(1.0) - ao) + mmf16(0.55) * max(upFacing, mmf16(0.0));
  var dustN = mmf16(0.0);
  if (MM_HAS_DUST) {
    if (modelMaterial.dust.w != 0.0 && dustFacing > mmf16(0.0)) {
      dustN = mmNoise(p * 4.0 + 9.0);
    }
  }
  let dustW = mmSafeUnit(modelMaterial.dust.w) * (mmf16(0.2) + mmf16(0.8) * amount)
    * clamp(dustFacing, mmf16(0.0), mmf16(1.0)) * (mmf16(0.55) + mmf16(0.45) * dustN);
  rough = mix(rough, mmf16(0.92), dustW);

  // 6. Cover on upward faces: snow, moss (grows with age, likes shade) or drifted sand.
  let kind = u32(round(modelMaterial.coverRamp.w));
  // modelAccumulation returns 0 when peak (coverRamp.z) <= 0, or when ramp.x <= ramp.y and
  // upFacing + (coverN - 0.5) * 0.35 <= ramp.x (coverN in [0, 1] -> perturbation <= 0.175).
  var coverN = mmf16(0.0);
  let upFacingF32 = f32(upFacing);
  if (MM_HAS_COVER) {
    if (modelMaterial.coverRamp.z > 0.0
      && (modelMaterial.coverRamp.x > modelMaterial.coverRamp.y || upFacingF32 + 0.176 > modelMaterial.coverRamp.x)) {
      let accLo = mmf16(clamp(select(
        -1.0,
        0.5 + (modelMaterial.coverRamp.x - upFacingF32) * (1.0 / 0.35) - 0.002,
        modelMaterial.coverRamp.x <= modelMaterial.coverRamp.y,
      ), -1.0, 2.0));
      coverN = mmFbmBand(p * 1.7 + 21.0, accLo, mmf16(1.1));
    }
  }
  var c = modelAccumulation(modelMaterial.coverRamp, upFacing + (coverN - mmf16(0.5)) * mmf16(0.35));
  if (kind == 2u) {
    c *= (mmf16(0.15) + mmf16(0.85) * amount) * (mmf16(0.55) + mmf16(0.45) * (mmf16(1.0) - ao));
  }
  c = clamp(c * smoothstep(mmf16(0.2), mmf16(0.55), coverN + mmf16(0.25)), mmf16(0.0), mmf16(1.0));
  rough = mix(rough, mmSafeUnit(modelMaterial.cover.w), c);

  var w: ModelWearState;
  w.roughness = clamp(rough, mmf16(0.04), mmf16(1.0));
  w.wear = wear;
  w.streak = streak;
  w.crevice = crevice;
  w.rustMask = rustMask;
  w.heavyMask = heavyMask;
  w.dustW = dustW;
  w.cover = c;
  w.coverN = coverN;
  w.microN = microN;
  w.stonePatina = stonePatina;
  return w;
}

fn modelRoughness(i: ModelSurfaceInput) -> f32 {
  let id = modelMaterialRole(u32(round(i.masks.x * 255.0)), i.roles);
  let ao = mmSafeUnit(i.masks.y);
  let edge = mmSafeUnit(i.masks.z);
  let seed = fract(i.tintSeed);
  let p = i.objPos + vec3<f32>(seed * 37.0, seed * 11.0, seed * 23.0);
  let amount = mmf16(clamp(modelMaterial.weather.x + (seed - 0.5) * 0.16 * step(0.001, modelMaterial.weather.x), 0.0, 1.0));
  let upFacing = mmf16(clamp(dot(i.normal, i.up), -1.0, 1.0));
  return f32(modelWearState(p, upFacing, ao, edge, id, mmSafeUnit(modelMaterial.palette[id].w), amount).roughness);
}

// Single-pass in-place surface evaluation consuming pre-hoisted per-instance tint drift
// jitMul (avoids the 11-float ModelWearState live-register struct on the lit fragment path).
fn modelSurfaceCore(i: ModelSurfaceInput, jitMul: mmvec3) -> ModelSurface {
  let id = modelMaterialRole(u32(round(i.masks.x * 255.0)), i.roles);
  let ao = mmSafeUnit(i.masks.y);
  let edge = mmSafeUnit(i.masks.z);
  let seed = fract(i.tintSeed);
  let isGlass = id == 7u;

  var albedo = mmSafeRgb(modelMaterial.palette[id].rgb) * jitMul;
  var rough = mmSafeUnit(modelMaterial.palette[id].w);
  var metal = mmSafeUnit(modelMaterial.metallic[id / 4u][id % 4u]);
  let undercoat = mmSafeRgb(modelMaterial.palette[3].rgb);
  let p = i.objPos + vec3<f32>(seed * 37.0, seed * 11.0, seed * 23.0);

  // Ring condition, jittered a little per instance so a street of ruins is not uniform.
  let amount = mmf16(clamp(modelMaterial.weather.x + (seed - 0.5) * 0.16 * step(0.001, modelMaterial.weather.x), 0.0, 1.0));
  let st = modelWeatherStages(amount);
  let upFacingF32 = clamp(dot(i.normal, i.up), -1.0, 1.0);
  let upFacing = mmf16(upFacingF32);
  let dustRgb = mmSafeRgb(modelMaterial.dust.rgb);
  let coverRgb = mmSafeRgb(modelMaterial.cover.rgb);

  // 0. Per-role close-up tactile micro-finish, brushed luster, bevels, and stone grain/patina.
  if (id == 3u) {
    let microN = mmNoise(vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0));
    rough = clamp(rough + (microN - mmf16(0.5)) * mmf16(0.14), mmf16(0.12), mmf16(0.85));
    albedo = albedo * (mmf16(0.94) + mmf16(0.12) * microN);
  } else if (id == 4u) {
    let microN = mmNoise(vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0));
    rough = clamp(mix(rough, mmf16(0.36), edge * mmf16(0.65)) + (microN - mmf16(0.5)) * mmf16(0.10), mmf16(0.20), mmf16(0.92));
    albedo = albedo * (mmf16(0.96) + mmf16(0.08) * microN + mmf16(0.08) * edge);
  } else if (id == 5u) {
    let microN = mmNoise(p * 18.0 + vec3<f32>(3.7, 1.9, 7.1));
    let stonePatina = smoothstep(mmf16(0.35), mmf16(0.88), upFacing + (microN - mmf16(0.5)) * mmf16(0.22))
      * (mmf16(0.14) + mmf16(0.28) * amount) * (mmf16(0.65) + mmf16(0.35) * (mmf16(1.0) - ao));
    rough = clamp(mix(rough + (mmf16(0.5) - microN) * mmf16(0.14), mmf16(0.94), stonePatina), mmf16(0.52), mmf16(1.0));
    let strata = mmf16(sin(p.y * 14.0 + f32(microN) * 2.8) * 0.5 + 0.5);
    albedo = albedo * (mmf16(0.88) + mmf16(0.18) * microN) * (mmf16(0.94) + mmf16(0.10) * strata);
    if (stonePatina > mmf16(0.0)) {
      let patinaCol = select(
        mix(dustRgb * mmf16(0.85), mmvec3(mmf16(0.14), mmf16(0.21), mmf16(0.09)), mmf16(0.45)),
        coverRgb,
        modelMaterial.coverRamp.z > 0.0,
      );
      albedo = mix(albedo, patinaCol, stonePatina);
    }
  }

  // 1. Edge wear
  let edgeWearBase = mmSafeUnit(modelMaterial.weather.y);
  let edgeStrength = edgeWearBase + (mmf16(1.0) - edgeWearBase) * amount;
  if (!isGlass && edgeStrength != mmf16(0.0) && edge > mmf16(0.24)) {
    let edgeN = mmNoise(p * 6.0);
    let wear = smoothstep(mmf16(0.35), mmf16(0.85), edge * (mmf16(0.6) + mmf16(0.8) * edgeN)) * edgeStrength;
    if (wear > mmf16(0.0)) {
      rough = mix(rough, mmf16(0.32), wear);
      albedo = mix(albedo, undercoat * mmf16(1.15), wear);
      metal = mix(metal, mmf16(1.0), wear * mmf16(0.9));
    }
  }

  // 2. Stains
  if (MM_HAS_STAIN && st.x > mmf16(0.0)) {
    let streakN = mmFbmBand(vec3<f32>(p.x * 3.1, p.y * 0.35, p.z * 3.1), mmf16(0.478), mmf16(0.782));
    let streak = smoothstep(mmf16(0.48), mmf16(0.78), streakN) * st.x;
    let crevice = (mmf16(1.0) - ao) * st.x;
    rough = min(rough + mmf16(0.18) * streak + mmf16(0.1) * crevice, mmf16(1.0));
    let stainW = streak * mmf16(0.7) + crevice * mmf16(0.5);
    if (stainW > mmf16(0.0)) {
      let grime = dustRgb * mmf16(0.35);
      albedo = mix(albedo, albedo * grime * mmf16(2.2), clamp(stainW, mmf16(0.0), mmf16(1.0)));
    }
  }

  // 3. Rust and patina + 4. Heavy
  var heavyMask = mmf16(0.0);
  if ((MM_HAS_RUST && st.y > mmf16(0.0)) || (MM_HAS_HEAVY && st.z > mmf16(0.0))) {
    let warmMetal = undercoat.r > undercoat.b * mmf16(1.35);
    let rustCol = select(
      mmvec3(mmf16(0.26), mmf16(0.085), mmf16(0.03)),
      mmvec3(mmf16(0.1), mmf16(0.32), mmf16(0.24)),
      warmMetal,
    );
    if (MM_HAS_RUST && st.y > mmf16(0.0)) {
      let rustBias = mmf16(0.3) * (mmf16(1.0) - ao) + mmf16(0.15) * edge;
      let rustLo = mmf16(0.82) - mmf16(0.42) * st.y;
      let rustHi = mmf16(0.95) - mmf16(0.3) * st.y;
      let rustFbm = mmFbmBand(p * 2.3 + 5.0, rustLo - rustBias - mmf16(0.002), rustHi - rustBias + mmf16(0.002));
      let rustMask = smoothstep(rustLo, rustHi, rustFbm + rustBias) * st.y;
      if (rustMask > mmf16(0.0)) {
        rough = mix(rough, mmf16(0.88), rustMask);
        let metalW = clamp(metal, mmf16(0.0), mmf16(1.0));
        let chalk = mmvec3(mmLuma(albedo)) * mmf16(0.95) + mmvec3(mmf16(0.02));
        let paintFade = mix(albedo, mix(chalk, albedo, mmf16(0.4)), rustMask * mmf16(0.6));
        albedo = select(mix(paintFade, rustCol, rustMask * metalW), albedo, isGlass);
        metal = mix(metal, mmf16(0.0), rustMask * metalW);
      }
    }
    if (MM_HAS_HEAVY && st.z > mmf16(0.0)) {
      let heavyN = mmFbmBand(p * 0.7 + 3.3, mmf16(0.378), mmf16(0.622));
      heavyMask = smoothstep(mmf16(0.38), mmf16(0.62), heavyN) * st.z;
      if (heavyMask > mmf16(0.0)) {
        rough = mix(rough, mmf16(0.95), heavyMask);
        let caked = mix(rustCol * mmf16(0.7), dustRgb * mmf16(0.3), mmf16(0.55));
        albedo = mix(albedo, caked, heavyMask * mmf16(0.8));
        metal = mix(metal, mmf16(0.0), heavyMask);
      }
    }
  }

  // 5. Province dust
  if (MM_HAS_DUST && modelMaterial.dust.w != 0.0) {
    let dustFacing = mmf16(0.45) * (mmf16(1.0) - ao) + mmf16(0.55) * max(upFacing, mmf16(0.0));
    if (dustFacing > mmf16(0.0)) {
      let dustN = mmNoise(p * 4.0 + 9.0);
      let dustW = mmSafeUnit(modelMaterial.dust.w) * (mmf16(0.2) + mmf16(0.8) * amount)
        * clamp(dustFacing, mmf16(0.0), mmf16(1.0)) * (mmf16(0.55) + mmf16(0.45) * dustN);
      if (dustW > mmf16(0.0)) {
        rough = mix(rough, mmf16(0.92), dustW);
        albedo = mix(albedo, dustRgb, dustW);
        metal = mix(metal, mmf16(0.0), dustW);
      }
    }
  }

  // 6. Cover on upward faces
  if (MM_HAS_COVER && modelMaterial.coverRamp.z > 0.0
    && (modelMaterial.coverRamp.x > modelMaterial.coverRamp.y || upFacingF32 + 0.176 > modelMaterial.coverRamp.x)) {
    let accLo = mmf16(clamp(select(
      -1.0,
      0.5 + (modelMaterial.coverRamp.x - upFacingF32) * (1.0 / 0.35) - 0.002,
      modelMaterial.coverRamp.x <= modelMaterial.coverRamp.y,
    ), -1.0, 2.0));
    let coverN = mmFbmBand(p * 1.7 + 21.0, accLo, mmf16(1.1));
    var c = modelAccumulation(modelMaterial.coverRamp, upFacing + (coverN - mmf16(0.5)) * mmf16(0.35));
    let kind = u32(round(modelMaterial.coverRamp.w));
    if (kind == 2u) {
      c *= (mmf16(0.15) + mmf16(0.85) * amount) * (mmf16(0.55) + mmf16(0.45) * (mmf16(1.0) - ao));
    }
    c = clamp(c * smoothstep(mmf16(0.2), mmf16(0.55), coverN + mmf16(0.25)), mmf16(0.0), mmf16(1.0));
    if (c > mmf16(0.0)) {
      rough = mix(rough, mmSafeUnit(modelMaterial.cover.w), c);
      albedo = mix(albedo, coverRgb * (mmf16(0.85) + mmf16(0.3) * coverN), c);
      metal = mix(metal, mmf16(0.0), c);
    }
  }

  // Micro-cavity AO contrast: subtle self-shadowing inside tight crevices & crisp bevels.
  let cavity = mmf16(1.0) - ao;
  albedo = albedo * mix(mmf16(1.0), mmf16(0.80), cavity * cavity);

  var s: ModelSurface;
  s.albedo = vec3<f32>(clamp(albedo, mmvec3(mmf16(0.0)), mmvec3(mmf16(1.0))));
  s.roughness = f32(clamp(rough, mmf16(0.04), mmf16(1.0)));
  s.metallic = f32(clamp(metal, mmf16(0.0), mmf16(1.0)));
  s.occlusion = f32(mmCavityAo(ao, edge) * (mmf16(1.0) - mmf16(0.3) * heavyMask));
  return s;
}

fn modelSurface(i: ModelSurfaceInput) -> ModelSurface {
  let seed = fract(i.tintSeed);
  let seedI = i32(seed * 65536.0);
  let jit = vec3<f32>(
    mmHash3(vec3<i32>(seedI, 1, 7)),
    mmHash3(vec3<i32>(seedI, 2, 7)),
    mmHash3(vec3<i32>(seedI, 3, 7)),
  ) * 2.0 - 1.0;
  let jitMul = mmvec3((1.0 + 0.08 * jit.x) * (vec3<f32>(1.0) + 0.04 * jit.yzx));
  return modelSurfaceCore(i, jitMul);
}
`;
}
