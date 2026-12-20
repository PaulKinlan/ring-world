// M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks shader
// (`?flags=migration-flocks`, order 312 = PASS_ORDER.clouds + 2).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// 12-vertex articulated avian silhouette (4 triangles: left wing, right wing, body, tail),
// exact cylinderCamRelPos, sunlit wingbeat normal shading + warm grazing rim backlight,
// power-free math (zero power calls, zero derivatives), strictly ordered smoothstep(lo < hi),
// hue-preserving HDR cap (<= 0.70), reversed-Z depth test, and exact 0-byte reducedMotion freeze.

const MF_TAU: f32 = 6.283185307179586;
const MF_HDR_CAP: f32 = 0.7;

fn clampMigrationFlocksHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> MF_HDR_CAP,
  // and scales high luminance uniformly to preserve plumage hue.
  let ok = (rgbIn >= vec3<f32>(0.0)) & (rgbIn <= vec3<f32>(1e20));
  let safeRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(MF_HDR_CAP), rgbIn > vec3<f32>(1e20)),
    rgbIn,
    ok,
  );
  let cap = select(MF_HDR_CAP, clamp(capIn, 0.1, MF_HDR_CAP), capIn > 0.0 && capIn <= 1e20);
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= cap) {
    return safeRgb;
  }
  return safeRgb * (cap / max(peak, 1e-5));
}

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
  @location(2) @interpolate(flat, either) aux: mfvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];
  let rawDistFade = inst.attrib.w;
  if (!(rawDistFade > 0.005) || !(rawDistFade <= 1e20)) {
    var culled: VsOut;
    culled.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    culled.normMask = mfvec4(mf16(0.0), mf16(0.0), mf16(0.0), mf16(0.0));
    culled.lightState = mfvec4(mf16(0.0), mf16(0.0), mf16(0.0), mf16(0.0));
    culled.aux = mfvec4(mf16(0.0), mf16(0.0), mf16(0.0), mf16(0.0));
    return culled;
  }
  let safeDistFade = clamp(rawDistFade, 0.0, 1.0);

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
  let nWorldRaw = cylinderRotateNormal(nTangent, deltaS, ringR);
  let nWorld = nWorldRaw / max(1e-5, length(nWorldRaw));

  let dist = max(1.0, length(camRel));
  let viewDir = camRel / dist;
  let sunRaw = u.sunDir.xyz;
  let sunDir = sunRaw / max(1e-5, length(sunRaw));
  let viewDotSun = clamp(dot(viewDir, sunDir), -1.0, 1.0);
  let maxDist = max(400.0, u.haze.w);
  let hazeBlend = clamp(smoothstep(maxDist * 0.25, maxDist, dist) * 0.55, 0.0, 1.0);

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.normMask = mfvec4(
    mf16(clamp(nWorld.x, -1.0, 1.0)),
    mf16(clamp(nWorld.y, -1.0, 1.0)),
    mf16(clamp(nWorld.z, -1.0, 1.0)),
    mf16(clamp(tipMask, 0.0, 1.0)),
  );
  out.lightState = mfvec4(
    mf16(viewDotSun),
    mf16(safeDistFade),
    mf16(clamp(kindId, 0.0, 1.0)),
    mf16(clamp(inst.attrib.y, 0.0, 1.0)),
  );
  out.aux = mfvec4(
    mf16(clamp(inst.attrib.z, 0.0, 1.0)),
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
    return vec4<f32>(0.0);
  }

  let nRaw = vec3<f32>(f32(in.normMask.x), f32(in.normMask.y), f32(in.normMask.z));
  let n = nRaw / max(1e-5, length(nRaw));
  let tipMask = clamp(f32(in.normMask.w), 0.0, 1.0);
  let viewDotSun = clamp(f32(in.lightState.x), -1.0, 1.0);
  let kindId = clamp(f32(in.lightState.z), 0.0, 1.0);
  let seasonNorm = clamp(f32(in.lightState.w), 0.0, 1.0);
  let seed = clamp(f32(in.aux.x), 0.0, 1.0);
  let hazeBlend = clamp(f32(in.aux.y), 0.0, 1.0);

  let hdrCap = u.motion.y;
  let skyLight = clamp(u.motion.z, 0.08, 1.4);
  let sunVis = clamp(u.motion.w, 0.0, 1.0);
  let sunRaw = u.sunDir.xyz;
  let sunDir = sunRaw / max(1e-5, length(sunRaw));
  let starRaw = vec3<f32>(u.starCam.x, u.starCam.y, u.starCam.z);
  let starOk = (starRaw >= vec3<f32>(0.0)) & (starRaw <= vec3<f32>(1e20));
  let starCol = select(vec3<f32>(1.0), clamp(starRaw, vec3<f32>(0.0), vec3<f32>(64.0)), starOk);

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

  let albedoF32 = vec3<f32>(f32(albedo.r), f32(albedo.g), f32(albedo.b));
  let skyAmbient = vec3<f32>(0.26, 0.34, 0.46) * (skyLight * 0.55);
  let directLight = starCol * ((upperLit * 0.92 + underBounce) * sunVis);
  let rimColor = starCol * vec3<f32>(1.00, 0.84, 0.58) * (rimBack * 0.65);

  var rgb = albedoF32 * (skyAmbient + directLight) + rimColor;

  // Soft aerial perspective into horizon sky haze so distant flocks blend naturally.
  let hazeRaw = vec3<f32>(u.haze.x, u.haze.y, u.haze.z);
  let hazeOk = (hazeRaw >= vec3<f32>(0.0)) & (hazeRaw <= vec3<f32>(1e20));
  let safeHaze = select(vec3<f32>(0.56, 0.68, 0.84), clamp(hazeRaw, vec3<f32>(0.0), vec3<f32>(64.0)), hazeOk);
  let fogCol = safeHaze * (skyLight * 0.65);
  rgb = mix(rgb, fogCol, hazeBlend);

  // Metal-3-safe hue-preserving HDR cap (<= 0.70).
  let cappedRgb = clampMigrationFlocksHdr(rgb, hdrCap);

  let alpha = clamp(distFade * 0.92, 0.0, 0.95);
  return vec4<f32>(cappedRgb * alpha, alpha);
}
