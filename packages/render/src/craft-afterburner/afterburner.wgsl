// Procedural 3D glowing ion-drive starship & flycycle afterburner exhaust plumes
// (`?flags=craft-afterburner`, order 359).
// Prepended with `abf16`/`abv*` aliases + `FRAME_UNIFORMS_WGSL` + `CYLINDER_MATH_WGSL` in pass.ts.
// Pure algebraic shading, strictly f32 phases/geometry, bounded f16 HDR color math, zero discards.

const AB_TWO_PI: f32 = 6.283185307179586;
const AB_PULSE_HZ: f32 = 0.22; // <= 0.25 Hz WCAG-safe thruster flicker

struct AfterburnerUniforms {
  // x: ds, y: du, z: h, w: craftScaleM
  anchor: vec4<f32>,
  // xyz: unit forward heading, w: plumeLengthM
  fwd: vec4<f32>,
  // xyz: unit lateral right, w: nozzleRadiusM
  right: vec4<f32>,
  // xyz: unit local up, w: wingHalfSpanM (0 flycycle, >0 twin ship drives)
  up: vec4<f32>,
  // x: cruiseIntensity, y: boostFactor, z: overdriveFactor, w: shockNodeIntensity
  regime: vec4<f32>,
  // x: animTime (0 when reducedMotion), y: motionScale, z: tierId (2=flycycle, 3=ship), w: plumeIntensity
  anim: vec4<f32>,
  // rgb: star tint, w: aftOffsetM
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ab: AfterburnerUniforms;

struct VIn {
  // x: axialPos (0 nozzle .. -1 aft), y: cosTheta, z: sinTheta, w: radialProfile
  @location(0) geom: vec4<f32>,
  // x: phiRad, y: vAxial (0..1), z: partId (0=outer sheath, 1=inner core, 2=shock node), w: subIdx
  @location(1) attrs: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) viewDotN: abf16,
  @location(1) uvPhi: vec2<f32>,
  @location(2) @interpolate(flat) partMeta: vec2<f32>,
  @location(3) @interpolate(flat) plumeTint: abv3,
  @location(4) @interpolate(flat) odMixCol: abv3,
};

@vertex
fn vsAfterburner(v: VIn, @builtin(instance_index) inst: u32) -> VOut {
  var out: VOut;
  let axialPos = v.geom.x;
  let cosT = v.geom.y;
  let sinT = v.geom.z;
  let radialProfile = v.geom.w;
  let partId = v.attrs.z;
  let subIdx = v.attrs.w;

  let plumeLen = max(ab.fwd.w, 0.5);
  let nozzleR = max(ab.right.w, 0.15);
  let wingSpan = ab.up.w;
  let aftOffset = ab.tint.w;
  let isNode = partId > 1.5;

  // Instance 0 -> single center (`flycycle`, wingSpan == 0) or port (`-wingSpan`);
  // Instance 1 -> starboard (`+wingSpan`) on twin-engine `ship`.
  let wingSide = select(-1.0, 1.0, inst > 0u);
  let lateralShiftM = wingSide * wingSpan;

  // Subtle plasma shear wave keeps exhaust tips alive cleanly in f32 (frozen when motionScale == 0).
  let wave = 1.0 + 0.06 * ab.anim.y * sin(ab.anim.x * (AB_TWO_PI * AB_PULSE_HZ) + v.attrs.y * 6.0 - subIdx * 1.4);
  let radiusScale = select(nozzleR * wave, nozzleR * 1.18 * wave, isNode);
  let axialScale = select(plumeLen, plumeLen * 0.82, isNode);

  let radialDir = ab.right.xyz * cosT + ab.up.xyz * sinT;
  let localOffset =
    ab.fwd.xyz * (-aftOffset + axialPos * axialScale) +
    ab.right.xyz * lateralShiftM +
    radialDir * (radialProfile * radiusScale);

  // Smooth outward normal in craft tangent space for Fresnel glow rolloff.
  let axialSlope = select(0.28, (0.5 - v.attrs.y) * 1.35, isNode);
  let rawN = ab.fwd.xyz * axialSlope + radialDir;
  let localN = rawN * inverseSqrt(max(dot(rawN, rawN), 1e-8));

  let ds = ab.anchor.x;
  let du = ab.anchor.y;
  let h = ab.anchor.z;
  let radiusRing = max(frame.ring.x, 1000.0);
  let camH = frame.cameraRing.z;
  let anchorCamRel = cylinderCamRelPos(ds, du, h, camH, radiusRing);
  let worldOffset = cylinderRotateNormal(localOffset, ds, radiusRing);
  let worldPos = anchorCamRel + worldOffset;
  let worldN = cylinderRotateNormal(localN, ds, radiusRing);

  let viewLenSq = max(dot(worldPos, worldPos), 1e-6);
  let toCam = -worldPos * inverseSqrt(viewLenSq);
  let absDot = clamp(abs(dot(worldN, toCam)), 0.0, 1.0);

  // Hoist flight-regime palette mixes from per-pixel FS into VS (uniform across vertex).
  let boost = clamp(ab.regime.y, 0.0, 1.35);
  let overdrive = clamp(ab.regime.z, 0.0, 1.35);
  let boostMix = clamp(boost * 0.85, 0.0, 1.0);
  let odMix = clamp(overdrive * 0.90, 0.0, 1.0);
  let cobaltCol = vec3<f32>(0.22, 0.56, 1.35);
  let cyanCol = vec3<f32>(0.30, 0.96, 1.45);
  let whiteGoldCol = vec3<f32>(1.55, 1.32, 0.78);
  let outerCol = mix(mix(cobaltCol, cyanCol, boostMix), whiteGoldCol, odMix * 0.72);
  let coreCool = vec3<f32>(0.58, 0.88, 1.48);
  let coreHot = vec3<f32>(1.85, 1.65, 1.15);
  let coreCol = mix(coreCool, coreHot, clamp(boostMix * 0.45 + odMix * 0.85, 0.0, 1.0));
  let starMod = mix(vec3<f32>(1.0), ab.tint.rgb, 0.20);
  let isInner = partId > 0.5;
  let basePlume = select(outerCol, coreCol, isInner) * starMod;
  let ringWarm = mix(outerCol, coreHot, clamp(odMix + 0.35, 0.0, 1.0));

  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.viewDotN = abf16(absDot);
  out.uvPhi = vec2<f32>(v.attrs.x, v.attrs.y);
  out.partMeta = vec2<f32>(partId, subIdx);
  out.plumeTint = abv3(select(basePlume, outerCol, isNode));
  out.odMixCol = abv3(ringWarm);
  return out;
}

@fragment
fn fsAfterburner(in: VOut) -> @location(0) vec4<f32> {
  let phi = in.uvPhi.x;
  let vAxial = clamp(in.uvPhi.y, 0.0, 1.0);
  let partId = in.partMeta.x;
  let subIdx = in.partMeta.y;

  let animTime = ab.anim.x;
  let motion = ab.anim.y;
  let plumeIntensity = ab.anim.w;

  let viewDot = clamp(f32(in.viewDotN), 0.0, 1.0);
  let fresnelBase = abf16(1.0 - viewDot);
  let fresnelSq = fresnelBase * fresnelBase;

  if (partId > 1.5) {
    // Glowing shock-node rings trailing aft along exhaust centerline.
    let nodeIntensity = ab.regime.w;
    if (nodeIntensity <= 0.005) {
      return vec4<f32>(0.0);
    }
    let axialCore = smoothstep(0.0, 0.44, vAxial) * (1.0 - smoothstep(0.56, 1.0, vAxial));
    let ridge = abf16(axialCore * axialCore);
    let rim = abf16(0.55) + abf16(0.45) * (abf16(1.0) - fresnelSq * abf16(0.42));
    let pulse = abf16(1.0 + 0.14 * motion * sin(animTime * (AB_TWO_PI * AB_PULSE_HZ) - subIdx * 1.55));
    let stepDecay = abf16(max(1.0 - subIdx * 0.24, 0.35));
    let ringTint = mix(in.plumeTint, in.odMixCol, ridge);
    let energy = abf16(nodeIntensity) * ridge * rim * pulse * stepDecay * abf16(1.45);
    return vec4<f32>(vec3<f32>(ringTint * energy), 0.0);
  }

  let isInner = partId > 0.5;
  // Strictly ascending smoothsteps: soft nozzle entrance & smooth aft plasma dissipation.
  let bellIn = smoothstep(0.0, 0.10, vAxial);
  let aftOut = 1.0 - smoothstep(0.18, 1.0, vAxial);

  // Subtle plasma shear swirl strictly computed in f32 (zero phase quantization at high timeS).
  let swirlPhase1 = phi * 4.0 - vAxial * 9.0 - animTime * 4.8 * motion;
  let swirlPhase2 = phi * 2.0 + vAxial * 6.0 - animTime * 3.1 * motion;
  let swirlRaw = 0.5 + 0.30 * sin(swirlPhase1) + 0.20 * cos(swirlPhase2);
  let swirl = abf16(0.72 + 0.28 * clamp(swirlRaw, 0.0, 1.0));

  let envelope = abf16(bellIn * aftOut);
  let rimWeight = select(
    abf16(0.30) + abf16(0.78) * fresnelBase,
    abf16(0.45) + abf16(0.55) * (abf16(1.0) - fresnelSq * abf16(0.5)),
    isInner,
  );
  let layerGain = select(abf16(0.74), abf16(1.22), isInner);
  let energy = abf16(plumeIntensity) * envelope * rimWeight * swirl * layerGain;

  return vec4<f32>(vec3<f32>(in.plumeTint * energy), 0.0);
}
