// Dawn/Dusk crepuscular valley sun-shafts pass (`?flags=sun-shafts`, order 343).
// Prepended with `FRAME_UNIFORMS_WGSL` (`FrameUniforms`, 528 B) by `pass.ts`.
// When the GPU supports `shader-f16`, `buildSunShaftsShaderWgsl(true)` activates half-precision
// mode and switches `sf16`/`svec2`/`svec3` to `f16` while keeping UV/ray/Mie/depth-pixel math
// in `f32`.
// Evaluates 12 IGN-jittered radial reversed-Z depth occlusion taps toward the projected sun in
// 2x6 burst batches (or an exact ray-box `nValid` early-exit when `!SS_SUN_IN_BOUNDS`), modulated
// by a Henyey-Greenstein forward-scattering lobe using pure inverseSqrt (zero pow calls) and
// WCAG-calm additive HDR output.

alias sf16 = f32;
alias svec2 = vec2<f32>;
alias svec3 = vec3<f32>;

// Compile-time specialization: `true` when `sunScreen.xy` lies inside `[0, 1]^2` so every radial
// tap (`densityScale = 0.88 < 1.0`) is strictly in-bounds and the ray-box `nValid`/tail path is
// dead-code-eliminated.
override SS_SUN_IN_BOUNDS: bool = false;

const SS_SAMPLES: u32 = 12u;
const SS_INV_SAMPLES: f32 = 1.0 / 12.0;

struct SunShaftsUniforms {
  // xy = sun UV in [0,1] (may extend slightly outside viewport), z = dot(sun, camFwd), w = edgeFade
  sunScreen: vec4<f32>,
  // xyz = sun direction in local frame (unit), w = overall shaft strength [0, 2.5]
  sunDir: vec4<f32>,
  // xyz = warm dawn/dusk atmospheric scatter tint, w = max additive radiance cap
  tint: vec4<f32>,
  // x = radial density scale, y = sample decay, z = IGN temporal jitter phase, w = reducedMotion flag
  config: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ss: SunShaftsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = positions[min(vid, 2u)];
  // Reversed-Z near plane is z = 1.0; `nearP.xyz / nearP.w` is the world-space direction ray from camera.
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  return out;
}

// Interleaved gradient noise (Jimenez 2014) in [0, 1) to eliminate radial banding across 12 samples.
fn ssIgn(px: vec2<f32>, jitterPhase: f32) -> f32 {
  let p = px + vec2<f32>(jitterPhase * 5.588238, jitterPhase * 3.719123);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn ssIsFinite(v: f32) -> bool {
  return v >= -1e30 && v <= 1e30;
}

fn ssSafeNonNeg(v: f32) -> f32 {
  return select(0.0, max(v, 0.0), ssIsFinite(v));
}

// Metal-3 ordered finite hue-preserving HDR radiance cap in f32.
fn clampSunShaftsHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  let safeCap = select(0.55, clamp(cap, 0.0, 2.0), ssIsFinite(cap));
  let clean = vec3<f32>(ssSafeNonNeg(rgb.r), ssSafeNonNeg(rgb.g), ssSafeNonNeg(rgb.b));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > safeCap) {
    return clean * (safeCap / max(peak, 1e-6));
  }
  return clean;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = ss.sunDir.w;
  if (!(strength > 0.001 && strength <= 16.0)) {
    return vec4<f32>(0.0);
  }

  // Soft vignette near viewport borders so shafts never clip harshly at screen edges.
  let edgeMargin = min(min(in.uv.x, 1.0 - in.uv.x), min(in.uv.y, 1.0 - in.uv.y));
  let viewportFade = smoothstep(0.0, 0.08, edgeMargin);
  if (viewportFade <= 0.001) {
    return vec4<f32>(0.0);
  }

  let lenRay2 = dot(in.ray, in.ray);
  let sunLen2 = dot(ss.sunDir.xyz, ss.sunDir.xyz);
  let sunUnit = select(
    vec3<f32>(0.0, 0.0, 1.0),
    ss.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-12)),
    sunLen2 > 1e-12 && sunLen2 <= 1e12,
  );
  let cosTheta = clamp(
    select(
      sunUnit.z,
      dot(in.ray, sunUnit) * inverseSqrt(max(lenRay2, 1e-12)),
      lenRay2 > 1e-12 && lenRay2 <= 1e18,
    ),
    -1.0,
    1.0,
  );
  if (cosTheta <= 0.15) {
    return vec4<f32>(0.0);
  }

  // Henyey-Greenstein forward-scattering lobe in `f32` (g = 0.72, pure inverseSqrt, avoids `f16`
  // cancellation near the sun disk where `1 + g^2 - 2*g*cosTheta` approaches `0.078`).
  let denom = max(1.5184 - 1.44 * cosTheta, 0.045);
  let invS = inverseSqrt(denom);
  let mieRaw = 0.4816 * (invS * invS * invS);
  let mie = clamp(mieRaw * 0.085, 0.0, 1.25) * smoothstep(0.15, 0.48, cosTheta);
  if (mie <= 0.001) {
    return vec4<f32>(0.0);
  }

  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x <= 0 || depthDimsI.y <= 0) {
    return vec4<f32>(0.0);
  }
  let depthDimsF = vec2<f32>(depthDimsI);
  let depthMaxI = depthDimsI - vec2<i32>(1);

  let toSun = ss.sunScreen.xy - in.uv;
  let toSunLen2 = dot(toSun, toSun);
  if (!(toSunLen2 >= 0.0 && toSunLen2 <= 1e12)) {
    return vec4<f32>(0.0);
  }
  let densityScale = clamp(select(0.88, ss.config.x, ssIsFinite(ss.config.x)), 0.05, 1.5);
  let stepScale = min(1.0, 0.95 * inverseSqrt(max(toSunLen2, 1e-10))) * (densityScale * SS_INV_SAMPLES);
  let stepUv = select(vec2<f32>(0.0), toSun * stepScale, toSunLen2 > 1e-10);

  let jitterPhase = select(0.0, ss.config.z, ssIsFinite(ss.config.z));
  let jitter = ssIgn(in.pos.xy, jitterPhase);
  let startUv = in.uv + stepUv * jitter;

  // For off-screen sun positions, compute exact monotonic ray-box exit tap count `nValid` in
  // `[0, 12]` so out-of-bounds taps are skipped cleanly without per-tap branches.
  var nValid: u32 = SS_SAMPLES;
  if (!SS_SUN_IN_BOUNDS) {
    let boundX = select(0.0, 1.0, stepUv.x >= 0.0);
    let boundY = select(0.0, 1.0, stepUv.y >= 0.0);
    let hasStepX = abs(stepUv.x) > 1e-7;
    let hasStepY = abs(stepUv.y) > 1e-7;
    let safeStepX = select(1.0, stepUv.x, hasStepX);
    let safeStepY = select(1.0, stepUv.y, hasStepY);
    let tX = select(12.0, (boundX - startUv.x) / safeStepX, hasStepX);
    let tY = select(12.0, (boundY - startUv.y) / safeStepY, hasStepY);
    let tMax = min(tX, tY);
    if (!(tMax >= 0.0)) {
      return vec4<f32>(0.0);
    }
    nValid = min(u32(floor(min(tMax, 12.0))) + 1u, SS_SAMPLES);
  }

  // Uniform-rate geometric weight powers in `f32` before narrowing to `sf16` for accumulation.
  let decayF = clamp(select(0.89, ss.config.y, ssIsFinite(ss.config.y)), 0.05, 0.99);
  let d2F = decayF * decayF;
  let d3F = d2F * decayF;
  let d4F = d2F * d2F;
  let d5F = d4F * decayF;
  let d6F = d4F * d2F;
  let d8F = d4F * d4F;
  let invWeightSum = sf16(1.0 / max((1.0 + decayF + d2F + d3F) * (1.0 + d4F + d8F), 1e-4));
  let w1 = sf16(decayF);
  let w2 = sf16(d2F);
  let w3 = sf16(d3F);
  let w4 = sf16(d4F);
  let w5 = sf16(d5F);
  let w6 = sf16(d6F);

  let inPx = in.uv * depthDimsF;
  let dp = stepUv * depthDimsF;
  let p0f = inPx + dp * jitter;

  var accum = sf16(0.0);
  var tailStart: u32 = 0u;
  var tailW = sf16(1.0);
  var tailP = p0f;

  // Issue reversed-Z sky-occlusion depth loads in 2x6 bursts to overlap L1/L2 memory latency.
  // Reversed-Z: 0.0 is open sky/horizon (passes sunlight); > 1e-5 is occluding ridge/tree/mullion.
  if (SS_SUN_IN_BOUNDS || nValid >= 6u) {
    let t0 = textureLoad(depthTex, clamp(vec2<i32>(p0f), vec2<i32>(0), depthMaxI), 0);
    let t1 = textureLoad(depthTex, clamp(vec2<i32>(p0f + dp), vec2<i32>(0), depthMaxI), 0);
    let t2 = textureLoad(depthTex, clamp(vec2<i32>(p0f + dp * 2.0), vec2<i32>(0), depthMaxI), 0);
    let t3 = textureLoad(depthTex, clamp(vec2<i32>(p0f + dp * 3.0), vec2<i32>(0), depthMaxI), 0);
    let t4 = textureLoad(depthTex, clamp(vec2<i32>(p0f + dp * 4.0), vec2<i32>(0), depthMaxI), 0);
    let t5 = textureLoad(depthTex, clamp(vec2<i32>(p0f + dp * 5.0), vec2<i32>(0), depthMaxI), 0);
    accum =
      select(sf16(0.0), sf16(1.0), t0 <= 1e-5) +
      select(sf16(0.0), w1, t1 <= 1e-5) +
      select(sf16(0.0), w2, t2 <= 1e-5) +
      select(sf16(0.0), w3, t3 <= 1e-5) +
      select(sf16(0.0), w4, t4 <= 1e-5) +
      select(sf16(0.0), w5, t5 <= 1e-5);
    tailStart = 6u;
    tailW = w6;
    tailP = p0f + dp * 6.0;

    if (SS_SUN_IN_BOUNDS || nValid >= 12u) {
      let t6 = textureLoad(depthTex, clamp(vec2<i32>(tailP), vec2<i32>(0), depthMaxI), 0);
      let t7 = textureLoad(depthTex, clamp(vec2<i32>(tailP + dp), vec2<i32>(0), depthMaxI), 0);
      let t8 = textureLoad(depthTex, clamp(vec2<i32>(tailP + dp * 2.0), vec2<i32>(0), depthMaxI), 0);
      let t9 = textureLoad(depthTex, clamp(vec2<i32>(tailP + dp * 3.0), vec2<i32>(0), depthMaxI), 0);
      let t10 = textureLoad(depthTex, clamp(vec2<i32>(tailP + dp * 4.0), vec2<i32>(0), depthMaxI), 0);
      let t11 = textureLoad(depthTex, clamp(vec2<i32>(tailP + dp * 5.0), vec2<i32>(0), depthMaxI), 0);
      let b1 =
        select(sf16(0.0), sf16(1.0), t6 <= 1e-5) +
        select(sf16(0.0), w1, t7 <= 1e-5) +
        select(sf16(0.0), w2, t8 <= 1e-5) +
        select(sf16(0.0), w3, t9 <= 1e-5) +
        select(sf16(0.0), w4, t10 <= 1e-5) +
        select(sf16(0.0), w5, t11 <= 1e-5);
      accum += b1 * w6;
      tailStart = 12u;
    }
  }

  if (!SS_SUN_IN_BOUNDS) {
    for (var i: u32 = tailStart; i < nValid; i++) {
      let px = clamp(vec2<i32>(tailP), vec2<i32>(0), depthMaxI);
      let d = textureLoad(depthTex, px, 0);
      accum += select(sf16(0.0), tailW, d <= 1e-5);
      tailP += dp;
      tailW *= w1;
    }
  }

  let occ = accum * invWeightSum;
  if (occ <= sf16(0.002)) {
    return vec4<f32>(0.0);
  }

  // Softly attenuate shafts landing directly on solid foreground geometry so crepuscular rays
  // drape gently across mountain silhouettes and forested valleys instead of washing them out.
  let centerPx = clamp(vec2<i32>(inPx), vec2<i32>(0), depthMaxI);
  let centerDepth = textureLoad(depthTex, centerPx, 0);
  let fgScale = select(0.58, 1.0, centerDepth <= 1e-5);

  let baseGain = mie * strength * viewportFade * 0.72;
  let scalar = max(f32(occ) * baseGain * fgScale, 0.0);
  let col = clampSunShaftsHdr(ss.tint.xyz * scalar, ss.tint.w);
  return vec4<f32>(col, 0.0);
}
