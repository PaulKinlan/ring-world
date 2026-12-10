// `modelSurface()`: the colour-free model material. Reads no colour texture and no baked
// colour: base colour comes from the culture palette by material id, then edge wear, ambient
// occlusion, weathering by ring condition, province dust and snow, moss or drift on upward
// faces, varied per instance by the tint seed. It returns surface properties only; the pass
// lights them with the shared light model (34), so there is no private light here.

/**
 * Helper functions with no bindings: hashing, value noise and the pure mirrors of
 * `weatherStages` and `accumulation`. Safe to compose more than once (composeWgsl dedupes).
 */
export const MODEL_MATERIAL_HELPERS_WGSL = /* wgsl */ `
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

// Value noise in [0, 1].
fn mmNoise(p: vec3<f32>) -> f32 {
  let i = vec3<i32>(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = mmHash3(i);
  let n100 = mmHash3(i + vec3<i32>(1, 0, 0));
  let n010 = mmHash3(i + vec3<i32>(0, 1, 0));
  let n110 = mmHash3(i + vec3<i32>(1, 1, 0));
  let n001 = mmHash3(i + vec3<i32>(0, 0, 1));
  let n101 = mmHash3(i + vec3<i32>(1, 0, 1));
  let n011 = mmHash3(i + vec3<i32>(0, 1, 1));
  let n111 = mmHash3(i + vec3<i32>(1, 1, 1));
  let x00 = mix(n000, n100, u.x);
  let x10 = mix(n010, n110, u.x);
  let x01 = mix(n001, n101, u.x);
  let x11 = mix(n011, n111, u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

fn mmFbm(p: vec3<f32>) -> f32 {
  return mmNoise(p) * 0.5333 + mmNoise(p * 2.03 + 17.1) * 0.2667 + mmNoise(p * 4.01 + 41.7) * 0.2;
}

// Early-exit 3-octave FBM for smoothstep(lo, hi, ...): skips upper octaves once the
// remaining octave weight (0.4667 or 0.2) cannot cross [lo, hi].
fn mmFbmBand(p: vec3<f32>, lo: f32, hi: f32) -> f32 {
  var res = mmNoise(p) * 0.5333;
  if (res + 0.4667 > lo && res < hi) {
    res += mmNoise(p * 2.03 + 17.1) * 0.2667;
    if (res + 0.2 > lo && res < hi) {
      res += mmNoise(p * 4.01 + 41.7) * 0.2;
    }
  }
  return res;
}

// Mirrors weatherStages() in weathering.ts: (stain, rust, heavy).
fn modelWeatherStages(amount: f32) -> vec3<f32> {
  let a = clamp(amount, 0.0, 1.0);
  return vec3<f32>(smoothstep(0.0, 0.35, a), smoothstep(0.25, 0.7, a), smoothstep(0.7, 1.0, a));
}

// Mirrors accumulation() in province.ts. ramp = (start, full, peak, kind).
fn modelAccumulation(ramp: vec4<f32>, upFacing: f32) -> f32 {
  if (ramp.z <= 0.0) { return 0.0; }
  return smoothstep(ramp.x, ramp.y, upFacing) * ramp.z;
}

fn mmLuma(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

// The palette role of local material id localId under a model's role word (names.ts).
fn modelMaterialRole(localId: u32, roles: u32) -> u32 {
  let id = min(localId, 7u);
  return min(((roles >> (id * 4u)) & 0xfu) ^ id, 7u);
}

// Micro-cavity AO contrast: deepens recessed crevices while keeping raised bevel edges crisp.
fn mmCavityAo(ao: f32, edge: f32) -> f32 {
  let cavity = ao * mix(0.68, 1.0, ao);
  return clamp(cavity + edge * 0.06 * ao, 0.0, 1.0);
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
  roughness: f32,
  wear: f32,
  streak: f32,
  crevice: f32,
  rustMask: f32,
  heavyMask: f32,
  dustW: f32,
  cover: f32,
  coverN: f32,
  microN: f32,
  stonePatina: f32,
}
`;

/** The uniform block, `modelSurface()`, and `modelRoughness()`, bound at `@group(group) @binding(binding)`. */
export function modelMaterialWgsl(group: number, binding = 0): string {
  return /* wgsl */ `
${MODEL_MATERIAL_HELPERS_WGSL}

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
  upFacing: f32,
  ao: f32,
  edge: f32,
  roleId: u32,
  baseRough: f32,
  amount: f32,
) -> ModelWearState {
  let isGlass = roleId == 7u;
  let isMetal = roleId == 3u;
  let isTrim = roleId == 4u;
  let isStone = roleId == 5u;
  let st = modelWeatherStages(amount);
  var rough = baseRough;

  // 0. Per-role close-up tactile micro-finish (zero extra passes; evaluated strictly by role).
  var microN = 0.5;
  var stonePatina = 0.0;
  if (isMetal || isTrim) {
    // Directional brushed-metal & anodized-trim micro-roughness variation.
    microN = mmNoise(vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0));
    if (isMetal) {
      rough = clamp(rough + (microN - 0.5) * 0.14, 0.12, 0.85);
    } else {
      rough = clamp(mix(rough, 0.36, edge * 0.65) + (microN - 0.5) * 0.10, 0.20, 0.92);
    }
  } else if (isStone) {
    // High-frequency carved mineral grain and upward-facing patina/moss-dust accumulation.
    microN = mmNoise(p * 18.0 + vec3<f32>(3.7, 1.9, 7.1));
    stonePatina = smoothstep(0.35, 0.88, upFacing + (microN - 0.5) * 0.22)
      * (0.14 + 0.28 * amount) * (0.65 + 0.35 * (1.0 - ao));
    rough = clamp(mix(rough + (0.5 - microN) * 0.14, 0.94, stonePatina), 0.52, 1.0);
  }

  // Each noise below is evaluated only when the factor that scales its mask can be non-zero.
  // When it is zero the mask is 0 for any noise value and mix(a, b, 0.0) == a, so the
  // skipped noise (left at 0.0) cannot change the result.

  // 1. Edge wear: the finish rubs off edges and shows bare undercoat metal.
  let edgeStrength = modelMaterial.weather.y + (1.0 - modelMaterial.weather.y) * amount;
  // smoothstep(0.35, ...) is 0 for edge * (0.6 + 0.8 * edgeN) <= 0.35, and edgeN <= 1, so edge <= 0.24 never wears.
  var edgeN = 0.0;
  if (!isGlass && edgeStrength != 0.0 && edge > 0.24) {
    edgeN = mmNoise(p * 6.0);
  }
  let wear = select(smoothstep(0.35, 0.85, edge * (0.6 + 0.8 * edgeN)) * edgeStrength, 0.0, isGlass);
  rough = mix(rough, 0.32, wear);

  // 2. Stains: run-off streaks stretched down the model, grime gathering in crevices.
  var streakN = 0.0;
  if (MM_HAS_STAIN) {
    if (st.x > 0.0) {
      streakN = mmFbmBand(vec3<f32>(p.x * 3.1, p.y * 0.35, p.z * 3.1), 0.4799, 0.7801);
    }
  }
  let streak = smoothstep(0.48, 0.78, streakN) * st.x;
  let crevice = (1.0 - ao) * st.x;
  rough = min(rough + 0.18 * streak + 0.1 * crevice, 1.0);

  // 3. Rust and patina: iron rusts, copper alloys turn green, paint fades chalky.
  let rustBias = 0.3 * (1.0 - ao) + 0.15 * edge;
  let rustLo = 0.82 - 0.42 * st.y;
  let rustHi = 0.95 - 0.3 * st.y;
  var rustFbm = 0.0;
  if (MM_HAS_RUST) {
    if (st.y > 0.0) {
      rustFbm = mmFbmBand(p * 2.3 + 5.0, rustLo - rustBias - 1e-4, rustHi - rustBias + 1e-4);
    }
  }
  let rustN = rustFbm + rustBias;
  let rustMask = smoothstep(rustLo, rustHi, rustN) * st.y;
  rough = mix(rough, 0.88, rustMask);

  // 4. Heavy: large blotches where the finish has failed and dirt is caked on.
  var heavyN = 0.0;
  if (MM_HAS_HEAVY) {
    if (st.z > 0.0) {
      heavyN = mmFbmBand(p * 0.7 + 3.3, 0.3799, 0.6201);
    }
  }
  let heavyMask = smoothstep(0.38, 0.62, heavyN) * st.z;
  rough = mix(rough, 0.95, heavyMask);

  // 5. Province dust: everywhere a little, mostly in crevices and on upward faces.
  let dustFacing = 0.45 * (1.0 - ao) + 0.55 * max(upFacing, 0.0);
  var dustN = 0.0;
  if (MM_HAS_DUST) {
    if (modelMaterial.dust.w != 0.0 && dustFacing > 0.0) {
      dustN = mmNoise(p * 4.0 + 9.0);
    }
  }
  let dustW = modelMaterial.dust.w * (0.2 + 0.8 * amount)
    * clamp(dustFacing, 0.0, 1.0) * (0.55 + 0.45 * dustN);
  rough = mix(rough, 0.92, dustW);

  // 6. Cover on upward faces: snow, moss (grows with age, likes shade) or drifted sand.
  let kind = u32(round(modelMaterial.coverRamp.w));
  // modelAccumulation returns 0 when peak (coverRamp.z) <= 0, or when ramp.x <= ramp.y and
  // upFacing + (coverN - 0.5) * 0.35 <= ramp.x (coverN in [0, 1] -> perturbation <= 0.175).
  var coverN = 0.0;
  if (MM_HAS_COVER) {
    if (modelMaterial.coverRamp.z > 0.0
      && (modelMaterial.coverRamp.x > modelMaterial.coverRamp.y || upFacing + 0.176 > modelMaterial.coverRamp.x)) {
      let accLo = select(
        -1.0,
        0.5 + (modelMaterial.coverRamp.x - upFacing) * (1.0 / 0.35) - 1e-4,
        modelMaterial.coverRamp.x <= modelMaterial.coverRamp.y,
      );
      coverN = mmFbmBand(p * 1.7 + 21.0, accLo, 1.1);
    }
  }
  var c = modelAccumulation(modelMaterial.coverRamp, upFacing + (coverN - 0.5) * 0.35);
  if (kind == 2u) {
    c *= (0.15 + 0.85 * amount) * (0.55 + 0.45 * (1.0 - ao));
  }
  c = clamp(c * smoothstep(0.2, 0.55, coverN + 0.25), 0.0, 1.0);
  rough = mix(rough, modelMaterial.cover.w, c);

  var w: ModelWearState;
  w.roughness = clamp(rough, 0.04, 1.0);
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
  let ao = clamp(i.masks.y, 0.0, 1.0);
  let edge = clamp(i.masks.z, 0.0, 1.0);
  let seed = fract(i.tintSeed);
  let p = i.objPos + vec3<f32>(seed * 37.0, seed * 11.0, seed * 23.0);
  let amount = clamp(modelMaterial.weather.x + (seed - 0.5) * 0.16 * step(0.001, modelMaterial.weather.x), 0.0, 1.0);
  let upFacing = dot(i.normal, i.up);
  return modelWearState(p, upFacing, ao, edge, id, modelMaterial.palette[id].w, amount).roughness;
}

// Single-pass in-place surface evaluation consuming pre-hoisted per-instance tint drift
// jitMul (avoids the 11-float ModelWearState live-register struct on the lit fragment path).
fn modelSurfaceCore(i: ModelSurfaceInput, jitMul: vec3<f32>) -> ModelSurface {
  let id = modelMaterialRole(u32(round(i.masks.x * 255.0)), i.roles);
  let ao = clamp(i.masks.y, 0.0, 1.0);
  let edge = clamp(i.masks.z, 0.0, 1.0);
  let seed = fract(i.tintSeed);
  let isGlass = id == 7u;

  var albedo = modelMaterial.palette[id].rgb * jitMul;
  var rough = modelMaterial.palette[id].w;
  var metal = modelMaterial.metallic[id / 4u][id % 4u];
  let undercoat = modelMaterial.palette[3].rgb;
  let p = i.objPos + vec3<f32>(seed * 37.0, seed * 11.0, seed * 23.0);

  // Ring condition, jittered a little per instance so a street of ruins is not uniform.
  let amount = clamp(modelMaterial.weather.x + (seed - 0.5) * 0.16 * step(0.001, modelMaterial.weather.x), 0.0, 1.0);
  let st = modelWeatherStages(amount);
  let upFacing = dot(i.normal, i.up);

  // 0. Per-role close-up tactile micro-finish, brushed luster, bevels, and stone grain/patina.
  if (id == 3u) {
    let microN = mmNoise(vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0));
    rough = clamp(rough + (microN - 0.5) * 0.14, 0.12, 0.85);
    albedo = albedo * (0.94 + 0.12 * microN);
  } else if (id == 4u) {
    let microN = mmNoise(vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0));
    rough = clamp(mix(rough, 0.36, edge * 0.65) + (microN - 0.5) * 0.10, 0.20, 0.92);
    albedo = albedo * (0.96 + 0.08 * microN + 0.08 * edge);
  } else if (id == 5u) {
    let microN = mmNoise(p * 18.0 + vec3<f32>(3.7, 1.9, 7.1));
    let stonePatina = smoothstep(0.35, 0.88, upFacing + (microN - 0.5) * 0.22)
      * (0.14 + 0.28 * amount) * (0.65 + 0.35 * (1.0 - ao));
    rough = clamp(mix(rough + (0.5 - microN) * 0.14, 0.94, stonePatina), 0.52, 1.0);
    let strata = sin(p.y * 14.0 + microN * 2.8) * 0.5 + 0.5;
    albedo = albedo * (0.88 + 0.18 * microN) * (0.94 + 0.10 * strata);
    if (stonePatina > 0.0) {
      let patinaCol = select(
        mix(modelMaterial.dust.rgb * 0.85, vec3<f32>(0.14, 0.21, 0.09), 0.45),
        modelMaterial.cover.rgb,
        modelMaterial.coverRamp.z > 0.0,
      );
      albedo = mix(albedo, patinaCol, stonePatina);
    }
  }

  // 1. Edge wear
  let edgeStrength = modelMaterial.weather.y + (1.0 - modelMaterial.weather.y) * amount;
  if (!isGlass && edgeStrength != 0.0 && edge > 0.24) {
    let edgeN = mmNoise(p * 6.0);
    let wear = smoothstep(0.35, 0.85, edge * (0.6 + 0.8 * edgeN)) * edgeStrength;
    if (wear > 0.0) {
      rough = mix(rough, 0.32, wear);
      albedo = mix(albedo, undercoat * 1.15, wear);
      metal = mix(metal, 1.0, wear * 0.9);
    }
  }

  // 2. Stains
  if (MM_HAS_STAIN && st.x > 0.0) {
    let streakN = mmFbmBand(vec3<f32>(p.x * 3.1, p.y * 0.35, p.z * 3.1), 0.4799, 0.7801);
    let streak = smoothstep(0.48, 0.78, streakN) * st.x;
    let crevice = (1.0 - ao) * st.x;
    rough = min(rough + 0.18 * streak + 0.1 * crevice, 1.0);
    let stainW = streak * 0.7 + crevice * 0.5;
    if (stainW > 0.0) {
      let grime = modelMaterial.dust.rgb * 0.35;
      albedo = mix(albedo, albedo * grime * 2.2, clamp(stainW, 0.0, 1.0));
    }
  }

  // 3. Rust and patina + 4. Heavy
  var heavyMask = 0.0;
  if ((MM_HAS_RUST && st.y > 0.0) || (MM_HAS_HEAVY && st.z > 0.0)) {
    let warmMetal = undercoat.r > undercoat.b * 1.35;
    let rustCol = select(vec3<f32>(0.26, 0.085, 0.03), vec3<f32>(0.1, 0.32, 0.24), warmMetal);
    if (MM_HAS_RUST && st.y > 0.0) {
      let rustBias = 0.3 * (1.0 - ao) + 0.15 * edge;
      let rustLo = 0.82 - 0.42 * st.y;
      let rustHi = 0.95 - 0.3 * st.y;
      let rustFbm = mmFbmBand(p * 2.3 + 5.0, rustLo - rustBias - 1e-4, rustHi - rustBias + 1e-4);
      let rustMask = smoothstep(rustLo, rustHi, rustFbm + rustBias) * st.y;
      if (rustMask > 0.0) {
        rough = mix(rough, 0.88, rustMask);
        let metalW = clamp(metal, 0.0, 1.0);
        let chalk = vec3<f32>(mmLuma(albedo)) * 0.95 + 0.02;
        let paintFade = mix(albedo, mix(chalk, albedo, 0.4), rustMask * 0.6);
        albedo = select(mix(paintFade, rustCol, rustMask * metalW), albedo, isGlass);
        metal = mix(metal, 0.0, rustMask * metalW);
      }
    }
    if (MM_HAS_HEAVY && st.z > 0.0) {
      let heavyN = mmFbmBand(p * 0.7 + 3.3, 0.3799, 0.6201);
      heavyMask = smoothstep(0.38, 0.62, heavyN) * st.z;
      if (heavyMask > 0.0) {
        rough = mix(rough, 0.95, heavyMask);
        let caked = mix(rustCol * 0.7, modelMaterial.dust.rgb * 0.3, 0.55);
        albedo = mix(albedo, caked, heavyMask * 0.8);
        metal = mix(metal, 0.0, heavyMask);
      }
    }
  }

  // 5. Province dust
  if (MM_HAS_DUST && modelMaterial.dust.w != 0.0) {
    let dustFacing = 0.45 * (1.0 - ao) + 0.55 * max(upFacing, 0.0);
    if (dustFacing > 0.0) {
      let dustN = mmNoise(p * 4.0 + 9.0);
      let dustW = modelMaterial.dust.w * (0.2 + 0.8 * amount)
        * clamp(dustFacing, 0.0, 1.0) * (0.55 + 0.45 * dustN);
      if (dustW > 0.0) {
        rough = mix(rough, 0.92, dustW);
        albedo = mix(albedo, modelMaterial.dust.rgb, dustW);
        metal = mix(metal, 0.0, dustW);
      }
    }
  }

  // 6. Cover on upward faces
  if (MM_HAS_COVER && modelMaterial.coverRamp.z > 0.0
    && (modelMaterial.coverRamp.x > modelMaterial.coverRamp.y || upFacing + 0.176 > modelMaterial.coverRamp.x)) {
    let accLo = select(
      -1.0,
      0.5 + (modelMaterial.coverRamp.x - upFacing) * (1.0 / 0.35) - 1e-4,
      modelMaterial.coverRamp.x <= modelMaterial.coverRamp.y,
    );
    let coverN = mmFbmBand(p * 1.7 + 21.0, accLo, 1.1);
    var c = modelAccumulation(modelMaterial.coverRamp, upFacing + (coverN - 0.5) * 0.35);
    let kind = u32(round(modelMaterial.coverRamp.w));
    if (kind == 2u) {
      c *= (0.15 + 0.85 * amount) * (0.55 + 0.45 * (1.0 - ao));
    }
    c = clamp(c * smoothstep(0.2, 0.55, coverN + 0.25), 0.0, 1.0);
    if (c > 0.0) {
      rough = mix(rough, modelMaterial.cover.w, c);
      albedo = mix(albedo, modelMaterial.cover.rgb * (0.85 + 0.3 * coverN), c);
      metal = mix(metal, 0.0, c);
    }
  }

  // Micro-cavity AO contrast: subtle self-shadowing inside tight crevices & crisp bevels.
  let cavity = 1.0 - ao;
  albedo = albedo * mix(1.0, 0.80, cavity * cavity);

  var s: ModelSurface;
  s.albedo = clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0));
  s.roughness = clamp(rough, 0.04, 1.0);
  s.metallic = clamp(metal, 0.0, 1.0);
  s.occlusion = mmCavityAo(ao, edge) * (1.0 - 0.3 * heavyMask);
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
  let jitMul = (1.0 + 0.08 * jit.x) * (vec3<f32>(1.0) + 0.04 * jit.yzx);
  return modelSurfaceCore(i, jitMul);
}
`;
}
