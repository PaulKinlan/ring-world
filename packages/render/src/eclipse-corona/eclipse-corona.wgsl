// Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim fragment pass (?flags=eclipse-corona).
// - Fast solar-cone (`cosSun < 0.94`), horizon (`open-ring`), and analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` discarded) for zero foreground bleed.
// - Luminous ruby-rose chromospheric prominence arc + pearlescent golden Diamond-Ring bead + delicate
//   radial silver-blue coronal streamers capped cleanly at <= 0.36 HDR.
// - Dual `shader-f16` (`ec_f`/`ec_vec3`) + `f32`, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`.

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
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32((vid >> 1u) & 1u) * 4 - 1);
  var out: VsOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

const EC_INV_TWO_PI: f32 = 0.15915494309;
const EC_LIMB_RAD: f32 = 0.022;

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

  // 3) Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` means foreground terrain/geometry -> 0 bleed).
  let dims = textureDimensions(depthTex);
  let pix = vec2<i32>(
    clamp(i32(in.pos.x), 0, max(i32(dims.x) - 1, 0)),
    clamp(i32(in.pos.y), 0, max(i32(dims.y) - 1, 0)),
  );
  let sceneDepth = textureLoad(depthTex, pix, 0);
  if (sceneDepth > 1e-6) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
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
  let diamondWeight = ec.camUp.w;
  let strength = ec.sunDir.w;
  let maxHdr = ec.sunUp.w;

  // Angular alignment to the emerging Diamond-Ring contact limb (`-1..+1`).
  let invR = select(0.0, 1.0 / r, r > 1e-5);
  let limbAlign = (u * beadCos + v * beadSin) * invR;

  // A) Ruby-Rose Chromospheric Prominence Arc hugging the emerging limb (`r ~ EC_LIMB_RAD`).
  let chromoOffset = abs(r - EC_LIMB_RAD * 1.15);
  let chromoRing = 1.0 - smoothstep(0.001, 0.024, chromoOffset);
  let chromoArcMask = smoothstep(-0.45, 0.7, limbAlign);
  let promTongues =
    0.72 +
    0.28 * (0.5 + 0.5 * sin(phi * 9.0 + seedPhase)) *
    (0.65 + 0.35 * cos(phi * 17.0 - animPhase * 0.7));
  let chromoWeight = chromoRing * chromoRing * chromoArcMask * promTongues * 1.45;

  // B) Pearlescent Golden Diamond-Ring Bead right on the emerging contact point `(EC_LIMB_RAD * beadDir)`.
  let duBead = u - EC_LIMB_RAD * beadCos;
  let dvBead = v - EC_LIMB_RAD * beadSin;
  let dBead2 = duBead * duBead + dvBead * dvBead;
  let beadCore = 1.0 - smoothstep(0.0, 0.00055, dBead2);
  let beadHalo = 1.0 - smoothstep(0.0, 0.0042, dBead2);
  // Subtle tangential diffraction flare wings sweeping across the Diamond-Ring jewel.
  let tangDist = abs(-duBead * beadSin + dvBead * beadCos);
  let radDist = abs(duBead * beadCos + dvBead * beadSin);
  let flareCross =
    (1.0 - smoothstep(0.0, 0.008, radDist)) * (1.0 - smoothstep(0.0, 0.095, tangDist)) * 0.45 +
    (1.0 - smoothstep(0.0, 0.009, tangDist)) * (1.0 - smoothstep(0.0, 0.065, radDist)) * 0.3;
  let diamondGlow = (beadCore * 1.15 + beadHalo * beadHalo * 0.65 + flareCross) * (0.35 + 0.65 * diamondWeight);

  // C) Delicate Radial Pearlescent Silver-Blue Coronal Streamers (`r ~ EC_LIMB_RAD .. 0.32 rad`).
  let outsideDisc = smoothstep(EC_LIMB_RAD * 0.78, EC_LIMB_RAD * 1.12, r);
  let rNorm = max(0.0, r - EC_LIMB_RAD);
  let radialFalloff = 1.0 / (1.0 + rNorm * rNorm * 220.0 + rNorm * 14.0);
  // Equatorial helmet-streamer elongation + fine multi-lobe harmonic coronal rays.
  let eqElong = 0.72 + 0.28 * (0.5 + 0.5 * cos(phi * 2.0 - seedPhase * 0.5));
  let rayLobe1 = 0.5 + 0.5 * cos(phi * 8.0 + seedPhase + animPhase * 0.12);
  let rayLobe2 = 0.5 + 0.5 * cos(phi * 14.0 - seedPhase * 1.7 - animPhase * 0.09);
  let rayLobe3 = 0.5 + 0.5 * cos(phi * 23.0 + seedPhase * 0.9);
  let streamerTex = 0.42 + 0.58 * (rayLobe1 * 0.48 + rayLobe2 * 0.32 + rayLobe3 * 0.2);
  let coneFade = smoothstep(0.94, 0.972, cosSun);
  let coronaWeight = outsideDisc * radialFalloff * eqElong * streamerTex * coneFade * 0.85;

  let chromoCol = ec_vec3(ec_f(1.0), ec_f(0.2), ec_f(0.42));   // ruby-rose H-alpha chromosphere
  let diamondCol = ec_vec3(ec_f(1.0), ec_f(0.93), ec_f(0.76)); // pearlescent golden Diamond-Ring bead
  let coronaCol = ec_vec3(ec_f(0.76), ec_f(0.87), ec_f(1.0));  // silky silver-blue coronal streamers

  let accum =
    chromoCol * ec_f(chromoWeight) +
    diamondCol * ec_f(diamondGlow) +
    coronaCol * ec_f(coronaWeight);

  let scale = strength * habitatMask * maxHdr;
  let rgb = min(vec3<f32>(accum) * scale, vec3<f32>(maxHdr));
  return vec4<f32>(rgb, 0.0);
}
