// M5 Warm Shelter Hearth & Near Signal Fire: Sculpted Multi-Tongue Flame, Glowing Coal Bed,
// Rising Embers, Woodsmoke Plumes & Night-Shelter Beacon Glow (`?flags=shelter-hearth`, order 311).
// Shared with `SignalFiresPass` so near signal fires and shelter hearths both receive the sculpted
// flame and deferred ground firelight (`firelight.wgsl`).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Power-free math (zero power calls, zero derivatives), strictly ordered smoothstep(lo < hi),
// strict vacuum honesty (zero combustion flames/smoke/sparks when vacuumMode > 0.5 -> warm electric
// induction beacon glow only), WCAG-calm hue-preserving HDR cap (<= 0.85), reversed-Z depth
// test, Hero/Laptop quality tiers, and exact 0-byte reducedMotion freeze when animTimeS == 0.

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
  // (qualityTier, firelightGain, firelightHdrCap, sunVisible)
  tuning: vec4<f32>,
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
  @location(2) @interpolate(flat, either) aux: shvec4,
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

// Fast algebraic 2D hash (f32 coordinates for crisp drift-free ember sparkle & flame detail).
fn shHash21(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(123.34, 456.21));
  let r = q + dot(q, q + vec2<f32>(45.32));
  return fract(r.x * r.y);
}

// Smooth Hermite 2D value noise (power-free, derivative-free).
fn shNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (vec2<f32>(3.0) - 2.0 * f);
  let a = shHash21(i);
  let b = shHash21(i + vec2<f32>(1.0, 0.0));
  let c = shHash21(i + vec2<f32>(0.0, 1.0));
  let d = shHash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Upward-advected domain-warped flame turbulence (3 octaves on Hero, 2 octaves on Laptop).
fn shFlameFbm(p: vec2<f32>, t: f32, seed: f32, highQuality: bool) -> f32 {
  let sOff = vec2<f32>(seed * 19.7, seed * 11.3);
  let p1 = p * vec2<f32>(2.4, 2.15) + vec2<f32>(0.0, -t * 2.15) + sOff;
  let n1 = shNoise2(p1);
  let p2 = p * vec2<f32>(5.1, 4.65) + vec2<f32>(n1 * 0.65 - 0.32, -t * 3.45) + sOff * 1.7;
  let n2 = shNoise2(p2);
  if (!highQuality) {
    return n1 * 0.64 + n2 * 0.36;
  }
  let p3 = p * vec2<f32>(10.2, 9.4) + vec2<f32>(n2 * 0.55 - 0.27, -t * 5.05) + sOff * 2.9;
  let n3 = shNoise2(p3);
  return n1 * 0.52 + n2 * 0.31 + n3 * 0.17;
}

// Tapered, swaying campfire tongue with turbulent tip erosion (power-free, smoothstep lo < hi).
fn shFlameTongue(
  fx: f32,
  fy: f32,
  xOff: f32,
  baseW: f32,
  hScale: f32,
  windBend: f32,
  t: f32,
  phase: f32,
  turb: f32,
  curl: f32,
) -> f32 {
  let y = fy / max(0.22, hScale);
  if (y < -0.14 || y > 1.16) {
    return 0.0;
  }
  let yc = clamp(y, 0.0, 1.0);
  // Upward-travelling buoyant S-curve sway + wind lean increasing toward the licking tip.
  let sway =
    sin(yc * 4.8 - t * 2.6 + phase) * (0.04 + 0.13 * yc * yc) +
    cos(yc * 8.2 - t * 3.8 + phase * 1.7) * (0.024 * yc) +
    windBend * (0.26 * yc * yc) +
    (curl - 0.5) * (0.14 + 0.34 * yc);
  // Natural fire teardrop profile: swells cleanly above the coal cradle, tapers to sharp licking tips.
  let swell = 0.78 + 0.32 * smoothstep(0.0, 0.18, yc);
  let oneMinusY = 1.0 - yc;
  let taper = oneMinusY * (0.42 + 0.58 * oneMinusY);
  let halfW = max(0.026, baseW * swell * taper);
  let dx = abs(fx - xOff - sway) / halfW;
  let erosion = (turb - 0.48) * (0.34 + 1.18 * yc);
  let baseCap = smoothstep(-0.10, 0.06, y);
  let tipCap = 1.0 - smoothstep(0.82, 1.04, y + (0.5 - turb) * 0.24);
  let body = 1.0 - smoothstep(0.42, 1.06, dx - erosion);
  return clamp(body * baseCap * tipCap, 0.0, 1.0);
}

// Physical 4-stop blackbody campfire ramp: deep crimson tip -> fiery vermilion -> rich orange-amber -> hot white-gold heart.
fn shFlameBlackbody(temp: f32) -> vec3<f32> {
  let c0 = vec3<f32>(0.38, 0.025, 0.004);
  let c1 = vec3<f32>(0.94, 0.20, 0.02);
  let c2 = vec3<f32>(1.00, 0.52, 0.09);
  let c3 = vec3<f32>(1.00, 0.92, 0.62);
  let m01 = mix(c0, c1, smoothstep(0.0, 0.36, temp));
  let m12 = mix(m01, c2, smoothstep(0.34, 0.74, temp));
  return mix(m12, c3, smoothstep(0.72, 0.99, temp));
}

// Rising ember spark layer inside the warm thermal updraft column (aspect-corrected for crisp sparks).
fn shEmberLayer(
  lx: f32,
  vy: f32,
  t: f32,
  seed: f32,
  cols: f32,
  rows: f32,
  riseSpeed: f32,
  aspect: f32,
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
  let delta = local - jitter;
  // Compensate billboard tall aspect ratio so sparks read as crisp tiny glowing embers with slight upward streak.
  let yStretch = clamp((aspect * cols) / max(1.0, rows) * 0.58, 0.6, 2.6);
  let d = length(vec2<f32>(delta.x, delta.y * yStretch));
  let core = 1.0 - smoothstep(0.025, 0.14, d);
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
  let windProj = f32(in.aux.y);
  let aspect = max(0.5, f32(in.aux.z));

  let t = u.motion.x;
  let hdrCap = u.motion.z;
  let skyLight = clamp(u.motion.w, 0.02, 1.5);
  let starCol = vec3<f32>(u.windStar.z, u.windStar.w, u.env.x);
  let highQuality = u.tuning.x >= 0.5;
  let nightBoost = 1.0 - smoothstep(0.08, 0.62, skyLight);

  // Soft lateral & top/bottom billboard fade so quad edges never clip while keeping the coal bed crisp.
  let edgeX = 1.0 - smoothstep(0.68, 0.99, abs(lx));
  let edgeTop = 1.0 - smoothstep(0.84, 0.995, vy);
  let edgeBot = smoothstep(0.0, 0.016, vy);
  let quadEnv = edgeX * edgeTop * edgeBot;
  if (quadEnv <= 0.001) {
    discard;
  }

  // Lively yet WCAG-calm hearth breath (<= 1.15 Hz, strictly frozen when t == 0 for reducedMotion).
  let flameFlicker = 0.92 + 0.05 * sin(t * 4.3 + phaseTau) + 0.03 * cos(t * 7.1 + seed * SH_TAU);
  let hearthBreath = 0.94 + 0.06 * sin(t * 1.25 + phaseTau);
  let beaconPulse = 0.95 + 0.05 * sin(t * 0.85 + phaseTau * 0.5);

  // 1. Sculpted Multi-Tongue Flame & Grounded Coal Bed (atmospheric combustion only; 0 in vacuum).
  var fireRgb = shvec3(shf16(0.0));
  var flameAlpha: f32 = 0.0;
  let vyGround = clamp(0.0926 / aspect, 0.015, 0.08);
  let flameSpanV = clamp(0.62 / aspect, 0.14, 0.34);
  if (combustionWarmth > 0.01 && vy < vyGround + flameSpanV * 1.38 && abs(lx) < 0.74) {
    let fy = (vy - vyGround) / flameSpanV;
    let fx = lx * 1.45;
    let flameUv = vec2<f32>(fx, fy);
    let turb = shFlameFbm(flameUv, t, seed, highQuality);
    let curl = shNoise2(vec2<f32>(fx * 1.5 + seed * 7.1, fy * 2.2 - t * 1.85 + seed * 13.7));

    // Three organic flame tongues on Hero (central spire + left/right shoulder licks); two on Laptop.
    let hMain = 0.96 + 0.08 * sin(t * 2.4 + phaseTau);
    let hLeft = 0.68 + 0.09 * sin(t * 3.1 + phaseTau + 2.1);
    let tMain = shFlameTongue(fx, fy, 0.0, 0.43, hMain, windProj, t, phaseTau, turb, curl);
    let tLeft = shFlameTongue(fx, fy, -0.22, 0.30, hLeft, windProj, t, phaseTau + 2.09, turb, curl);
    var tRight: f32 = 0.0;
    var wisp: f32 = 0.0;
    if (highQuality) {
      let hRight = 0.64 + 0.09 * cos(t * 2.7 + phaseTau + 4.2);
      tRight = shFlameTongue(fx, fy, 0.23, 0.29, hRight, windProj, t, phaseTau + 4.19, turb, curl);
      // Detached curling flame wisp pinching off near the crown of the fire.
      let wispX = fx - windProj * 0.16 - 0.12 * sin(fy * 6.0 - t * 3.2 + phaseTau);
      let wispEnv =
        (1.0 - smoothstep(0.06, 0.34, abs(wispX))) *
        smoothstep(0.54, 0.72, fy) *
        (1.0 - smoothstep(0.84, 1.12, fy));
      wisp = smoothstep(0.56, 0.84, turb) * wispEnv * 0.72;
    }

    let sideMax = max(tLeft, tRight);
    let flameField = clamp(max(tMain, sideMax) + 0.26 * min(tMain, sideMax) + wisp, 0.0, 1.0);

    // Grounded glowing coal & charred-wood cradle hugging the base (fy in [-0.14..0.18]).
    let coalEdgeNoise = shNoise2(vec2<f32>(fx * 6.2 + seed * 13.3, 1.7));
    let coalTop = 0.09 + 0.055 * coalEdgeNoise;
    let coalWidth = 0.56 + 0.08 * coalEdgeNoise;
    let coalHoriz = 1.0 - smoothstep(coalWidth * 0.62, coalWidth, abs(fx));
    let coalVert = smoothstep(-0.14, -0.02, fy) * (1.0 - smoothstep(coalTop, coalTop + 0.09, fy));
    let coalMask = coalHoriz * coalVert * combustionWarmth;
    let coalCracks = shNoise2(vec2<f32>(fx * 9.5 + seed * 5.7, fy * 14.0 - t * 0.35));
    let coalGlow = coalMask * (0.35 + 0.65 * smoothstep(0.28, 0.78, coalCracks)) * hearthBreath;
    let coalCol = mix(
      vec3<f32>(0.14, 0.02, 0.005),
      vec3<f32>(0.98, 0.34, 0.04),
      clamp(coalGlow * 1.25, 0.0, 1.0),
    );

    // Rich blackbody core-to-tip temperature profile with internal turbulent convection eddies.
    let coreMask =
      flameField *
      smoothstep(-0.01, 0.14, fy) *
      (1.0 - smoothstep(0.14, 0.56, fy)) *
      (1.0 - smoothstep(0.06, 0.34, abs(fx) + (0.5 - turb) * 0.12));
    let temp = clamp(
      flameField * 0.50 + coreMask * 0.54 + (turb - 0.5) * 0.18 - smoothstep(0.42, 0.98, fy) * 0.32,
      0.0,
      1.0,
    );
    let flameCol = shFlameBlackbody(temp);
    let flameIntensity = flameField * combustionWarmth * flameFlicker * (0.84 + 0.20 * nightBoost);

    // Tight, warm crimson-amber atmospheric air-scatter halo around the sculpted tongues.
    let haloR = length(vec2<f32>(fx * 0.95, (fy - 0.25) * 0.98));
    let haloSoft = 1.0 - smoothstep(0.14, 1.12, haloR);
    let fireHalo = haloSoft * haloSoft * combustionWarmth * flameFlicker;
    let haloCol = vec3<f32>(0.94, 0.26, 0.03) * (fireHalo * (0.12 + 0.14 * nightBoost));

    // Blend coal bed beneath the flame body so the base looks anchored and dark-rimmed at edges.
    let fireLinear = clamp(
      coalCol * coalMask * (0.62 + 0.24 * nightBoost) +
      flameCol * flameIntensity +
      haloCol,
      vec3<f32>(0.0),
      vec3<f32>(64.0),
    );
    fireRgb = shvec3(shf16(fireLinear.r), shf16(fireLinear.g), shf16(fireLinear.b));
    flameAlpha = clamp(
      smoothstep(0.16, 0.72, flameField) * 0.84 * combustionWarmth + coalMask * 0.86,
      0.0,
      0.90,
    );
  }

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

  // 3. Slow Rising Embers leaping out of the flame into the thermal column (strictly 0 in vacuum!).
  var emberRgb = shvec3(shf16(0.0));
  if (combustionWarmth > 0.01 && vy > 0.04 && vy < 0.84) {
    let colMask =
      (1.0 - smoothstep(0.18, 0.68, abs(lx))) *
      smoothstep(0.04, 0.14, vy) *
      (1.0 - smoothstep(0.48, 0.84, vy));
    let e1 = shEmberLayer(lx, vy, t, seed, 5.0, 9.0, 0.26, aspect);
    let e2 = shEmberLayer(lx * 1.15, vy, t, seed + 0.37, 7.0, 12.0, 0.34, aspect);
    let emberGlow = (e1 + e2 * 0.75) * colMask * combustionWarmth * (0.68 + 0.32 * nightBoost);
    let sparkCol = mix(
      vec3<f32>(1.00, 0.72, 0.24),
      vec3<f32>(0.96, 0.32, 0.05),
      smoothstep(0.12, 0.75, vy),
    );
    let safeEmber = clamp(sparkCol * (emberGlow * 0.90), vec3<f32>(0.0), vec3<f32>(64.0));
    emberRgb = shvec3(shf16(safeEmber.r), shf16(safeEmber.g), shf16(safeEmber.b));
  }

  // 4. Rising Woodsmoke Plume (strictly 0 in vacuum!).
  var smokeRgb = shvec3(shf16(0.0));
  var smokeAlpha: f32 = 0.0;
  if (smokeDensity > 0.01 && vy > 0.10) {
    let plumeWidth = mix(0.26, 0.72, smoothstep(0.10, 0.92, vy));
    let curl =
      0.11 * sin(vy * 7.5 - t * 0.42 + phaseTau) +
      0.06 * cos(vy * 13.0 - t * 0.68 + seed * SH_TAU);
    let xNorm = abs(lx - curl) / max(0.12, plumeWidth);
    let radial = 1.0 - smoothstep(0.15, 1.0, xNorm);
    let vertEnv = smoothstep(0.10, 0.26, vy) * (1.0 - smoothstep(0.58, 0.98, vy));
    let wisp1 = 0.5 + 0.5 * sin(vy * 14.0 - t * 0.55 + lx * 3.8 + phaseTau);
    let wisp2 = 0.5 + 0.5 * cos(vy * 21.0 - t * 0.78 - lx * 4.5 + seed * SH_TAU);
    let puffs = 0.48 + 0.52 * (wisp1 * 0.6 + wisp2 * 0.4);
    smokeAlpha = radial * radial * vertEnv * puffs * smokeDensity * 0.36;

    // Warm underlighting from the flickering flame near the base fading into cool starlit twilight smoke.
    let underlit = (1.0 - smoothstep(0.10, 0.44, vy)) * combustionWarmth * flameFlicker;
    let ambientSmoke = vec3<f32>(0.24, 0.25, 0.28) * starCol * (0.28 + 0.55 * skyLight);
    let hearthLitSmoke = vec3<f32>(0.76, 0.34, 0.12) * (0.48 + 0.48 * nightBoost);
    let smokeLit = mix(ambientSmoke, hearthLitSmoke, clamp(underlit * 0.85, 0.0, 0.88));
    let safeSmoke = clamp(smokeLit * smokeAlpha, vec3<f32>(0.0), vec3<f32>(64.0));
    smokeRgb = shvec3(
      shf16(safeSmoke.r),
      shf16(safeSmoke.g),
      shf16(safeSmoke.b),
    );
  }

  // Promote to f32 for NaN-safe hue-preserving HDR cap (<= 0.85) so bright flames/beacons stay rich.
  let rawRgb = (vec3<f32>(fireRgb) + vec3<f32>(beaconRgb) + vec3<f32>(emberRgb) + vec3<f32>(smokeRgb)) * (quadEnv * distFade);
  let outRgb = clampShelterHearthHdr(rawRgb, hdrCap);
  let glowLum = max(outRgb.r, max(outRgb.g, outRgb.b));

  // Premultiplied alpha: crisp sculpted flame & coal base read clearly in day & dusk, while soft
  // halos & embers add smoothly onto the lit background.
  let alpha = clamp((smokeAlpha + flameAlpha + beaconCore * 0.32) * quadEnv * distFade, 0.0, 0.90);
  if (glowLum <= 0.001 && alpha <= 0.001) {
    discard;
  }

  return vec4<f32>(outRgb, alpha);
}
