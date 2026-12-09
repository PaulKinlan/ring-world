// Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift
// (`?flags=galactic-rift`, unused order 382 = PASS_ORDER.clouds + 72).
// Dual habitat support: Open rings AND O'Neill Option B 60-deg glass window strips
// (analytic O(1) cylinder-barrel mask emitting exact 0 on land strips & end-caps BEFORE reading depthTex).
// Fast galactic-latitude (`|galLat| > 0.34`) & open-ring horizon early-outs BEFORE reading depthTex.
// Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero foreground terrain bleed).
// Zero `pow`, zero derivatives, strictly `lo < hi` in `smoothstep`, `shader-f16` + `f32`.

struct GalacticRiftUniforms {
  camFwd:   vec4<f32>, // xyz = forward, w = tanHalfY
  camRight: vec4<f32>, // xyz = right,   w = tanHalfX
  camUp:    vec4<f32>, // xyz = up,      w = isOptionB (1.0 or 0.0)
  galFwd:   vec4<f32>, // xyz = galactic ascending node, w = bandPairs
  galRight: vec4<f32>, // xyz = galactic tilted spine,   w = strength
  galPole:  vec4<f32>, // xyz = galactic north pole,     w = atmoClarity
  cyl0:     vec4<f32>, // x = rc, y = cCyl, z = u0OverR, w = halfWOverR
  cyl1:     vec4<f32>, // x = camSNorm, y = density, z = seedPhase, w = maxHdr
  extra:    vec4<f32>, // x = animPhase, y = invWidth, z = invHeight, w = reserved
  pad:      vec4<f32>, // reserved
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gr: GalacticRiftUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

override GR_HW_DEPTH: bool = false;

const GR_INV_TWO_PI: f32 = 0.15915494309189535;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = vec2<f32>(-1.0, -1.0);
  if (vid == 1u) {
    p = vec2<f32>(3.0, -1.0);
  } else if (vid == 2u) {
    p = vec2<f32>(-1.0, 3.0);
  }
  let depthDims = textureDimensions(depthTex, 0);
  let depthTexMissing = (depthDims.x | depthDims.y) == 0u;
  var out: VsOut;
  out.pos = vec4<f32>(p, select(0.0, 2.0, depthTexMissing), 1.0);
  out.ndc = p;
  return out;
}

fn grHash2(p: vec2<f32>) -> f32 {
  let h = dot(p, vec2<f32>(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn grValueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let a = grHash2(i);
  let b = grHash2(i + vec2<f32>(1.0, 0.0));
  let c = grHash2(i + vec2<f32>(0.0, 1.0));
  let d = grHash2(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn grFbm(p: vec2<f32>) -> f32 {
  let n0 = grValueNoise(p);
  let n1 = grValueNoise(p * 2.07 + vec2<f32>(17.3, -9.1));
  let n2 = grValueNoise(p * 4.19 + vec2<f32>(-11.7, 23.4));
  return n0 * 0.54 + n1 * 0.30 + n2 * 0.16;
}

fn grWindowMask(sNorm: f32, bandPairs: f32) -> f32 {
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.515, 0.565, ph) * (1.0 - smoothstep(0.935, 0.985, ph));
}

// Analytic O(1) Option B cylinder-barrel window mask: returns 0.0 on end-caps and land strips.
fn grOptionBWindowFactor(dir: vec3<f32>) -> f32 {
  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-10) {
    return 0.0;
  }
  let rc = gr.cyl0.x;
  let cCyl = gr.cyl0.y;
  let u0OverR = gr.cyl0.z;
  let halfWOverR = gr.cyl0.w;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (disc < 0.0) {
    return 0.0;
  }
  let t = (b + sqrt(disc)) / a;
  if (t <= 0.0) {
    return 0.0;
  }
  // If ray reaches the end-cap plane before the barrel wall, it hits an opaque end-cap -> exact 0.
  let uHitOverR = u0OverR + t * dir.y;
  if (abs(uHitOverR) > halfWOverR) {
    return 0.0;
  }
  let qx = t * dir.x;
  let qz = t * dir.z - rc;
  let phi = atan2(qx, -qz);
  let sNorm = fract(gr.cyl1.x + phi * GR_INV_TWO_PI);
  return grWindowMask(sNorm, gr.galFwd.w);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct unit view ray in Arcward left-handed camera-local frame.
  let ray = normalize(
    gr.camFwd.xyz
      + gr.camRight.xyz * (in.ndc.x * gr.camRight.w)
      + gr.camUp.xyz * (in.ndc.y * gr.camFwd.w)
  );

  // 1. Fast galactic-latitude early-out BEFORE reading `depthTex`.
  let galLat = dot(ray, gr.galPole.xyz);
  let absLat = abs(galLat);
  if (absLat > 0.34) {
    return vec4<f32>(0.0);
  }

  // 2. Fast habitat sky mask BEFORE reading `depthTex`.
  let isOptionB = gr.camUp.w > 0.5;
  var skyMask = 1.0;
  if (isOptionB) {
    skyMask = grOptionBWindowFactor(ray);
    if (skyMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  } else {
    if (ray.z < -0.02) {
      return vec4<f32>(0.0);
    }
    // Gentle atmospheric horizon extinction (sharper on airless worlds).
    let extHi = 0.03 + 0.14 * clamp(gr.cyl1.y, 0.0, 1.5);
    skyMask = smoothstep(-0.02, extHi, ray.z);
    if (skyMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  }

  // 3. Strictly open-sky reversed-Z depth gate: hardware Early-Z handles ro-depth when GR_HW_DEPTH is true.
  if (!GR_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex));
    let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)));
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  let seedPhase = gr.cyl1.z;
  let strength = gr.galRight.w;
  let atmoClarity = gr.galPole.w;
  let maxHdr = gr.cyl1.w;

  // Galactic longitude along the tilted plane (`atan2` only runs for pixels inside the `|galLat| <= 0.34` band!).
  let gx = dot(ray, gr.galFwd.xyz);
  let gy = dot(ray, gr.galRight.xyz);
  let galLon = atan2(gy, gx);

  // Smooth latitude envelope & boundary fadeout at `absLat -> 0.34`.
  let lat2 = galLat * galLat;
  let edgeFade = 1.0 - smoothstep(0.24, 0.34, absLat);
  let bandBroad = exp(-lat2 * 18.0);
  let bandSpine = exp(-lat2 * 64.0);

  // Mottled star-cloud fBM in galactic coordinates (periodic along longitude via cos/sin warping).
  let cloudCoord = vec2<f32>(
    cos(galLon) * 2.6 + sin(galLon * 2.0) * 1.1 + seedPhase * 0.4,
    galLat * 11.5 + sin(galLon) * 2.6
  );
  let cloudFbm = grFbm(cloudCoord);
  let fineDust = grFbm(cloudCoord * 2.3 + vec2<f32>(6.4, -3.8));

  // Warm Galactic Core Bulge centered at `galLon ~ 0.65 rad` (arched well above the horizon).
  let dCore = atan2(sin(galLon - 0.65), cos(galLon - 0.65));
  let coreBulge = exp(-(dCore * dCore) * 1.5) * exp(-lat2 * 34.0);

  // Dark Interstellar Dust Rift (Great Rift) meandering along the galactic equator, splitting the bright cloud into twin lanes.
  let riftCenter =
    0.022 * sin(galLon * 2.0 + seedPhase) +
    0.011 * cos(galLon * 5.0 - seedPhase * 0.6);
  let dRift = galLat - riftCenter;
  let riftWidthFactor = 0.72 + 0.56 * fineDust;
  let riftAbsorb = exp(-(dRift * dRift) * 460.0) * (0.68 + 0.32 * coreBulge);
  let dustTrans = 1.0 - clamp(0.82 * riftAbsorb * riftWidthFactor, 0.0, 0.88);

  // Subtle star-cloud knot sparkles (crisper in airless vacuum).
  let starMottle = 0.70 + 0.46 * cloudFbm + 0.18 * atmoClarity * smoothstep(0.58, 0.88, fineDust);

  // Color palette: silvery-indigo spiral arms + warm champagne-gold galactic core + faint rose nebula wisps.
  let indigoArm = gr_vec3(gr_f(0.42), gr_f(0.54), gr_f(0.92));
  let silverCloud = gr_vec3(gr_f(0.76), gr_f(0.84), gr_f(1.00));
  let warmCore = gr_vec3(gr_f(1.00), gr_f(0.82), gr_f(0.56));
  let roseNebula = gr_vec3(gr_f(0.78), gr_f(0.46), gr_f(0.68));

  let armTint = mix(indigoArm, silverCloud, gr_f(clamp(cloudFbm * 1.1, 0.0, 1.0)));
  let roseMix = gr_f(clamp(coreBulge * smoothstep(0.52, 0.84, cloudFbm) * 0.32, 0.0, 0.35));
  let armWithRose = mix(armTint, roseNebula, roseMix);

  let armLum = (0.082 * bandBroad + 0.056 * bandSpine) * starMottle * dustTrans;
  let coreLum = 0.088 * coreBulge * (0.65 + 0.35 * cloudFbm) * (0.35 + 0.65 * dustTrans);

  let combined16 = armWithRose * gr_f(armLum) + warmCore * gr_f(coreLum);
  let combined = vec3<f32>(combined16) * (strength * skyMask * edgeFade);
  let capped = min(max(combined, vec3<f32>(0.0)), vec3<f32>(maxHdr));
  return vec4<f32>(capped, 0.0);
}
