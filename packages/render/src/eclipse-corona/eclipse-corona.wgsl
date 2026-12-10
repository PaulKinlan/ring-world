// Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim fragment pass (?flags=eclipse-corona).
// - Fast solar-cone (`cosSun < 0.94`), horizon (`open-ring`), and analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` discarded) for zero foreground bleed.
// - Luminous ruby-rose chromospheric prominence arc + pearlescent golden Diamond-Ring bead + delicate
//   radial silver-blue coronal streamers capped cleanly at <= 0.36 HDR.
// - Dual `shader-f16` (`ec_f`/`ec_vec3`) + `f32`, EC_HW_DEPTH hardware Early-Z (`greater-equal`)
//   with VS `textureDimensions(depthTex, 0)` + exact solar-cone bbox, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`.

override EC_HW_DEPTH: bool = false;

struct EclipseCoronaParams {
  camFwd: vec4<f32>,      // xyz, tanHalfY
  camRight: vec4<f32>,    // xyz, tanHalfX
  camUp: vec4<f32>,       // xyz, diamondWeight
  sunDir: vec4<f32>,      // xyz, strength
  sunRight: vec4<f32>,    // xyz, animPhase
  sunUp: vec4<f32>,       // xyz, maxHdr
  habitat: vec4<f32>,     // modeFlag (0=open-ring, 1=option-b), bandPairs, camSNorm, seedPhase
  cyl: vec4<f32>,         // u0OverR, rc, halfWOverR, beadAngleRad
  extra: vec4<f32>,       // cos(beadAngle), sin(beadAngle), clarity, sunVisible
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ec: EclipseCoronaParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var clipZ = 0.0;
  if (EC_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      clipZ = -1.0;
    }
  }
  var x0 = -1.0;
  var x1 = 1.0;
  var y0 = -1.0;
  var y1 = 1.0;
  let tx = ec.camRight.w;
  let ty = ec.camFwd.w;
  let cx = dot(ec.sunDir.xyz, ec.camRight.xyz);
  let cy = dot(ec.sunDir.xyz, ec.camUp.xyz);
  let cz = dot(ec.sunDir.xyz, ec.camFwd.xyz);
  let cosMax = 0.938;
  let sinMax = 0.34663526;
  if (cz > sinMax + 0.02 && tx > 1e-5 && ty > 1e-5) {
    let denom = cz * cz - sinMax * sinMax;
    let dx = sinMax * sqrt(max(cosMax * cosMax - cy * cy, 0.0));
    let dy = sinMax * sqrt(max(cosMax * cosMax - cx * cx, 0.0));
    x0 = clamp(((cx * cz - dx) / denom) / tx, -1.0, 1.0);
    x1 = clamp(((cx * cz + dx) / denom) / tx, -1.0, 1.0);
    y0 = clamp(((cy * cz - dy) / denom) / ty, -1.0, 1.0);
    y1 = clamp(((cy * cz + dy) / denom) / ty, -1.0, 1.0);
  }
  var x = x0;
  var y = y0;
  if (x1 <= x0 || y1 <= y0) {
    x = -2.0;
    y = -2.0;
    clipZ = -1.0;
  } else if (vid == 1u) {
    x = 2.0 * x1 - x0;
  } else if (vid == 2u) {
    y = 2.0 * y1 - y0;
  }
  var out: VsOut;
  out.pos = vec4<f32>(x, y, clipZ, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

const EC_INV_TWO_PI: f32 = 0.15915494309;
const EC_LIMB_RAD: f32 = 0.022;

// Metal-3-fast-math-safe ordered-comparison NaN/Inf stripping + hue-preserving HDR peak cap.
fn clampEclipseCoronaHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.0, min(maxHdr, 64.0), maxHdr >= 0.0);
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safe = min(nonNeg, vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

// Analytic O(1) O'Neill Option B barrel Window Strip mask matching `eclipseCoronaWindowMask` in model.ts.
fn ec_oneill_window_mask(ray: vec3<f32>) -> f32 {
  let u0OverR = ec.cyl.x;
  let rc = ec.cyl.y;
  let halfWOverR = ec.cyl.z;
  let bandPairs = ec.habitat.y;
  let camSNorm = ec.habitat.z;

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
  let sNorm = fract(camSNorm + dTheta * EC_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0.0;
  }

  let winIn = smoothstep(0.508, 0.532, bandPhase);
  let winOut = 1.0 - smoothstep(0.968, 0.992, bandPhase);
  let capEdge = 1.0 - smoothstep(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0.0, 1.0);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct camera ray in Arcward local frame (x=s, y=u, z=up).
  let ndcX = in.uv.x * 2.0 - 1.0;
  let ndcY = 1.0 - in.uv.y * 2.0;
  let rawRay =
    ec.camFwd.xyz +
    ec.camRight.xyz * (ndcX * ec.camRight.w) +
    ec.camUp.xyz * (ndcY * ec.camFwd.w);
  let ray = normalize(rawRay);

  // 1) Fast solar-cone early-out strictly BEFORE `textureLoad(depthTex)`.
  let cosSun = dot(ray, ec.sunDir.xyz);
  if (cosSun < 0.94) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let isOptionB = ec.habitat.x > 0.5;
  var habitatMask: f32 = 1.0;
  // 2) Fast horizon (`open-ring`) or analytic O(1) Option B barrel early-out BEFORE `textureLoad(depthTex)`.
  if (isOptionB) {
    habitatMask = ec_oneill_window_mask(ray);
    if (habitatMask <= 0.0) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
  } else {
    if (ray.z < 0.005) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
    habitatMask = smoothstep(0.005, 0.045, ray.z);
  }

  // 3) Strictly open-sky reversed-Z depth gate when hardware Early-Z is inactive (`sceneDepth > 1e-6` -> 0 bleed).
  if (!EC_HW_DEPTH) {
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

  // Tangent-plane polar coordinates around the eclipsed solar disc.
  let u = dot(ray, ec.sunRight.xyz);
  let v = dot(ray, ec.sunUp.xyz);
  let r = length(vec2<f32>(u, v));
  let phi = atan2(v, u);

  let seedPhase = ec.habitat.w;
  let animPhase = ec.sunRight.w;
  let beadCos = ec.extra.x;
  let beadSin = ec.extra.y;
  let diamondWeight = clamp(select(0.0, ec.camUp.w, ec.camUp.w >= 0.0), 0.0, 1.0);
  let strength = clamp(select(0.0, ec.sunDir.w, ec.sunDir.w >= 0.0), 0.0, 4.0);
  let maxHdr = select(0.0, min(ec.sunUp.w, 64.0), ec.sunUp.w >= 0.0);

  // Angular alignment to the emerging Diamond-Ring contact limb (`-1..+1`).
  // Compute in f32 before casting to ec_f so `1.0 / r` never overflows f16 (>65504) near solar center.
  let limbAlignF = clamp(select(0.0, (u * beadCos + v * beadSin) / r, r > 1e-4), -1.0, 1.0);
  let limbAlign = ec_f(limbAlignF);

  // A) Ruby-Rose Chromospheric Prominence Arc hugging the emerging limb (`r ~ EC_LIMB_RAD`).
  let chromoOffset = ec_f(abs(r - EC_LIMB_RAD * 1.15));
  let chromoRing = ec_f(1.0) - smoothstep(ec_f(0.001), ec_f(0.024), chromoOffset);
  let chromoArcMask = smoothstep(ec_f(-0.45), ec_f(0.7), limbAlign);
  let pSin9 = ec_f(sin(phi * 9.0 + seedPhase));
  let pCos17 = ec_f(cos(phi * 17.0 - animPhase * 0.7));
  let promTongues =
    ec_f(0.72) +
    ec_f(0.28) * (ec_f(0.5) + ec_f(0.5) * pSin9) *
    (ec_f(0.65) + ec_f(0.35) * pCos17);
  let chromoWeight = chromoRing * chromoRing * chromoArcMask * promTongues * ec_f(1.45);

  // B) Pearlescent Golden Diamond-Ring Bead right on the emerging contact point `(EC_LIMB_RAD * beadDir)`.
  let duBead = u - EC_LIMB_RAD * beadCos;
  let dvBead = v - EC_LIMB_RAD * beadSin;
  let dBead2 = duBead * duBead + dvBead * dvBead;
  let beadCore = ec_f(1.0 - smoothstep(0.0, 0.00055, dBead2));
  let beadAura = ec_f(1.0 - smoothstep(0.0, 0.0042, dBead2));
  // Subtle tangential diffraction flare wings sweeping across the Diamond-Ring jewel.
  let tangDist = ec_f(abs(-duBead * beadSin + dvBead * beadCos));
  let radDist = ec_f(abs(duBead * beadCos + dvBead * beadSin));
  let flareCross =
    (ec_f(1.0) - smoothstep(ec_f(0.0), ec_f(0.008), radDist)) *
      (ec_f(1.0) - smoothstep(ec_f(0.0), ec_f(0.095), tangDist)) * ec_f(0.45) +
    (ec_f(1.0) - smoothstep(ec_f(0.0), ec_f(0.009), tangDist)) *
      (ec_f(1.0) - smoothstep(ec_f(0.0), ec_f(0.065), radDist)) * ec_f(0.3);
  let diamondGlow =
    (beadCore * ec_f(1.15) + beadAura * beadAura * ec_f(0.65) + flareCross) *
    ec_f(0.35 + 0.65 * diamondWeight);

  // C) Delicate Radial Pearlescent Silver-Blue Coronal Streamers (`r ~ EC_LIMB_RAD .. 0.32 rad`).
  let outsideDisc = smoothstep(ec_f(EC_LIMB_RAD * 0.78), ec_f(EC_LIMB_RAD * 1.12), ec_f(r));
  let rNorm = max(0.0, r - EC_LIMB_RAD);
  let radialFalloff = ec_f(1.0 / (1.0 + rNorm * rNorm * 220.0 + rNorm * 14.0));
  // Equatorial helmet-streamer elongation + fine multi-lobe harmonic coronal rays.
  let eqElong = ec_f(0.72) + ec_f(0.28) * (ec_f(0.5) + ec_f(0.5) * ec_f(cos(phi * 2.0 - seedPhase * 0.5)));
  let rayLobe1 = ec_f(0.5) + ec_f(0.5) * ec_f(cos(phi * 8.0 + seedPhase + animPhase * 0.12));
  let rayLobe2 = ec_f(0.5) + ec_f(0.5) * ec_f(cos(phi * 14.0 - seedPhase * 1.7 - animPhase * 0.09));
  let rayLobe3 = ec_f(0.5) + ec_f(0.5) * ec_f(cos(phi * 23.0 + seedPhase * 0.9));
  let streamerTex = ec_f(0.42) + ec_f(0.58) * (rayLobe1 * ec_f(0.48) + rayLobe2 * ec_f(0.32) + rayLobe3 * ec_f(0.2));
  let coneFade = smoothstep(ec_f(0.94), ec_f(0.972), ec_f(cosSun));
  let coronaWeight = outsideDisc * radialFalloff * eqElong * streamerTex * coneFade * ec_f(0.85);

  let chromoCol = ec_vec3(ec_f(1.0), ec_f(0.2), ec_f(0.42));   // ruby-rose H-alpha chromosphere
  let diamondCol = ec_vec3(ec_f(1.0), ec_f(0.93), ec_f(0.76)); // pearlescent golden Diamond-Ring bead
  let coronaCol = ec_vec3(ec_f(0.76), ec_f(0.87), ec_f(1.0));  // silky silver-blue coronal streamers

  let accum =
    chromoCol * chromoWeight +
    diamondCol * diamondGlow +
    coronaCol * coronaWeight;

  let scale = strength * clamp(habitatMask, 0.0, 1.0) * maxHdr;
  let rgb = clampEclipseCoronaHdr(vec3<f32>(accum) * scale, maxHdr);
  return vec4<f32>(rgb, 0.0);
}
