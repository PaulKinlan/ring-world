// Nocturnal Mesospheric Red Sprites & Blue Jets fragment pass (?flags=upper-sprites).
// - Tight analytic vertical elevation quad + hardware reversed-Z depth test (`US_HW_DEPTH`)
//   culls out-of-band & terrain-occluded fragments before `fs_main`.
// - Fast horizon-band (open-ring) & analytic O(1) O'Neill Option B barrel Window Strip early-outs
//   strictly BEFORE `textureLoad(depthTex)` on the `US_HW_DEPTH = false` fallback path.
// - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` rejected) for zero foreground bleed.
// - WCAG 2.3.1 calm slow bloom-and-fade envelope (<= 0.22 Hz cycle, never strobing, <= 0.26 HDR cap).
// - Exact 0-byte `reducedMotion` freeze into a calm static crimson-violet tendril & sapphire plume.
// - Dual `shader-f16` (`us_f`/`us_vec3`) + `f32`, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`.

// Set to true on read-only-depth `sharedColorPass` pipelines where `depthCompare: 'greater-equal'`
// rejects foreground terrain (`sceneDepth > 1e-6`) in HW Early-Z without per-pixel `textureLoad`.
override US_HW_DEPTH: bool = false;

struct UpperSpritesParams {
  camFwd: vec4<f32>,      // xyz, tanHalfY
  camRight: vec4<f32>,    // xyz, tanHalfX
  camUp: vec4<f32>,       // xyz, stormAzimuthRad
  params: vec4<f32>,      // strength, animTimeS, seedPhase, maxHdr
  habitat: vec4<f32>,     // modeFlag (0=open-ring, 1=option-b), bandPairs, camSNorm, reducedFlag
  cyl: vec4<f32>,         // u0OverR, rc, halfWOverR, nightDepth
  band: vec4<f32>,        // minRayZ, maxRayZ, invWidth, invHeight
  storm01: vec4<f32>,     // cos(az0), sin(az0), cos(az1), sin(az1)
  storm2: vec4<f32>,      // cos(az2), sin(az2), airFactor, pad
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> us: UpperSpritesParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

fn us_ndc_y_for_z(
  fz: f32,
  uz: f32,
  uz2: f32,
  tanY: f32,
  xSqPlus1: f32,
  targetZ: f32,
) -> f32 {
  let a = uz2 - targetZ * targetZ;
  let bHalf = fz * uz;
  let c = fz * fz - targetZ * targetZ * xSqPlus1;
  let disc = bHalf * bHalf - a * c;
  if (disc <= 0.0) {
    return select(-1.0, 1.0, fz <= 0.0);
  }
  return clamp((-bHalf + sqrt(disc)) / (a * max(tanY, 1e-4)), -1.0, 1.0);
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  let depthDims = textureDimensions(depthTex, 0);
  let depthMissing = (depthDims.x | depthDims.y) == 0u;
  if (depthMissing) {
    var emptyOut: VsOut;
    emptyOut.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    emptyOut.uv = vec2<f32>(0.0);
    return emptyOut;
  }

  var ndcYLo: f32 = -1.0;
  var ndcYHi: f32 = 1.0;
  let uz = us.camUp.z;
  if (abs(us.camRight.z) <= 1e-4 && uz > 0.02) {
    let fz = us.camFwd.z;
    let tanY = us.camFwd.w;
    let tanX = us.camRight.w;
    let uz2 = uz * uz;
    let zLo = select(us.band.x, 0.04, us.habitat.x > 0.5);
    let zHi = select(us.band.y, 0.78, us.habitat.x > 0.5);
    let pad = 2.0 * us.band.w;
    if (uz2 > zLo * zLo + 1e-4) {
      let yLo = us_ndc_y_for_z(fz, uz, uz2, tanY, 1.0, zLo);
      ndcYLo = max(yLo - pad, -1.0);
    }
    if (uz2 > zHi * zHi + 1e-4) {
      let yHi = us_ndc_y_for_z(fz, uz, uz2, tanY, 1.0 + tanX * tanX, zHi);
      ndcYHi = min(yHi + pad, 1.0);
    }
    if (ndcYLo >= ndcYHi) {
      ndcYLo = -1.0;
      ndcYHi = -1.0;
    }
  }

  var qx: f32 = -1.0;
  var qy: f32 = ndcYLo;
  switch vid {
    case 0u: { qx = -1.0; qy = ndcYLo; }
    case 1u: { qx =  1.0; qy = ndcYLo; }
    case 2u: { qx =  1.0; qy = ndcYHi; }
    case 3u: { qx = -1.0; qy = ndcYLo; }
    case 4u: { qx =  1.0; qy = ndcYHi; }
    default: { qx = -1.0; qy = ndcYHi; }
  }

  var out: VsOut;
  out.pos = vec4<f32>(qx, qy, select(0.0, 1e-6, US_HW_DEPTH), 1.0);
  out.uv = vec2<f32>(qx * 0.5 + 0.5, 0.5 - qy * 0.5);
  return out;
}

fn clampUpperSpritesHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  if (!(maxHdr > 0.0) || !(maxHdr <= 1e20)) {
    return vec3<f32>(0.0);
  }
  let safeR = select(0.0, raw.r, raw.r > 0.0 && raw.r <= 1e20);
  let safeG = select(0.0, raw.g, raw.g > 0.0 && raw.g <= 1e20);
  let safeB = select(0.0, raw.b, raw.b > 0.0 && raw.b <= 1e20);
  let safe = vec3<f32>(safeR, safeG, safeB);
  let peak = max(safe.r, max(safe.g, safe.b));
  return select(safe, safe * (maxHdr / max(peak, 1e-6)), peak > maxHdr);
}

const US_TWO_PI: f32 = 6.28318530718;
const US_INV_TWO_PI: f32 = 0.15915494309;

// Analytic O(1) O'Neill Option B barrel Window Strip mask matching `upperSpritesWindowMask` in model.ts.
fn us_oneill_window_mask(ray: vec3<f32>) -> f32 {
  let u0OverR = us.cyl.x;
  let rc = us.cyl.y;
  let halfWOverR = us.cyl.z;
  let bandPairs = us.habitat.y;
  let camSNorm = us.habitat.z;

  let a = ray.x * ray.x + ray.z * ray.z;
  if (a <= 1e-8) {
    return 0.0;
  }
  let b = -rc * ray.z;
  let c = rc * rc - 1.0;
  let disc = b * b - a * c;
  if (disc <= 0.0) {
    return 0.0;
  }
  let tBarrel = (-b + sqrt(disc)) / a;
  if (tBarrel <= 0.0) {
    return 0.0;
  }

  let hitY = u0OverR + tBarrel * ray.y;
  let absHitY = abs(hitY);
  if (absHitY >= halfWOverR) {
    return 0.0;
  }

  let hitX = tBarrel * ray.x;
  let hitZ = -rc + tBarrel * ray.z;
  let dTheta = atan2(hitX, -hitZ);
  let sNorm = fract(camSNorm + dTheta * US_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0.0;
  }

  let winIn = smoothstep(0.508, 0.532, bandPhase);
  let winOut = 1.0 - smoothstep(0.968, 0.992, bandPhase);
  let capEdge = 1.0 - smoothstep(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0.0, 1.0);
}

// Evaluates one nocturnal mesospheric Red Sprite + Sapphire Blue Jet column at azimuth basis (cosAz, sinAz).
// All bloom cycles stay strictly <= 0.22 Hz (WCAG 2.3.1 calm slow bloom-and-fade, never strobing).
fn eval_sprite_sector(
  horizDir: vec2<f32>,
  elevZ: f32,
  cosAz: f32,
  sinAz: f32,
  cycleHz: f32,
  phaseOffset: f32,
  jetShift: f32,
  animTimeS: f32,
  reducedFlag: f32,
) -> us_vec3 {
  let along = horizDir.x * cosAz + horizDir.y * sinAz;
  // Fast back-hemisphere / wide-azimuth rejection (~+-20 deg around storm column).
  if (along < 0.92) {
    return us_vec3(us_f(0.0));
  }
  let crossAz = horizDir.y * cosAz - horizDir.x * sinAz;
  let absAz = abs(crossAz);
  if (absAz > 0.28) {
    return us_vec3(us_f(0.0));
  }

  // Smooth WCAG 2.3.1 bloom-and-fade envelope (<= 0.22 Hz). Under reducedMotion, locks to calm static silhouette.
  let wave = 0.5 + 0.5 * sin(animTimeS * (US_TWO_PI * cycleHz) + phaseOffset);
  let smoothBloom = smoothstep(0.18, 0.96, wave);
  let spriteEnv = mix(0.28 + 0.72 * smoothBloom * smoothBloom, 0.88, reducedFlag);

  let jetWave = 0.5 + 0.5 * sin(animTimeS * (US_TWO_PI * (cycleHz * 0.85)) + phaseOffset + 1.4);
  let smoothJet = smoothstep(0.22, 0.95, jetWave);
  let jetEnv = mix(0.24 + 0.76 * smoothJet * smoothJet, 0.82, reducedFlag);

  // 1) Diffuse mesospheric ruby-crimson sprite halo pancake (`elevZ ~ 0.24..0.36`).
  let haloZ = (elevZ - 0.295) * 16.5;
  let haloA = crossAz * 7.8;
  let haloR2 = haloZ * haloZ + haloA * haloA;
  let haloGlow = (1.0 - smoothstep(0.0, 1.8, haloR2)) * 0.42;

  // 2) Bright ruby-scarlet carrot/jellyfish sprite crown (`elevZ ~ 0.20..0.31`).
  let crownZ = (elevZ - 0.255) * 20.0;
  let crownA = crossAz * 14.0;
  let crownR2 = crownZ * crownZ + crownA * crownA;
  let crownCore = (1.0 - smoothstep(0.0, 1.35, crownR2)) * 0.92;

  // 3) Delicate downward-branching crimson-to-violet hair tendrils (`elevZ ~ 0.12..0.26`).
  let tendrilBand = smoothstep(0.11, 0.18, elevZ) * (1.0 - smoothstep(0.24, 0.30, elevZ));
  let tendrilEnvA = 1.0 - smoothstep(0.012, 0.135, absAz);
  let bend = 0.012 * sin(elevZ * 34.0 + phaseOffset) * (0.26 - elevZ) * 8.0;
  let tCoord = (crossAz + bend) * 68.0;
  let fil1 = 0.5 + 0.5 * cos(tCoord + phaseOffset);
  let fil2 = 0.5 + 0.5 * cos(tCoord * 1.73 - elevZ * 26.0 + phaseOffset * 1.9);
  let filSharp = smoothstep(0.32, 0.96, fil1 * 0.62 + fil2 * 0.38);
  let tendrils = tendrilBand * tendrilEnvA * filSharp * 0.78;

  // Vertical crimson -> electric violet transition along lower tendrils.
  let violetMix = 1.0 - smoothstep(0.13, 0.23, elevZ);
  let rubyCol = us_vec3(us_f(1.0), us_f(0.16), us_f(0.25));
  let haloCol = us_vec3(us_f(0.92), us_f(0.13), us_f(0.32));
  let violetCol = us_vec3(us_f(0.48), us_f(0.22), us_f(0.92));
  let tendrilCol = mix(rubyCol, violetCol, us_f(violetMix));

  let spriteRgb =
    (haloCol * us_f(haloGlow) + rubyCol * us_f(crownCore) + tendrilCol * us_f(tendrils)) *
    us_f(spriteEnv);

  // 4) Sapphire Blue Jet rising as a narrow flaring cone from distant storm cloud top (`elevZ ~ 0.05..0.20`).
  let jetAz = crossAz - jetShift;
  let jetH = clamp((elevZ - 0.048) / 0.145, 0.0, 1.0);
  let jetBand = smoothstep(0.042, 0.072, elevZ) * (1.0 - smoothstep(0.155, 0.215, elevZ));
  let coneHalfW = 0.011 + 0.036 * jetH;
  let jetCore = 1.0 - smoothstep(coneHalfW * 0.22, coneHalfW, abs(jetAz));
  let jetRib = 0.78 + 0.22 * (0.5 + 0.5 * cos(jetAz * 120.0 + phaseOffset));
  let jetShape = jetBand * jetCore * jetCore * jetRib;

  let sapphireBase = us_vec3(us_f(0.16), us_f(0.42), us_f(1.0));
  let sapphireTip = us_vec3(us_f(0.42), us_f(0.56), us_f(1.0));
  let jetCol = mix(sapphireBase, sapphireTip, us_f(jetH));
  let jetRgb = jetCol * us_f(jetShape * 0.88 * jetEnv);

  return spriteRgb + jetRgb;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let strength = us.params.x;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  // Reconstruct camera ray in Arcward local frame (x=s, y=u, z=up).
  let ndcX = in.uv.x * 2.0 - 1.0;
  let ndcY = 1.0 - in.uv.y * 2.0;
  let rawRay =
    us.camFwd.xyz +
    us.camRight.xyz * (ndcX * us.camRight.w) +
    us.camUp.xyz * (ndcY * us.camFwd.w);
  let rawRayLen2 = dot(rawRay, rawRay);
  if (!(rawRayLen2 > 1e-12) || !(rawRayLen2 <= 1e20)) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let ray = rawRay * inverseSqrt(rawRayLen2);

  let isOptionB = us.habitat.x > 0.5;
  var habitatMask: f32 = 1.0;
  var elevZ: f32 = ray.z;

  // Fast early-outs strictly BEFORE `textureLoad(depthTex)`.
  if (isOptionB) {
    // Skip O'Neill cylinder intersection completely outside the vertical sky elevation window.
    if (ray.z < 0.04 || ray.z > 0.78) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
    habitatMask = us_oneill_window_mask(ray);
    if (habitatMask <= 0.0) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
    // Map upper sky elevation seen through the Option B barrel Window Strip cleanly into the sprite band.
    elevZ = 0.04 + (ray.z - 0.04) * (0.38 / 0.74);
  } else {
    if (ray.z < us.band.x || ray.z > us.band.y) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
  }

  let hLenSq = ray.x * ray.x + ray.y * ray.y;
  if (hLenSq <= 1e-6) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  // Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` means foreground terrain/geometry -> 0 bleed).
  if (!US_HW_DEPTH) {
    let dims = textureDimensions(depthTex);
    let pix = vec2<i32>(
      clamp(i32(in.pos.x), 0, max(i32(dims.x) - 1, 0)),
      clamp(i32(in.pos.y), 0, max(i32(dims.y) - 1, 0)),
    );
    let sceneDepth = textureLoad(depthTex, pix, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
  }

  let invHLen = inverseSqrt(hLenSq);
  let horizDir = vec2<f32>(ray.x * invHLen, ray.y * invHLen);

  let animTimeS = us.params.y;
  let seedPhase = us.params.z;
  let maxHdr = us.params.w;
  let reducedFlag = us.habitat.w;

  // Soft vertical envelope near horizon & upper mesosphere ceiling so edges never clip abruptly.
  let bandEnv = smoothstep(0.04, 0.075, elevZ) * (1.0 - smoothstep(0.36, 0.42, elevZ));

  // 3 serene storm sectors around the nocturnal horizon (all cycle frequencies strictly <= 0.22 Hz).
  var accum = eval_sprite_sector(
    horizDir,
    elevZ,
    us.storm01.x,
    us.storm01.y,
    0.16,
    seedPhase,
    0.045,
    animTimeS,
    reducedFlag,
  );
  accum += eval_sprite_sector(
    horizDir,
    elevZ,
    us.storm01.z,
    us.storm01.w,
    0.19,
    seedPhase + 2.094,
    -0.052,
    animTimeS,
    reducedFlag,
  ) * us_f(0.84);
  accum += eval_sprite_sector(
    horizDir,
    elevZ,
    us.storm2.x,
    us.storm2.y,
    0.13,
    seedPhase + 4.188,
    0.038,
    animTimeS,
    reducedFlag,
  ) * us_f(0.76);

  let scale = clamp(strength, 0.0, 2.0) * habitatMask * bandEnv * maxHdr;
  let rgb = clampUpperSpritesHdr(vec3<f32>(accum) * scale, maxHdr);
  return vec4<f32>(rgb, 0.0);
}
