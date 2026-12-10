// Instanced Niven Ringworld cat-folk sky-riders on swept-wing luminescent ring-flycycles
// with trailing plasma slipstream chevrons (`?flags=sky-riders`, order 236).
// Prepended by `pass.ts` with f16/f32 type aliases (`sr_f16`, `sr_v2..sr_v4`), FRAME_UNIFORMS_WGSL,
// and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call coalesced into `sharedColorPass` when depth is writable
//   (reversed-Z `depthCompare: 'greater'`, `depthWriteEnabled: true`, outward CW winding
//   `frontFace: 'cw', cullMode: 'back'`).
// - Procedural slipstream cloak flutter & pulsing plasma wake chevrons strictly scaled by
//   `motionScale` (`0.0` under `reducedMotion` -> exact 0-px freeze).
// - Zero scale shrinking across 2.4 km range (smooth IGN screen-door dither fade in outer 20%);
//   zero `pow()`, zero `dpdx`/`dpdy`/`fwidth`, zero barriers.

const SR_MAX_HDR: f32 = 3.2;

// Metal 3 -ffast-math-safe hue-preserving HDR cap using ordered comparisons (no self-equality).
fn clampSkyRidersHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, min(rgb.r, 65504.0), rgb.r >= 0.0),
    select(0.0, min(rgb.g, 65504.0), rgb.g >= 0.0),
    select(0.0, min(rgb.b, 65504.0), rgb.b >= 0.0),
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, maxHdr / max(peak, 1e-5), peak > maxHdr);
  return safe * scale;
}

struct SkyRidersParams {
  // x: animTimeS (wrapped [0, 1024)), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: drawDistanceM, w: reserved
  config: vec4<f32>,
};

struct SkyRiderInstance {
  // xyz: camera-relative tangent ds, du, absH (m); w: craft scaleM
  posScale: vec4<f32>,
  // x: yawRad, y: bankRollRad, z: pitchRad, w: distFade [0..1]
  orientFade: vec4<f32>,
  // rgb: linear metallic hull albedo, w: craftPhase [0..1]
  hullPhase: vec4<f32>,
  // rgb: luminescent plasma glow color, w: cloakPaletteSlot [0..1]
  glowCloak: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> srParams: SkyRidersParams;
@group(0) @binding(2) var<storage, read> srCraft: array<SkyRiderInstance>;

struct VIn {
  // xyz: local flycycle+rider coordinates (+x nose, +y right wing, +z up), w: partMask [0..1]
  @location(0) posPart: vec4<f32>,
  // xyz: outward CW unit normal, w: materialBand [0..1]
  @location(1) normBand: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: distFade
  @location(0) normFade: sr_v4,
  // rgb: linear surface albedo, w: metallic sheen factor [0..1]
  @location(1) albedoMetal: sr_v4,
  // rgb: self-lit luminescent plasma emissive, w: emissiveMask [0..1]
  @location(2) emissiveMask: sr_v4,
  @location(3) camRelPos: vec3<f32>,
};

fn srIgnDither(fragXY: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
}

fn srCloakColor(slot: f32) -> vec3<f32> {
  // 4 distinct Niven patrol-clan cloak banners (crimson, royal indigo, saffron-gold, sunlit ivory).
  let c0 = vec3<f32>(0.58, 0.11, 0.12);
  let c1 = vec3<f32>(0.14, 0.18, 0.48);
  let c2 = vec3<f32>(0.64, 0.44, 0.12);
  let c3 = vec3<f32>(0.66, 0.62, 0.54);
  if (slot < 0.2) {
    return c0;
  }
  if (slot < 0.5) {
    return c1;
  }
  if (slot < 0.85) {
    return c2;
  }
  return c3;
}

@vertex
fn vsSkyRider(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  var out: VOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.normFade = sr_v4(sr_v3(0.0, 0.0, 1.0), sr_f16(0.0));
  out.albedoMetal = sr_v4(sr_v3(0.0, 0.0, 0.0), sr_f16(0.0));
  out.emissiveMask = sr_v4(sr_v3(0.0, 0.0, 0.0), sr_f16(0.0));
  out.camRelPos = vec3<f32>(0.0);

  let craft = srCraft[instIdx];
  let rawFade = craft.orientFade.w;
  let distFade = select(0.0, clamp(rawFade, 0.0, 1.0), rawFade >= 0.0);
  if (distFade <= 0.015) {
    return out;
  }

  let scaleM = max(1.0, craft.posScale.w);
  let yaw = craft.orientFade.x;
  let bankRoll = craft.orientFade.y;
  let pitch = craft.orientFade.z;
  let craftPhase = craft.hullPhase.w;

  let animTime = srParams.config.x;
  let motionScale = clamp(srParams.config.y, 0.0, 1.0);
  let partMask = clamp(in.posPart.w, 0.0, 1.0);
  let matBand = clamp(in.normBand.w, 0.0, 1.0);

  var lp = in.posPart.xyz;

  // Slipstream flutter on twin flowing cat-rider cloak streamers (partMask in [0.40, 0.78]).
  if (partMask >= 0.4 && partMask <= 0.78) {
    let cloakFlex = clamp((partMask - 0.4) * (1.0 / 0.35), 0.0, 1.0);
    let flutterArg = (animTime * 13.5 + craftPhase * 6.2831853) * motionScale - lp.x * 11.0;
    let waveZ = sin(flutterArg) * 0.036 * cloakFlex * motionScale;
    let waveY = cos(flutterArg * 0.78 + 1.1) * 0.022 * cloakFlex * motionScale;
    lp.z += waveZ;
    lp.y += waveY;
  }

  // Subtle traveling slipstream expansion pulse on trailing plasma chevrons (partMask >= 0.84).
  var wakePulse: f32 = 1.0;
  if (partMask >= 0.84) {
    let chevronArg = (animTime * 9.5 + craftPhase * 6.2831853) * motionScale + lp.x * 5.2;
    let pulseWave = 0.5 + 0.5 * sin(chevronArg);
    wakePulse = mix(1.0, 0.72 + 0.56 * pulseWave, motionScale);
    let wakeSpread = 1.0 + 0.055 * (pulseWave - 0.5) * motionScale;
    lp.y *= wakeSpread;
  }

  // Uniform physical craft scale (ZERO scale shrinking with distance!).
  let sx = lp.x * scaleM;
  let sy = lp.y * scaleM;
  let sz = lp.z * scaleM;

  // Local orientation: pitch around +y, bank roll around +x, then yaw in ring tangent plane.
  let cp = cos(pitch);
  let sp = sin(pitch);
  let px = sx * cp - sz * sp;
  let py = sy;
  let pz = sx * sp + sz * cp;

  let cr = cos(bankRoll);
  let sr = sin(bankRoll);
  let ry = py * cr - pz * sr;
  let rz = py * sr + pz * cr;

  let cy = cos(yaw);
  let syaw = sin(yaw);
  let ls = px * cy - ry * syaw;
  let lu = px * syaw + ry * cy;

  let worldDs = craft.posScale.x + ls;
  let worldDu = craft.posScale.y + lu;
  let worldH = craft.posScale.z + rz;

  // Curved ringworld / O'Neill cylinder tangent transform (CYLINDER_MATH_WGSL).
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

  // Transform outward unit normal through pitch, roll, yaw, and ring curvature.
  let n0 = in.normBand.xyz;
  let nPitch = vec3<f32>(n0.x * cp - n0.z * sp, n0.y, n0.x * sp + n0.z * cp);
  let nRoll = vec3<f32>(nPitch.x, nPitch.y * cr - nPitch.z * sr, nPitch.y * sr + nPitch.z * cr);
  let nYaw = vec3<f32>(nRoll.x * cy - nRoll.y * syaw, nRoll.x * syaw + nRoll.y * cy, nRoll.z);
  let rotNorm = vec3<f32>(
    nYaw.x * cosTheta - nYaw.z * sinTheta,
    nYaw.y,
    nYaw.x * sinTheta + nYaw.z * cosTheta,
  );
  let nLenSq = dot(rotNorm, rotNorm);
  let worldNormal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotNorm * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );

  // Route surface albedo, metallic glint, and luminescent plasma emissive cleanly by matBand.
  let safeHull = vec3<f32>(
    select(0.0, clamp(craft.hullPhase.r, 0.0, 4.0), craft.hullPhase.r >= 0.0),
    select(0.0, clamp(craft.hullPhase.g, 0.0, 4.0), craft.hullPhase.g >= 0.0),
    select(0.0, clamp(craft.hullPhase.b, 0.0, 4.0), craft.hullPhase.b >= 0.0),
  );
  let safeGlow = vec3<f32>(
    select(0.0, clamp(craft.glowCloak.r, 0.0, 8.0), craft.glowCloak.r >= 0.0),
    select(0.0, clamp(craft.glowCloak.g, 0.0, 8.0), craft.glowCloak.g >= 0.0),
    select(0.0, clamp(craft.glowCloak.b, 0.0, 8.0), craft.glowCloak.b >= 0.0),
  );
  var albedo = safeHull;
  var metallic: f32 = 0.72;
  var emissive = vec3<f32>(0.0);
  var eMask: f32 = 0.0;

  if (matBand > 0.75) {
    // Wingtip luminous vanes, thruster nozzle, & trailing plasma slipstream chevrons.
    let rearFalloff = clamp(1.12 + in.posPart.x * 0.48, 0.35, 1.15);
    albedo = safeGlow * 0.35;
    metallic = 0.1;
    emissive = safeGlow * (rearFalloff * wakePulse * 1.18);
    eMask = 1.0;
  } else if (matBand > 0.5) {
    // Flowing rider cloak banner.
    albedo = srCloakColor(craft.glowCloak.w);
    metallic = 0.08;
  } else if (matBand > 0.3) {
    // Warm Niven feline ochre-bronze fur (rider torso, muzzle, pointed upright ears).
    albedo = vec3<f32>(0.56, 0.33, 0.15);
    metallic = 0.12;
  } else if (matBand > 0.14) {
    // Dark structural hull trim & ventral keel.
    albedo = safeHull * 0.42;
    metallic = 0.55;
  }

  let clampedAlbedo = min(max(albedo, vec3<f32>(0.0)), vec3<f32>(4.0));
  let clampedEmissive = clampSkyRidersHdr(emissive, SR_MAX_HDR);
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normFade = sr_v4(sr_v3(worldNormal), sr_f16(distFade));
  out.albedoMetal = sr_v4(sr_v3(clampedAlbedo), sr_f16(metallic));
  out.emissiveMask = sr_v4(sr_v3(clampedEmissive), sr_f16(eMask));
  out.camRelPos = camRelPos;
  return out;
}

@fragment
fn fsSkyRider(in: VOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.normFade.w);
  if (distFade < 0.995) {
    if (srIgnDither(in.clipPos.xy) > distFade) {
      discard;
    }
  }

  let rawN = vec3<f32>(in.normFade.xyz);
  let nLenSq = dot(rawN, rawN);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawN * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );
  let albedo = vec3<f32>(in.albedoMetal.rgb);
  let metallic = clamp(f32(in.albedoMetal.w), 0.0, 1.0);
  let emissive = vec3<f32>(in.emissiveMask.rgb);
  let eMask = clamp(f32(in.emissiveMask.w), 0.0, 1.0);

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let rawSunVis = frame.sunDir.w;
  let sunVis = select(0.0, clamp(rawSunVis, 0.0, 1.0), rawSunVis >= 0.0);
  let sunCol = vec3<f32>(
    select(0.0, min(frame.sunColor.r, 1e4), frame.sunColor.r >= 0.0),
    select(0.0, min(frame.sunColor.g, 1e4), frame.sunColor.g >= 0.0),
    select(0.0, min(frame.sunColor.b, 1e4), frame.sunColor.b >= 0.0),
  );

  let vLenSq = dot(in.camRelPos, in.camRelPos);
  let V = select(
    vec3<f32>(0.0, 0.0, 1.0),
    -in.camRelPos * inverseSqrt(max(vLenSq, 1e-12)),
    vLenSq > 1e-12,
  );

  let ndotl = max(dot(N, L), 0.0);
  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4 && metallic > 0.05) {
    let hVec = L + V;
    let hLenSq = dot(hVec, hVec);
    if (hLenSq > 1e-10) {
      let H = hVec * inverseSqrt(hLenSq);
      let ndoth = max(dot(N, H), 0.0);
      let h2 = ndoth * ndoth;
      let h4 = h2 * h2;
      let h16 = h4 * h4 * h4 * h4;
      let specCol = mix(vec3<f32>(0.35), albedo * 1.4 + vec3<f32>(0.25), metallic);
      spec = specCol * sunCol * (h16 * 0.85 * metallic * sunVis);
    }
  }

  let direct = albedo * sunCol * (ndotl * 1.35 * sunVis) + spec;

  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.035, 0.055, 0.095));
  let groundBounce = vec3<f32>(0.085, 0.075, 0.06) * (0.28 + 0.72 * sunVis);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Subtle nocturnal/twilight plasma glow boost so luminescent flycycles shimmer against dark skies.
  let nightBoost = mix(1.45, 1.0, sunVis);
  let color = albedo * hemi * (1.0 - 0.5 * eMask) + direct + emissive * nightBoost;
  return vec4<f32>(clampSkyRidersHdr(color, SR_MAX_HDR), 1.0);
}
