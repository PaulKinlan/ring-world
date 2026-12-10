// Instanced coastal sailing craft & V-shaped Kelvin foam wakes (`?flags=sea-traffic`, order 286).
// Prepended by `pass.ts` with f16/f32 type aliases (`stf16`, `stvec2..stvec4`), FRAME_UNIFORMS_WGSL,
// and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call coalesced into `sharedColorPass` (reversed-Z `depthCompare: 'greater'`,
//   `depthWriteEnabled: true`, outward CW winding `frontFace: 'cw', cullMode: 'back'`).
// - ZERO scale shrinking across full 4.0 km draw range (smooth IGN screen-door dither fade ONLY
//   when `distFade < 0.995` in 3.2..4.0 km); animated Kelvin wake chevron breakup & gentle wave
//   pitching frozen cleanly to exact 0-px delta under `reducedMotion`.
// - Warm mast-head dusk/night navigation lantern (`sunVis`-gated); zero `pow()` calls.

struct SeaTrafficParams {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: drawDistanceM, w: hdrCap (hue-preserving linear radiance cap)
  config: vec4<f32>,
};

const ST_HDR_CAP: f32 = 2.6;

fn clampSeaTrafficHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(ST_HDR_CAP, capIn, capIn == capIn && capIn > 0.0);
  let r = select(0.0, rgb.x, rgb.x == rgb.x && rgb.x > 0.0);
  let g = select(0.0, rgb.y, rgb.y == rgb.y && rgb.y > 0.0);
  let b = select(0.0, rgb.z, rgb.z == rgb.z && rgb.z > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = select(1.0, cap / peak, peak > cap);
  return clean * scale;
}

struct SeaVesselInstance {
  // xyz: camera-relative tangent ds, du, waterLevelH (m); w: vessel scaleM
  posScale: vec4<f32>,
  // x: yawRad, y: distFade [0..1], z: speedNorm [0..1], w: seedPhase [0..1]
  orientFade: vec4<f32>,
  // rgb: hull linear albedo, w: encoded sail palette index
  hullSail: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> stParams: SeaTrafficParams;
@group(0) @binding(2) var<storage, read> stVessels: array<SeaVesselInstance>;

struct VIn {
  // xyz: local vessel metres (+x bow, +y starboard, +z up), w: matCode (0 hull, 0.45 sail, 0.72 wake, 0.95 lantern)
  @location(0) posMat: vec4<f32>,
  // xyz: outward CW unit normal, w: auxMask (deck contrast / sail belly / wake trail t [0..1] / lantern)
  @location(1) normAux: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: matCode
  @location(0) normMat: stvec4,
  // rgb: base linear albedo, w: distFade
  @location(1) albedoFade: stvec4,
  // x: auxMask, y: duskLanternGlow, z: speedNorm, w: seedPhase
  @location(2) auxGlow: stvec4,
  @location(3) camRelPos: vec3<f32>,
};

fn ignDither(fragXY: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
}

fn sailPalette(idx: i32) -> vec3<f32> {
  if (idx == 1) {
    return vec3<f32>(0.92, 0.90, 0.86);
  } else if (idx == 2) {
    return vec3<f32>(0.78, 0.46, 0.26);
  } else if (idx == 3) {
    return vec3<f32>(0.82, 0.76, 0.58);
  }
  return vec3<f32>(0.86, 0.82, 0.74);
}

@vertex
fn vsSeaVessel(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let v = stVessels[instIdx];
  let distFade = clamp(v.orientFade.y, 0.0, 1.0);

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let scaleM = max(0.35, v.posScale.w);
  let yaw = v.orientFade.x;
  let speedNorm = v.orientFade.z;
  let seedPhase = v.orientFade.w;
  let matCode = in.posMat.w;
  let auxMask = in.normAux.w;

  let animTime = stParams.config.x;
  let motionScale = clamp(stParams.config.y, 0.0, 1.0);
  let isWake = matCode > 0.62 && matCode < 0.85;
  let isSail = matCode > 0.30 && matCode <= 0.62;

  var lp = in.posMat.xyz;
  // Gentle maritime swell heave, pitching & sail luff (wake stays flat on water plane z = 0.18).
  let waveAngle = (animTime * 0.42 + seedPhase * 6.2831853) * motionScale;
  if (!isWake) {
    let pitch = 0.032 * sin(waveAngle) * motionScale;
    let roll = 0.045 * cos(waveAngle * 0.73 + 1.1) * motionScale;
    let heave = 0.12 * sin(waveAngle * 1.15) * motionScale;
    let px = lp.x - lp.z * pitch;
    let py = lp.y - lp.z * roll;
    let pz = lp.z + lp.x * pitch + lp.y * roll + heave;
    lp = vec3<f32>(px, py, pz);
    if (isSail) {
      // Subtle wind belly breath in sail center.
      lp.y += 0.18 * auxMask * sin(waveAngle * 1.9 + lp.z * 0.3) * motionScale;
    }
  }

  // Full physical dimensions at all distances — ZERO scale shrinking!
  let sx = lp.x * scaleM;
  let sy = lp.y * scaleM;
  let sz = lp.z * scaleM;

  let cy = cos(yaw);
  let syaw = sin(yaw);
  let ls = sx * cy - sy * syaw;
  let lu = sx * syaw + sy * cy;

  let worldDs = v.posScale.x + ls;
  let worldDu = v.posScale.y + lu;
  let worldH = v.posScale.z + sz;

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

  let nIn = in.normAux.xyz;
  let nYaw = vec3<f32>(nIn.x * cy - nIn.y * syaw, nIn.x * syaw + nIn.y * cy, nIn.z);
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

  var albedo = v.hullSail.rgb;
  if (matCode < 0.25 && auxMask > 0.2) {
    // Warm teak deck & cabin superstructure contrast.
    albedo = mix(vec3<f32>(0.42, 0.30, 0.19), vec3<f32>(0.76, 0.74, 0.70), smoothstep(0.35, 0.5, auxMask));
  } else if (isSail) {
    let palIdx = i32(floor(max(0.0, v.hullSail.w))) % 4;
    albedo = sailPalette(palIdx);
  } else if (isWake) {
    albedo = vec3<f32>(0.84, 0.90, 0.94);
  } else if (matCode > 0.85) {
    albedo = vec3<f32>(1.0, 0.74, 0.32);
  }

  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let duskWeight = 1.0 - smoothstep(0.08, 0.48, sunVis);
  let lanternGlow = select(0.0, mix(0.18, 1.95, duskWeight) * distFade, matCode > 0.85);

  let safeNorm = clamp(worldNormal, vec3<f32>(-1.0), vec3<f32>(1.0));
  let safeAlbedo = clamp(albedo, vec3<f32>(0.0), vec3<f32>(64.0));
  let safeMat = clamp(matCode, 0.0, 1.0);
  let safeAux = clamp(auxMask, 0.0, 1.0);
  let safeLantern = clamp(lanternGlow, 0.0, 64.0);
  let safeSpeed = clamp(speedNorm, 0.0, 1.0);
  let safeSeed = clamp(seedPhase, 0.0, 1.0);

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normMat = stvec4(stvec3(safeNorm), stf16(safeMat));
  out.albedoFade = stvec4(stvec3(safeAlbedo), stf16(distFade));
  out.auxGlow = stvec4(stf16(safeAux), stf16(safeLantern), stf16(safeSpeed), stf16(safeSeed));
  out.camRelPos = camRelPos;
  return out;
}

@fragment
fn fsSeaVessel(in: VOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.albedoFade.w);
  let matCode = f32(in.normMat.w);
  let auxMask = f32(in.auxGlow.x);
  let lanternGlow = f32(in.auxGlow.y);
  let seedPhase = f32(in.auxGlow.w);

  // Outer-range 3.2..4.0 km smooth dither dissolve (zero geometric scale shrinking).
  var coverage = distFade;
  if (matCode > 0.62 && matCode < 0.85) {
    // Animated Kelvin foam wake ripple breakup fading smoothly toward trailing stern tail.
    let animPhase = stParams.config.x * 2.2 * clamp(stParams.config.y, 0.0, 1.0);
    let ripple = 0.55 + 0.45 * sin(auxMask * 22.0 - animPhase + seedPhase * 12.0);
    let tailFade = (1.0 - smoothstep(0.12, 1.0, auxMask)) * (0.65 + 0.35 * ripple);
    coverage = distFade * tailFade;
  }
  if (coverage < 0.995) {
    if (ignDither(in.clipPos.xy) > coverage) {
      discard;
    }
  }

  let N = vec3<f32>(in.normMat.xyz);
  let albedo = vec3<f32>(in.albedoFade.rgb);

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  let rawNdotL = dot(N, L);
  let ndotl = max(rawNdotL, 0.0);
  // Warm sunlit canvas translucency through billowed triangular sails.
  let isSail = matCode > 0.30 && matCode <= 0.62;
  let sailBacklit = select(0.0, max(-rawNdotL, 0.0) * 0.48, isSail);
  let direct = albedo * sunCol * ((ndotl * 1.55 + sailBacklit) * sunVis);

  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.025, 0.038, 0.065));
  let seaBounce = vec3<f32>(0.045, 0.075, 0.095) * (0.28 + 0.72 * sunVis);
  let hemi = mix(seaBounce, skyCol, upFactor);

  let emissive = select(vec3<f32>(0.0), vec3<f32>(1.0, 0.68, 0.24) * lanternGlow, lanternGlow > 0.01);
  let color = albedo * hemi + direct + emissive;
  return vec4<f32>(clampSeaTrafficHdr(color, stParams.config.w), 1.0);
}
