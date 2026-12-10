// M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow
// (`?flags=shelter-hearth`, order 311 = PASS_ORDER.clouds + 1).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Power-free math (zero power calls, zero derivatives), strictly ordered smoothstep(lo < hi),
// strict vacuum honesty (zero combustion smoke/sparks when vacuumMode > 0.5 -> warm electric
// induction beacon glow only), WCAG-calm hue-preserving HDR cap (<= 0.85), reversed-Z depth
// test, and exact 0-byte reducedMotion freeze when animTimeS == 0.

const SH_TAU: f32 = 6.283185307179586;

fn safeShNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 <= 1e-10) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn clampShelterHearthHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32> {
  let clean = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safeCap = clamp(select(0.85, hdrCap, hdrCap >= 0.1), 0.1, 64.0);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > safeCap) {
    return clean * (safeCap / peak);
  }
  return clean;
}

struct ShelterHearthUniforms {
  // (animTimeS, altFade, hdrCap, skyLight)
  motion: vec4<f32>,
  // (camRightX, camRightY, camRightZ, sinPitch)
  camRight: vec4<f32>,
  // (camUpX, camUpY, camUpZ, reducedMotion)
  camUp: vec4<f32>,
  // (windS, windU, starR, starG)
  windStar: vec4<f32>,
  // (starB, camH, ringRadiusM, airDensity)
  env: vec4<f32>,
}

struct ShelterHearthInstance {
  // (deltaS, deltaU, baseH, radiusM)
  posRadius: vec4<f32>,
  // (plumeHeightM, combustionWarmth, beaconIntensity, smokeDensity)
  thermal: vec4<f32>,
  // (phase01, vacuumMode, seed01, distFade)
  state: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: ShelterHearthUniforms;
@group(0) @binding(2) var<storage, read> instances: array<ShelterHearthInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (u in [-1, 1], v in [0, 1], distFade, vacuumMode)
  @location(0) uvState: shvec4,
  // (combustionWarmth, beaconIntensity, smokeDensity, phase01)
  @location(1) thermal: shvec4,
  // (seed01, windDriftNorm, aspectRatio, 0)
  @location(2) @interpolate(flat) aux: shvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  // Two-triangle vertical cylindrical billboard quad: lx in [-1, 1], vy in [0, 1].
  var lx: f32 = -1.0;
  var vy: f32 = 0.0;
  switch vid {
    case 0u: { lx = -1.0; vy = 0.0; }
    case 1u: { lx =  1.0; vy = 0.0; }
    case 2u: { lx =  1.0; vy = 1.0; }
    case 3u: { lx = -1.0; vy = 0.0; }
    case 4u: { lx =  1.0; vy = 1.0; }
    default: { lx = -1.0; vy = 1.0; }
  }

  let deltaS = inst.posRadius.x;
  let deltaU = inst.posRadius.y;
  let baseH = inst.posRadius.z;
  let radiusM = max(1.0, inst.posRadius.w);
  let plumeHeightM = max(4.0, inst.thermal.x);
  let vacuumMode = inst.state.y;
  let camH = u.env.y;
  let ringR = u.env.z;

  // In vacuum there is no tall combustion smoke plume; tighten quad height around the beacon dome
  // so fragment fill stays lean on Metal 3 while preserving the full electric induction halo.
  let activeHeightM = mix(plumeHeightM, max(radiusM * 2.2, 6.5), step(0.5, vacuumMode));
  let halfWidthM = radiusM * mix(1.35, 1.05, step(0.5, vacuumMode));

  let baseRel = cylinderCamRelPos(deltaS, deltaU, baseH - radiusM * 0.25, camH, ringR);
  let localUp = safeShNorm3(cylinderRotateNormal(vec3<f32>(0.0, 0.0, 1.0), deltaS, ringR), vec3<f32>(0.0, 0.0, 1.0));
  let camRight = safeShNorm3(u.camRight.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let camUp = safeShNorm3(u.camUp.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let tiltBlend = 0.22 * abs(u.camRight.w);
  let billUp = safeShNorm3(mix(localUp, camUp, tiltBlend), localUp);

  // Gentle wind bend for atmospheric smoke plumes (strictly 0 in vacuum or when wind is calm).
  let windVec = vec2<f32>(u.windStar.x, u.windStar.y);
  let windProj = clamp(dot(windVec, camRight.xy) * 0.16, -0.85, 0.85) * (1.0 - vacuumMode);
  let bendX = windProj * halfWidthM * vy * vy;

  let worldRel = baseRel + camRight * (lx * halfWidthM + bendX) + billUp * (vy * activeHeightM);
  let distFade = clamp(inst.state.w * u.motion.y, 0.0, 64.0);
  let safeAspect = clamp(activeHeightM / max(1.0, halfWidthM * 2.0), 0.0, 64.0);

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(worldRel, 1.0);
  out.uvState = shvec4(
    shf16(clamp(lx, -64.0, 64.0)),
    shf16(clamp(vy, 0.0, 64.0)),
    shf16(distFade),
    shf16(clamp(vacuumMode, 0.0, 64.0)),
  );
  out.thermal = shvec4(
    shf16(clamp(inst.thermal.y, 0.0, 64.0)),
    shf16(clamp(inst.thermal.z, 0.0, 64.0)),
    shf16(clamp(inst.thermal.w, 0.0, 64.0)),
    shf16(clamp(inst.state.x, 0.0, 64.0)),
  );
  out.aux = shvec4(
    shf16(clamp(inst.state.z, 0.0, 64.0)),
    shf16(clamp(windProj, -64.0, 64.0)),
    shf16(safeAspect),
    shf16(0.0),
  );
  return out;
}

// Fast algebraic 2D hash (f32 coordinates for crisp drift-free ember sparkle).
fn shHash21(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(123.34, 456.21));
  let r = q + dot(q, q + vec2<f32>(45.32));
  return fract(r.x * r.y);
}

// Rising ember spark layer inside the warm thermal updraft column.
fn shEmberLayer(
  lx: f32,
  vy: f32,
  t: f32,
  seed: f32,
  cols: f32,
  rows: f32,
  riseSpeed: f32,
) -> f32 {
  let sway = 0.08 * sin(vy * 9.0 - t * 0.9 + seed * SH_TAU);
  let gx = (lx + sway) * cols + seed * 17.3;
  let gy = vy * rows - t * riseSpeed + seed * 31.7;
  let cell = floor(vec2<f32>(gx, gy));
  let local = fract(vec2<f32>(gx, gy)) - vec2<f32>(0.5);
  let rnd = shHash21(cell + vec2<f32>(seed * 13.0, seed * 29.0));
  if (rnd < 0.78) {
    return 0.0;
  }
  let jitter = vec2<f32>(
    shHash21(cell + vec2<f32>(4.1, 9.7)) - 0.5,
    shHash21(cell + vec2<f32>(11.3, 2.9)) - 0.5,
  ) * 0.52;
  let d = length(local - jitter);
  let core = 1.0 - smoothstep(0.04, 0.22, d);
  let flicker = 0.72 + 0.28 * sin(t * 1.1 + rnd * SH_TAU);
  return core * core * flicker;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let lx = f32(in.uvState.x);
  let vy = f32(in.uvState.y);
  let distFade = f32(in.uvState.z);
  let vacuumMode = f32(in.uvState.w);

  if (distFade <= 0.002) {
    discard;
  }

  let combustionWarmth = f32(in.thermal.x) * (1.0 - step(0.5, vacuumMode));
  let beaconIntensity = f32(in.thermal.y);
  let smokeDensity = f32(in.thermal.z) * (1.0 - step(0.5, vacuumMode));
  let phaseTau = f32(in.thermal.w) * SH_TAU;
  let seed = f32(in.aux.x);
  let aspect = max(0.5, f32(in.aux.z));

  let t = u.motion.x;
  let hdrCap = u.motion.z;
  let skyLight = clamp(u.motion.w, 0.04, 1.5);
  let starCol = vec3<f32>(u.windStar.z, u.windStar.w, u.env.x);
  let nightBoost = 1.0 - smoothstep(0.08, 0.62, skyLight);

  // Soft lateral & top/bottom billboard fade so quad edges never clip.
  let edgeX = 1.0 - smoothstep(0.68, 0.99, abs(lx));
  let edgeTop = 1.0 - smoothstep(0.84, 0.995, vy);
  let edgeBot = smoothstep(0.0, 0.045, vy);
  let quadEnv = edgeX * edgeTop * edgeBot;
  if (quadEnv <= 0.001) {
    discard;
  }

  // Gentle WCAG-calm hearth breath (<= 0.22 Hz, strictly frozen when t == 0 for reducedMotion).
  let hearthBreath = 0.92 + 0.08 * sin(t * 1.25 + phaseTau);
  let beaconPulse = 0.95 + 0.05 * sin(t * 0.85 + phaseTau * 0.5);

  // 1. Warm Hearth Fire Dome & Glowing Bed (atmospheric combustion only; 0 in vacuum).
  let domeY = (vy - 0.11) * (aspect * 1.55);
  let domeR = length(vec2<f32>(lx * 1.35, domeY));
  let fireCore = (1.0 - smoothstep(0.05, 0.42, domeR)) * combustionWarmth * hearthBreath;
  let fireHalo = (1.0 - smoothstep(0.12, 0.92, domeR)) * combustionWarmth * hearthBreath;
  let fireHaloSoft = fireHalo * fireHalo;

  let emberCoreCol = shvec3(shf16(1.00), shf16(0.64), shf16(0.20));
  let emberHaloCol = shvec3(shf16(0.92), shf16(0.36), shf16(0.09));
  let fireRgb =
    emberCoreCol * shf16(clamp(fireCore * (0.48 + 0.28 * nightBoost), 0.0, 64.0)) +
    emberHaloCol * shf16(clamp(fireHaloSoft * (0.28 + 0.24 * nightBoost), 0.0, 64.0));

  // 2. Night-Shelter Beacon Glow (active in both atmosphere AND vacuum as electric induction glow).
  let beaconCenterY = mix(0.16, 0.36, step(0.5, vacuumMode));
  let beaconY = (vy - beaconCenterY) * (aspect * mix(1.35, 1.0, step(0.5, vacuumMode)));
  let beaconR = length(vec2<f32>(lx * 1.25, beaconY));
  let beaconCore = 1.0 - smoothstep(0.02, 0.22, beaconR);
  let beaconHalo = 1.0 - smoothstep(0.08, 0.86, beaconR);
  let beaconHaloSq = beaconHalo * beaconHalo;
  let beaconGain = beaconIntensity * beaconPulse * (0.42 + 0.58 * nightBoost);

  // Electric induction beacon in vacuum shifts slightly toward clean warm gold-amber.
  let beaconCoreAtmo = shvec3(shf16(1.00), shf16(0.84), shf16(0.46));
  let beaconCoreVac = shvec3(shf16(1.00), shf16(0.82), shf16(0.52));
  let beaconHaloAtmo = shvec3(shf16(0.96), shf16(0.58), shf16(0.20));
  let beaconHaloVac = shvec3(shf16(0.95), shf16(0.66), shf16(0.28));
  let vacMix = shf16(step(0.5, vacuumMode));
  let beaconRgb =
    mix(beaconCoreAtmo, beaconCoreVac, vacMix) * shf16(clamp(beaconCore * beaconCore * beaconGain * 0.72, 0.0, 64.0)) +
    mix(beaconHaloAtmo, beaconHaloVac, vacMix) * shf16(clamp(beaconHaloSq * beaconGain * 0.44, 0.0, 64.0));

  // 3. Slow Rising Embers inside the thermal column (strictly 0 in vacuum!).
  var emberRgb = shvec3(shf16(0.0));
  if (combustionWarmth > 0.01 && vy > 0.04 && vy < 0.82) {
    let colMask =
      (1.0 - smoothstep(0.18, 0.66, abs(lx))) *
      smoothstep(0.04, 0.14, vy) *
      (1.0 - smoothstep(0.48, 0.82, vy));
    let e1 = shEmberLayer(lx, vy, t, seed, 5.0, 9.0, 0.24);
    let e2 = shEmberLayer(lx * 1.15, vy, t, seed + 0.37, 7.0, 12.0, 0.32);
    let emberGlow = (e1 + e2 * 0.75) * colMask * combustionWarmth * (0.65 + 0.35 * nightBoost);
    emberRgb = shvec3(shf16(1.00), shf16(0.58), shf16(0.14)) * shf16(clamp(emberGlow * 0.85, 0.0, 64.0));
  }

  // 4. Rising Woodsmoke Plume (strictly 0 in vacuum!).
  var smokeRgb = shvec3(shf16(0.0));
  var smokeAlpha: f32 = 0.0;
  if (smokeDensity > 0.01 && vy > 0.10) {
    let plumeWidth = mix(0.28, 0.72, smoothstep(0.10, 0.92, vy));
    let curl =
      0.11 * sin(vy * 7.5 - t * 0.42 + phaseTau) +
      0.06 * cos(vy * 13.0 - t * 0.68 + seed * SH_TAU);
    let xNorm = abs(lx - curl) / max(0.12, plumeWidth);
    let radial = 1.0 - smoothstep(0.15, 1.0, xNorm);
    let vertEnv = smoothstep(0.10, 0.26, vy) * (1.0 - smoothstep(0.58, 0.98, vy));
    let wisp1 = 0.5 + 0.5 * sin(vy * 14.0 - t * 0.55 + lx * 3.8 + phaseTau);
    let wisp2 = 0.5 + 0.5 * cos(vy * 21.0 - t * 0.78 - lx * 4.5 + seed * SH_TAU);
    let puffs = 0.48 + 0.52 * (wisp1 * 0.6 + wisp2 * 0.4);
    smokeAlpha = radial * radial * vertEnv * puffs * smokeDensity * 0.38;

    // Warm underlighting from the hearth near the base fading into cool starlit twilight smoke.
    let underlit = (1.0 - smoothstep(0.10, 0.46, vy)) * combustionWarmth;
    let ambientSmoke = vec3<f32>(0.24, 0.25, 0.28) * starCol * (0.28 + 0.55 * skyLight);
    let hearthLitSmoke = vec3<f32>(0.68, 0.36, 0.16) * (0.45 + 0.45 * nightBoost);
    let smokeLit = mix(ambientSmoke, hearthLitSmoke, clamp(underlit * 0.82, 0.0, 0.85));
    let safeSmoke = clamp(smokeLit * smokeAlpha, vec3<f32>(0.0), vec3<f32>(64.0));
    smokeRgb = shvec3(
      shf16(safeSmoke.r),
      shf16(safeSmoke.g),
      shf16(safeSmoke.b),
    );
  }

  // Promote to f32 for NaN-safe hue-preserving HDR cap (<= 0.85) so bright embers/beacons stay rich amber-gold.
  let rawRgb = (vec3<f32>(fireRgb) + vec3<f32>(beaconRgb) + vec3<f32>(emberRgb) + vec3<f32>(smokeRgb)) * (quadEnv * distFade);
  let outRgb = clampShelterHearthHdr(rawRgb, hdrCap);
  let glowLum = max(outRgb.r, max(outRgb.g, outRgb.b));

  // Premultiplied alpha: translucent smoke occludes gently while luminous embers/glow add softly.
  let alpha = clamp((smokeAlpha + (fireCore * 0.35 + beaconCore * 0.32)) * quadEnv * distFade, 0.0, 0.88);
  if (glowLum <= 0.001 && alpha <= 0.001) {
    discard;
  }

  return vec4<f32>(outRgb, alpha);
}
