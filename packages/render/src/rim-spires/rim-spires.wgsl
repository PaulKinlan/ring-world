// Instanced Great Ring 1,600 km Rim-Wall Containment Buttresses, Jagged Dredged
// Spill-Mountain Spires & Sunlit Stratospheric Cloud-Shelf Caps (`?flags=rim-spires`, order 258).
// Prepended by `pass.ts` with conditional f16/f32 type aliases (`rs_f16`, `rs_v2..rs_v4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call coalesced into `sharedColorPass` when writable depth is attached
//   (reversed-Z `depthCompare: 'greater'`, `depthWriteEnabled: true`, outward CW winding
//   `frontFace: 'cw', cullMode: 'back'`).
// - Proper 180-degree planar rotation (`sideSign = ±1`, `det = +1`) preserves outward CW winding
//   on BOTH spinward (`+W/2`) and antispinward (`-W/2`) rim walls.
// - Stratospheric cloud-shelf drift scales strictly by `motionScale` (`0.0` under
//   `prefers-reduced-motion` -> exact 0-px freeze) and collapses cleanly on airless rings.
// - Atmospheric aerial-perspective haze blends towering distant rim walls smoothly into the
//   ring habitat horizon sky with sunlit snow/ice spire crests and high-altitude hull rim glints.
// - Zero `pow()`, zero `dpdx`/`dpdy`/`fwidth`, zero barriers, guarded `inverseSqrt`.

struct RimSpiresParams {
  // x: animTimeS (wrapped [0, 1024)), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: atmoDensity [0..2], w: atmoHaze [0..1]
  config: vec4<f32>,
  // rgb: linear atmosphere tintRGB, w: reserved
  atmoTint: vec4<f32>,
};

struct RimSpireInstance {
  // x: ds (m), y: duWall (m), z: baseH (m), w: cellWidthS (m)
  posScale: vec4<f32>,
  // x: inwardDepthM, y: buttressHeightM, z: spireHeightFrac [0.38..0.92], w: sideSign (±1)
  dimOrient: vec4<f32>,
  // rgb: linear basalt/granite rock tint, w: sectorPhase [0..1]
  albedoPhase: vec4<f32>,
  // x: cloudShelfFrac (0 on airless), y: cloudAlpha [0..1], z: hazeDistRefM, w: snowLineFrac
  cloudHaze: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rsParams: RimSpiresParams;
@group(0) @binding(2) var<storage, read> rsSpires: array<RimSpireInstance>;

struct VIn {
  // xyz: local rim-sector geometry, w: zoneParam (<0.35 buttress/wall, 0.35..0.7 spire, >=0.75 cloud)
  @location(0) posZone: vec4<f32>,
  // xyz: outward CW unit normal, w: matBand (0.08 wall, 0.22 collar, 0.35 talus, 0.58 crag, 0.90 cloud)
  @location(1) normBand: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: altitudeNorm [0..1]
  @location(0) normAlt: rs_v4,
  // rgb: linear base albedo, w: metallic/glint factor [0..1]
  @location(1) albedoGlint: rs_v4,
  // x: cloudMask [0..1], y: hazeFactor [0..0.92], z: cloudAlpha [0..1], w: snowFactor [0..1]
  @location(2) atmoCloud: rs_v4,
  @location(3) camRelPos: vec3<f32>,
};

const RS_MAX_HDR: f32 = 16.0;

// Metal-3-fast-math-safe ordered-comparison NaN/Inf stripping + hue-preserving HDR peak cap.
fn clampRimSpiresHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.0, min(maxHdr, 64.0), maxHdr >= 0.0);
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safe = min(nonNeg, vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

@vertex
fn vsRimSpire(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let inst = rsSpires[instIdx];
  let zone = clamp(in.posZone.w, 0.0, 1.0);
  let matBand = clamp(in.normBand.w, 0.0, 1.0);

  let cellWidthS = max(100.0, inst.posScale.w);
  let inwardDepthM = max(100.0, inst.dimOrient.x);
  let buttressH = max(100.0, inst.dimOrient.y);
  let spireFrac = clamp(inst.dimOrient.z, 0.35, 0.95);
  let sideSign = select(-1.0, 1.0, inst.dimOrient.w >= 0.0);

  let phase = inst.albedoPhase.w;
  let cloudShelfFrac = clamp(inst.cloudHaze.x, 0.0, 0.85);
  let cloudAlpha = clamp(inst.cloudHaze.y, 0.0, 1.0);
  let hazeRefM = max(1000.0, inst.cloudHaze.z);
  let snowLine = clamp(inst.cloudHaze.w, 0.3, 0.85);

  let animTime = rsParams.config.x;
  let motionScale = clamp(rsParams.config.y, 0.0, 1.0);
  let atmoDensity = clamp(rsParams.config.z, 0.0, 2.0);
  let atmoHaze = clamp(rsParams.config.w, 0.0, 1.0);

  var out: VOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.normAlt = rs_v4(rs_f16(0.0));
  out.albedoGlint = rs_v4(rs_f16(0.0));
  out.atmoCloud = rs_v4(rs_f16(0.0));
  out.camRelPos = vec3<f32>(0.0);

  let isCloud = zone >= 0.75;
  if (isCloud && (cloudShelfFrac <= 0.01 || cloudAlpha <= 0.01)) {
    return out;
  }

  var lp = in.posZone.xyz;
  var zMeters: f32 = lp.z * buttressH;
  var altNorm: f32 = clamp(lp.z, 0.0, 1.0);
  var driftX: f32 = 0.0;
  var driftY: f32 = 0.0;

  if (isCloud) {
    // Stratospheric cloud-shelf cap wraps around the upper spire shoulder and drifts slowly
    // along the rim wall (strictly frozen at exact 0 when `motionScale == 0` / reducedMotion).
    let tierOffset = select(0.0, 0.05, zone > 0.9);
    let waveArg = animTime * 0.65 * motionScale + phase * 6.2831853 + lp.x * 3.1415926;
    let driftWave = sin(waveArg) * motionScale;
    let breathWave = cos(waveArg * 0.7) * motionScale;
    driftX = 0.065 * driftWave;
    driftY = 0.055 * breathWave;
    let shelfCenterFrac = clamp(cloudShelfFrac + tierOffset + 0.012 * breathWave, 0.1, 0.88);
    zMeters = (shelfCenterFrac + lp.z) * buttressH;
    altNorm = clamp(zMeters / buttressH, 0.0, 1.0);
  } else if (zone >= 0.35) {
    // Jagged dredged spill-mountain spire scaled per-sector by `spireFrac` + organic peak warp.
    let peakSkew = (phase - 0.5) * 0.22;
    lp.x += peakSkew * clamp(lp.z, 0.0, 1.0);
    zMeters = lp.z * (buttressH * spireFrac);
    altNorm = clamp(zMeters / buttressH, 0.0, 1.0);
  }

  // Scale local sector coordinates into physical ring habitat metres and apply proper 180-deg
  // rotation (`det = sideSign^2 = +1`) for spinward (+W/2) vs antispinward (-W/2) rim walls.
  let sx = (lp.x + driftX) * cellWidthS;
  let sy = (lp.y + driftY) * inwardDepthM;
  let ls = sx * sideSign;
  let lu = sy * sideSign;

  let worldDs = inst.posScale.x + ls;
  let worldDu = inst.posScale.y + lu;
  let worldH = inst.posScale.z + zMeters;

  // Curved ring habitat tangent transform via `CYLINDER_MATH_WGSL` (`sincSafe`).
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = worldDs * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  // Transform outward unit normal cleanly through `sideSign` rotation and ring habitat curvature.
  let n0 = in.normBand.xyz;
  let nRot = vec3<f32>(n0.x * sideSign, n0.y * sideSign, n0.z);
  let nCurved = vec3<f32>(
    nRot.x * cosTheta - nRot.z * sinTheta,
    nRot.y,
    nRot.x * sinTheta + nRot.z * cosTheta,
  );
  let nLenSq = dot(nCurved, nCurved);
  let worldNormal = select(
    vec3<f32>(0.0, sideSign, 0.0),
    nCurved * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );

  // Material routing across super-tensile containment wall, tension collars, basalt spill-mountain
  // talus, snow-dusted upper alpine spire crags, and sunlit stratospheric cloud-shelf caps.
  var albedo = vec3<f32>(0.18, 0.21, 0.26);
  var glint: f32 = 0.22;
  var cloudMask: f32 = 0.0;
  var snowFactor: f32 = 0.0;

  if (matBand > 0.8) {
    // Stratospheric orographic cloud-shelf cap
    albedo = vec3<f32>(0.92, 0.94, 0.98);
    glint = 0.04;
    cloudMask = 1.0;
  } else if (matBand > 0.45) {
    // Upper jagged spill-mountain alpine peaks + high-altitude frost/snow shoulders
    let spireRelH = clamp(lp.z, 0.0, 1.0);
    let upSlope = clamp(worldNormal.z, 0.0, 1.0);
    snowFactor = smoothstep(snowLine, snowLine + 0.24, spireRelH) * smoothstep(0.18, 0.62, upSlope) * clamp(atmoDensity, 0.0, 1.0);
    let cragCol = inst.albedoPhase.rgb * 1.18;
    albedo = mix(cragCol, vec3<f32>(0.86, 0.9, 0.96), snowFactor * 0.88);
    glint = mix(0.12, 0.32, snowFactor);
  } else if (matBand > 0.28) {
    // Lower dredged basalt-granite spill-mountain talus slopes
    albedo = inst.albedoPhase.rgb * (0.78 + 0.3 * clamp(lp.z, 0.0, 1.0));
    glint = 0.08;
  } else if (matBand > 0.16) {
    // Sunlit containment collar bands & rim-wall crest lip
    albedo = vec3<f32>(0.34, 0.39, 0.46);
    glint = 0.68;
  } else {
    // Monumental dark matte-titanium containment wall & tapered buttress piers
    let vertGrad = 0.72 + 0.36 * altNorm;
    albedo = vec3<f32>(0.16, 0.19, 0.24) * vertGrad;
    glint = 0.36;
  }

  // Physically grounded atmospheric aerial perspective: denser lower atmosphere hazes distant
  // bases into soft horizon blue-violet while stratospheric crests & peaks stay crisp!
  let distM = sqrt(max(dot(camRelPos, camRelPos), 1.0));
  let distRatio = distM / hazeRefM;
  let altClear = mix(1.0, 0.32, smoothstep(0.18, 0.92, altNorm));
  let opticalDepth = distRatio * altClear * clamp(atmoDensity * (0.55 + 0.65 * atmoHaze), 0.0, 2.0);
  // Bounded rational transmittance `1 - 1 / (1 + od)` (zero `pow()`, strictly in `[0, 0.86]`).
  let hazeFactor = clamp((opticalDepth / (1.0 + opticalDepth)) * 0.9, 0.0, 0.86);

  let safeAlbedo = min(select(vec3<f32>(0.0), albedo, albedo >= vec3<f32>(0.0)), vec3<f32>(16.0));
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normAlt = rs_v4(rs_v3(worldNormal), rs_f16(altNorm));
  out.albedoGlint = rs_v4(rs_v3(safeAlbedo), rs_f16(glint));
  out.atmoCloud = rs_v4(rs_f16(cloudMask), rs_f16(hazeFactor), rs_f16(cloudAlpha), rs_f16(snowFactor));
  out.camRelPos = camRelPos;
  return out;
}

@fragment
fn fsRimSpire(in: VOut) -> @location(0) vec4<f32> {
  let rawN = vec3<f32>(in.normAlt.xyz);
  let nLenSq = dot(rawN, rawN);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawN * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );
  let altNorm = clamp(f32(in.normAlt.w), 0.0, 1.0);
  let albedo = vec3<f32>(in.albedoGlint.rgb);
  let glint = clamp(f32(in.albedoGlint.w), 0.0, 1.0);
  let cloudMask = clamp(f32(in.atmoCloud.x), 0.0, 1.0);
  let hazeFactor = clamp(f32(in.atmoCloud.y), 0.0, 0.9);
  let cloudAlpha = clamp(f32(in.atmoCloud.z), 0.0, 1.0);
  let snowFactor = clamp(f32(in.atmoCloud.w), 0.0, 1.0);

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let sunVis = clamp(select(0.0, frame.sunDir.w, frame.sunDir.w >= 0.0), 0.0, 1.0);
  let sunCol = min(select(vec3<f32>(0.0), frame.sunColor.rgb, frame.sunColor.rgb >= vec3<f32>(0.0)), vec3<f32>(64.0));

  let vLenSq = dot(in.camRelPos, in.camRelPos);
  let V = select(
    vec3<f32>(0.0, 0.0, 1.0),
    -in.camRelPos * inverseSqrt(max(vLenSq, 1e-12)),
    vLenSq > 1e-12,
  );

  // Soft wrap diffuse for clouds, crisp alpine relief shading for spill mountains & containment buttresses.
  let rawDot = dot(N, L);
  let rockDiff = max(rawDot, 0.0);
  let cloudWrap = clamp((rawDot + 0.45) / 1.45, 0.0, 1.0);
  let diffuse = mix(rockDiff, cloudWrap, cloudMask);

  // Analytic grazing specular glint along hull buttress ribs & frosted crests (zero `pow()`).
  var spec = vec3<f32>(0.0);
  if (rockDiff > 1e-4 && sunVis > 1e-4 && glint > 0.08) {
    let hVec = L + V;
    let hLenSq = dot(hVec, hVec);
    if (hLenSq > 1e-10) {
      let H = hVec * inverseSqrt(hLenSq);
      let ndoth = max(dot(N, H), 0.0);
      let h2 = ndoth * ndoth;
      let h4 = h2 * h2;
      let h8 = h4 * h4;
      let specCol = mix(vec3<f32>(0.42, 0.48, 0.58), vec3<f32>(0.95, 0.97, 1.0), snowFactor);
      spec = specCol * sunCol * (h8 * 0.52 * glint * sunVis);
    }
  }

  let rawAtmoTint = min(select(vec3<f32>(0.0), rsParams.atmoTint.rgb, rsParams.atmoTint.rgb >= vec3<f32>(0.0)), vec3<f32>(16.0));
  let atmoTint = max(rawAtmoTint, vec3<f32>(0.08, 0.12, 0.22));
  let skyAmbient = mix(vec3<f32>(0.025, 0.036, 0.068), atmoTint * (0.42 * sunVis + 0.05), 0.72);
  let bounceAmbient = vec3<f32>(0.055, 0.05, 0.048) * (0.25 + 0.75 * sunVis);
  let upMix = 0.5 + 0.5 * N.z;
  let hemi = mix(bounceAmbient, skyAmbient, upMix);

  // Warm sunlit stratospheric silver-gold rim scatter on cloud-shelf caps.
  let forwardScatter = max(dot(-V, L), 0.0);
  let fs2 = forwardScatter * forwardScatter;
  let cloudSilver = sunCol * (cloudMask * cloudAlpha * sunVis * (0.28 + 0.45 * fs2) * upMix);

  let surfaceLit = albedo * (hemi + sunCol * (diffuse * 1.28 * sunVis)) + spec + cloudSilver;

  // Horizon aerial-perspective scatter color: sun-tinted atmospheric blue-violet by day, deep indigo at night.
  let horizonCol = atmoTint * (0.36 * sunVis + 0.03) + sunCol * ((0.18 + 0.22 * fs2) * sunVis);
  let blended = mix(surfaceLit, horizonCol, hazeFactor * (1.0 - 0.35 * cloudMask));

  // Faint stratospheric crest catch-light so the 1,600 km rim lip reads cleanly against deep space.
  let rimCrestBoost = smoothstep(0.94, 1.0, altNorm) * (0.06 + 0.14 * sunVis) * (1.0 - cloudMask);
  let finalCol = blended + sunCol * rimCrestBoost;
  return vec4<f32>(clampRimSpiresHdr(finalCol, RS_MAX_HDR), 1.0);
}
