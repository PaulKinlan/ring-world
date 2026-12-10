// M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks shader
// (`?flags=migration-flocks`, order 312 = PASS_ORDER.clouds + 2).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// 12-vertex articulated avian silhouette (4 triangles: left wing, right wing, body, tail),
// exact cylinderCamRelPos, sunlit wingbeat normal shading + warm grazing rim backlight,
// power-free math (zero power calls, zero derivatives), strictly ordered smoothstep(lo < hi),
// hue-preserving HDR cap (<= 0.70), reversed-Z depth test, and exact 0-byte reducedMotion freeze.

const MF_TAU: f32 = 6.283185307179586;

struct MigrationFlocksUniforms {
  // (animTimeS, hdrCap, skyLight, sunVis)
  motion: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, reducedMotion)
  sunDir: vec4<f32>,
  // (starR, starG, starB, camH)
  starCam: vec4<f32>,
  // (ringRadiusM, airDensity, seasonNorm, pad)
  env: vec4<f32>,
  // (fogR, fogG, fogB, maxDistM)
  haze: vec4<f32>,
}

struct MigrationBirdInstance {
  // (deltaS, deltaU, altH, wingSpanM)
  posSpan: vec4<f32>,
  // (headingRad, bankRad, flapRateHz, phase01)
  flight: vec4<f32>,
  // (kindId, seasonNorm, seed01, distFade)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: MigrationFlocksUniforms;
@group(0) @binding(2) var<storage, read> instances: array<MigrationBirdInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (normalX, normalY, normalZ, wingTipMask)
  @location(0) normMask: mfvec4,
  // (viewDotSun, distFade, kindId, seasonNorm)
  @location(1) lightState: mfvec4,
  // (seed01, hazeBlend, flapLift, 0)
  @location(2) @interpolate(flat) aux: mfvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  let deltaS = inst.posSpan.x;
  let deltaU = inst.posSpan.y;
  let altH = inst.posSpan.z;
  let baseSpan = max(1.5, inst.posSpan.w);
  // Keep distant high-altitude V-formations & thermal kettles crisp and anti-aliased across 100..2400 m.
  let approxDist = length(vec3<f32>(deltaS, deltaU, altH - u.starCam.w));
  let span = baseSpan * (1.0 + clamp(approxDist * 0.0024, 0.0, 2.4));
  let heading = inst.flight.x;
  let bank = inst.flight.y;
  let flapHz = inst.flight.z;
  let phaseTau = inst.flight.w * MF_TAU;
  let kindId = inst.attrib.x;
  let t = u.motion.x;

  // Smooth sinusoidal wingbeat flap (frozen to gentle static dihedral when t == 0 under reducedMotion).
  let flapAmp = mix(0.42, 0.16, step(0.5, kindId));
  let flapAngle = select(
    sin(t * flapHz * MF_TAU + phaseTau) * flapAmp + 0.12,
    0.16,
    u.sunDir.w > 0.5,
  );
  let tipLift = sin(flapAngle) * span * 0.58;
  let tipPull = cos(flapAngle) * span * 0.55;

  // Local bird coordinates: +x forward along heading, +y right wing, +z dorsal up.
  var bx: f32 = 0.0;
  var by: f32 = 0.0;
  var bz: f32 = 0.0;
  var tipMask: f32 = 0.0;
  var nLocal = vec3<f32>(0.0, 0.0, 1.0);

  switch vid {
    // Triangle 0: Left swept wing (root leading -> root trailing -> wingtip)
    case 0u: { bx = span * 0.16; by = -span * 0.04; bz = 0.0; tipMask = 0.15; nLocal = vec3<f32>(0.05, -sin(flapAngle), cos(flapAngle)); }
    case 1u: { bx = -span * 0.18; by = -span * 0.04; bz = 0.0; tipMask = 0.15; nLocal = vec3<f32>(-0.05, -sin(flapAngle), cos(flapAngle)); }
    case 2u: { bx = -span * 0.24; by = -tipPull; bz = tipLift; tipMask = 1.0; nLocal = vec3<f32>(0.0, -sin(flapAngle), cos(flapAngle)); }
    // Triangle 1: Right swept wing (root leading -> wingtip -> root trailing)
    case 3u: { bx = span * 0.16; by = span * 0.04; bz = 0.0; tipMask = 0.15; nLocal = vec3<f32>(0.05, sin(flapAngle), cos(flapAngle)); }
    case 4u: { bx = -span * 0.24; by = tipPull; bz = tipLift; tipMask = 1.0; nLocal = vec3<f32>(0.0, sin(flapAngle), cos(flapAngle)); }
    case 5u: { bx = -span * 0.18; by = span * 0.04; bz = 0.0; tipMask = 0.15; nLocal = vec3<f32>(-0.05, sin(flapAngle), cos(flapAngle)); }
    // Triangle 2: Streamlined forward body & head crest
    case 6u: { bx = span * 0.36; by = 0.0; bz = span * 0.02; tipMask = 0.0; nLocal = vec3<f32>(0.35, 0.0, 0.93); }
    case 7u: { bx = -span * 0.22; by = -span * 0.09; bz = -span * 0.02; tipMask = 0.0; nLocal = vec3<f32>(0.0, -0.3, 0.95); }
    case 8u: { bx = -span * 0.22; by = span * 0.09; bz = -span * 0.02; tipMask = 0.0; nLocal = vec3<f32>(0.0, 0.3, 0.95); }
    // Triangle 3: Forked tail fan
    case 9u: { bx = -span * 0.16; by = 0.0; bz = 0.0; tipMask = 0.2; nLocal = vec3<f32>(-0.1, 0.0, 0.99); }
    case 10u: { bx = -span * 0.44; by = -span * 0.15; bz = span * 0.02; tipMask = 0.7; nLocal = vec3<f32>(-0.15, -0.1, 0.98); }
    default: { bx = -span * 0.44; by = span * 0.15; bz = span * 0.02; tipMask = 0.7; nLocal = vec3<f32>(-0.15, 0.1, 0.98); }
  }

  // Apply thermal bank roll around forward +x axis.
  let cb = cos(bank);
  let sb = sin(bank);
  let ry = by * cb - bz * sb;
  let rz = by * sb + bz * cb;
  let nBank = vec3<f32>(nLocal.x, nLocal.y * cb - nLocal.z * sb, nLocal.y * sb + nLocal.z * cb);

  // Rotate local bird into ring tangent frame (heading 0 = +s).
  let ch = cos(heading);
  let sh = sin(heading);
  let ws = deltaS + bx * ch - ry * sh;
  let wu = deltaU + bx * sh + ry * ch;
  let wh = altH + rz;

  let nTangent = vec3<f32>(nBank.x * ch - nBank.y * sh, nBank.x * sh + nBank.y * ch, nBank.z);
  let camH = u.starCam.w;
  let ringR = u.env.x;
  let camRel = cylinderCamRelPos(ws, wu, wh, camH, ringR);
  let nWorld = normalize(cylinderRotateNormal(nTangent, deltaS, ringR));

  let dist = max(1.0, length(camRel));
  let viewDir = camRel / dist;
  let sunDir = normalize(u.sunDir.xyz);
  let viewDotSun = dot(viewDir, sunDir);
  let maxDist = max(400.0, u.haze.w);
  let hazeBlend = smoothstep(maxDist * 0.25, maxDist, dist) * 0.55;

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.normMask = mfvec4(
    mf16(nWorld.x),
    mf16(nWorld.y),
    mf16(nWorld.z),
    mf16(tipMask),
  );
  out.lightState = mfvec4(
    mf16(viewDotSun),
    mf16(inst.attrib.w),
    mf16(kindId),
    mf16(inst.attrib.y),
  );
  out.aux = mfvec4(
    mf16(inst.attrib.z),
    mf16(hazeBlend),
    mf16(clamp(flapAngle, -1.0, 1.0)),
    mf16(0.0),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.lightState.y);
  if (distFade <= 0.005) {
    discard;
  }

  let n = normalize(vec3<f32>(f32(in.normMask.x), f32(in.normMask.y), f32(in.normMask.z)));
  let tipMask = f32(in.normMask.w);
  let viewDotSun = f32(in.lightState.x);
  let kindId = f32(in.lightState.z);
  let seasonNorm = f32(in.lightState.w);
  let seed = f32(in.aux.x);
  let hazeBlend = f32(in.aux.y);

  let hdrCap = u.motion.y;
  let skyLight = clamp(u.motion.z, 0.08, 1.4);
  let sunVis = clamp(u.motion.w, 0.0, 1.0);
  let sunDir = normalize(u.sunDir.xyz);
  let starCol = vec3<f32>(u.starCam.x, u.starCam.y, u.starCam.z);

  // Two-sided translucent feather diffuse + starlit upper-wing catchlight.
  let ndl = dot(n, sunDir);
  let upperLit = max(0.0, ndl);
  let underBounce = max(0.0, -ndl) * 0.32;
  let sunBack = clamp(viewDotSun * 0.5 + 0.5, 0.0, 1.0);
  let rimBack = sunBack * sunBack * sunBack * sunVis * (0.28 + 0.52 * tipMask);

  // Seasonal plumage palette: spring slate-ivory -> autumn russet-amber -> winter silver-blue.
  let springPlume = mfvec3(mf16(0.32), mf16(0.35), mf16(0.39));
  let autumnPlume = mfvec3(mf16(0.46), mf16(0.34), mf16(0.24));
  let winterPlume = mfvec3(mf16(0.44), mf16(0.49), mf16(0.56));
  let warmSeason = smoothstep(0.15, 0.68, seasonNorm) * (1.0 - smoothstep(0.70, 0.98, seasonNorm));
  let coolSeason = smoothstep(0.68, 1.0, seasonNorm);
  var bodyBase = mix(springPlume, autumnPlume, mf16(warmSeason));
  bodyBase = mix(bodyBase, winterPlume, mf16(coolSeason));

  // Wingtips contrast crisply (darker primary tips on skeins, lighter sunlit trailing edges on thermal gliders).
  let tipDark = mfvec3(mf16(0.14), mf16(0.15), mf16(0.18));
  let tipGlider = mfvec3(mf16(0.58), mf16(0.55), mf16(0.50));
  let tipTarget = mix(tipDark, tipGlider, mf16(step(0.5, kindId)));
  let albedo = mix(bodyBase, tipTarget, mf16(tipMask * (0.55 + 0.25 * seed)));

  let starMf = mfvec3(mf16(starCol.r), mf16(starCol.g), mf16(starCol.b));
  let skyAmbient = mfvec3(mf16(0.26), mf16(0.34), mf16(0.46)) * mf16(skyLight * 0.55);
  let directLight = starMf * mf16((upperLit * 0.92 + underBounce) * sunVis);
  let rimColor = starMf * mfvec3(mf16(1.00), mf16(0.84), mf16(0.58)) * mf16(rimBack * 0.65);

  var rgb = albedo * (skyAmbient + directLight) + rimColor;

  // Soft aerial perspective into horizon sky haze so distant flocks blend naturally.
  let fogCol = mfvec3(mf16(u.haze.x), mf16(u.haze.y), mf16(u.haze.z)) * mf16(skyLight * 0.65);
  rgb = mix(rgb, fogCol, mf16(hazeBlend));

  // Hue-preserving HDR cap (<= 0.70).
  let peak = f32(max(rgb.r, max(rgb.g, rgb.b)));
  let safeCap = max(0.1, hdrCap);
  if (peak > safeCap) {
    rgb = rgb * mf16(safeCap / peak);
  }

  let alpha = clamp(distFade * 0.92, 0.0, 0.95);
  return vec4<f32>(f32(rgb.r) * alpha, f32(rgb.g) * alpha, f32(rgb.b) * alpha, alpha);
}
