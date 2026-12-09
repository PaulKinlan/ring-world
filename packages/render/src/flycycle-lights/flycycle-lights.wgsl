// Niven Ringworld Feline Sky-Rider Navigation Strobes & Bio-Luminescent Canopy Halo Trail
// (`?flags=flycycle-lights`, order 417).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(90, visible)`: 3 beacon flare quads + 12 halo wake segments),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// strict f32 trig evaluation in VS -> bounded [0, 1] / [-1, +1] scalars into FS,
// zero unsupported math, zero screen derivatives, zero barriers, smoothstep(lo < hi).

struct FlycycleLightsUniforms {
  // x: animTimeS (0 under reducedMotion, wrapped mod 4096), y: maxAlpha (<= 0.40),
  // z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: warm amber starboard strobe beacon tint, w: sunGain (0..1)
  amberColor: vec4<f32>,
  // rgb: bioluminescent emerald port strobe beacon tint, w: archBrightnessDial
  emeraldColor: vec4<f32>,
  // rgb: glowing canopy halo trail bio-teal tint, w: densityGain (0..1)
  haloTrailColor: vec4<f32>,
};

struct FlycycleLightInstance {
  // x: noseDs, y: noseDu, z: altM, w: trailLenM
  noseAndTrail: vec4<f32>,
  // x: dirS, y: dirU, z: wingHalfSpanM, w: strobeRadiusM
  dirAndSpan: vec4<f32>,
  // x: bankAmpM, y: glideClimbM, z: phase01, w: density
  arcAndStrobe: vec4<f32>,
  // x: planarDist, yzw: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (-1..1 for strobe flare; t 0..1 for wake), y: v (-1..1),
  // z: strobePulse (bounded 0..1), w: wakeShimmer (bounded 0..1)
  @location(0) uvAndPulse: fl_vec4,
  // x: kindTag (0 = port emerald, 0.35 = starboard amber, 0.7 = nose gold, 1.0 = canopy trail),
  // y: density (0..1), z: distanceFade (0..1), w: reserved
  @location(1) @interpolate(flat) lightMeta: fl_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fl: FlycycleLightsUniforms;
@group(0) @binding(2) var<storage, read> lights: array<FlycycleLightInstance>;

const FL_TAU: f32 = 6.28318530718;
const FL_STROBE_VERTS: u32 = 18u;
const FL_WAKE_SEGMENTS: u32 = 12u;
const FL_INV_WAKE_SEGS: f32 = 1.0 / 12.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let li = lights[iid];
  let dirS = li.dirAndSpan.x;
  let dirU = li.dirAndSpan.y;
  let perpS = -dirU;
  let perpU = dirS;
  let wingHalfSpan = li.dirAndSpan.z;
  let strobeR = li.dirAndSpan.w;
  let trailLen = li.noseAndTrail.w;
  let bankAmp = li.arcAndStrobe.x;
  let glideClimb = li.arcAndStrobe.y;
  let phase01 = li.arcAndStrobe.z;
  let density = li.arcAndStrobe.w;
  let animTimeS = fl.params.x;

  // Evaluate smooth calm beacon strobe pulses strictly in f32 inside @vertex.
  let strobeAngle = animTimeS * 2.6 + phase01 * FL_TAU;
  let pulsePort = 0.42 + 0.58 * (0.5 + 0.5 * sin(strobeAngle));
  let pulseStarboard = 0.42 + 0.58 * (0.5 + 0.5 * sin(strobeAngle + 1.5707963));
  let pulseNose = 0.48 + 0.52 * (0.5 + 0.5 * cos(strobeAngle * 1.5));

  var ds = li.noseAndTrail.x;
  var du = li.noseAndTrail.y;
  var h = li.noseAndTrail.z;
  var uCoord = 0.0;
  var vCoord = 0.0;
  var pulseOut = 1.0;
  var shimmerOut = 1.0;
  var kindTag = 1.0;

  if (vid < FL_STROBE_VERTS) {
    // 3 navigation strobe billboard diamonds: 0 = port emerald, 1 = starboard amber, 2 = nose gold.
    let beaconIdx = vid / 6u;
    let corner = vid - beaconIdx * 6u;
    var cx = -1.0;
    var cy = -1.0;
    if (corner == 1u) {
      cx = 1.0;
      cy = -1.0;
    } else if (corner == 2u) {
      cx = -1.0;
      cy = 1.0;
    } else if (corner == 3u) {
      cx = -1.0;
      cy = 1.0;
    } else if (corner == 4u) {
      cx = 1.0;
      cy = -1.0;
    } else if (corner == 5u) {
      cx = 1.0;
      cy = 1.0;
    }

    var centerBack = 0.0;
    var centerWing = 0.0;
    var centerClimb = 0.0;
    var radiusScale = 1.0;
    if (beaconIdx == 0u) {
      // Port emerald wingtip beacon slightly aft of nose.
      centerBack = -wingHalfSpan * 0.65;
      centerWing = -wingHalfSpan;
      centerClimb = -1.5;
      kindTag = 0.0;
      pulseOut = pulsePort;
    } else if (beaconIdx == 1u) {
      // Starboard amber wingtip beacon slightly aft of nose.
      centerBack = -wingHalfSpan * 0.65;
      centerWing = wingHalfSpan;
      centerClimb = -1.5;
      kindTag = 0.35;
      pulseOut = pulseStarboard;
    } else {
      // Forward nose canopy gold strobe.
      centerBack = 4.0;
      centerWing = 0.0;
      centerClimb = 2.0;
      radiusScale = 1.15;
      kindTag = 0.7;
      pulseOut = pulseNose;
    }

    let rHere = strobeR * radiusScale * (0.85 + 0.35 * pulseOut);
    let centerDs = ds + dirS * centerBack + perpS * centerWing;
    let centerDu = du + dirU * centerBack + perpU * centerWing;
    let centerH = h + centerClimb;
    let centerRelPos = cylinderCamRelPos(centerDs, centerDu, centerH, frame.cameraRing.z, frame.ring.x);

    // Exact 3D spherical billboard basis facing camera at origin (0, 0, 0).
    let toCam = normalize(-centerRelPos);
    let horizLenSq = toCam.x * toCam.x + toCam.y * toCam.y;
    var billRight = vec3<f32>(1.0, 0.0, 0.0);
    if (horizLenSq > 1e-5) {
      let invH = inverseSqrt(horizLenSq);
      billRight = vec3<f32>(-toCam.y * invH, toCam.x * invH, 0.0);
    }
    let billUp = normalize(cross(billRight, toCam));
    let worldRelPos = centerRelPos + billRight * (cx * rHere) + billUp * (cy * rHere);

    uCoord = cx;
    vCoord = cy;
    shimmerOut = pulseOut;

    var out: VOut;
    out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
    out.uvAndPulse = fl_vec4(
      fl_f16(uCoord),
      fl_f16(vCoord),
      fl_f16(clamp(pulseOut, 0.0, 1.0)),
      fl_f16(clamp(shimmerOut, 0.0, 1.0)),
    );
    out.lightMeta = fl_vec4(
      fl_f16(kindTag),
      fl_f16(clamp(density, 0.0, 1.0)),
      fl_f16(clamp(density * 1.15, 0.0, 1.0)),
      fl_f16(1.0),
    );
    return out;
  }

  // Bio-luminescent curving canopy halo wake ribbon (12 longitudinal segments).
  let localVid = vid - FL_STROBE_VERTS;
  let seg = min(localVid / 6u, FL_WAKE_SEGMENTS - 1u);
  let corner = localVid - seg * 6u;

  var tStep = 0.0;
  var acrossSign = -1.0;
  if (corner == 1u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    acrossSign = 1.0;
  }

  let t = (f32(seg) + tStep) * FL_INV_WAKE_SEGS;
  let backDist = t * trailLen;
  let bankShift = t * t * bankAmp;
  let wave = sin(t * FL_TAU * 2.0 + phase01 * FL_TAU - animTimeS * 2.1);
  let wakeWidth = max(4.5, wingHalfSpan * 0.55 * (1.0 - 0.35 * t));

  ds += -dirS * backDist + perpS * (bankShift + acrossSign * wakeWidth + wave * 3.5);
  du += -dirU * backDist + perpU * (bankShift + acrossSign * wakeWidth + wave * 3.5);
  h += -glideClimb * t + 2.2 * acrossSign + cos(t * 4.0 - animTimeS * 1.4) * 2.5;

  uCoord = t;
  vCoord = acrossSign;
  kindTag = 1.0;
  pulseOut = 0.65 + 0.35 * (0.5 + 0.5 * wave);
  shimmerOut = 0.5 + 0.5 * sin(t * FL_TAU * 3.0 - animTimeS * 3.0 + phase01 * FL_TAU);

  let worldRelPos = cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
  out.uvAndPulse = fl_vec4(
    fl_f16(uCoord),
    fl_f16(vCoord),
    fl_f16(clamp(pulseOut, 0.0, 1.0)),
    fl_f16(clamp(shimmerOut, 0.0, 1.0)),
  );
  out.lightMeta = fl_vec4(
    fl_f16(kindTag),
    fl_f16(clamp(density, 0.0, 1.0)),
    fl_f16(clamp(density * 1.15, 0.0, 1.0)),
    fl_f16(1.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvAndPulse.x);
  let v = f32(in.uvAndPulse.y);
  let pulse = clamp(f32(in.uvAndPulse.z), 0.0, 1.0);
  let shimmer = clamp(f32(in.uvAndPulse.w), 0.0, 1.0);

  let kindTag = f32(in.lightMeta.x);
  let density = clamp(f32(in.lightMeta.y), 0.0, 1.0);

  var mask = 0.0;
  var tint = fl.haloTrailColor.rgb;

  if (kindTag < 0.85) {
    // Soft radial navigation beacon star flare + gentle outer diffraction halo (zero trig, zero power calls).
    let radialSq = clamp(u * u + v * v, 0.0, 2.0);
    let rDist = sqrt(radialSq);
    let coreGlow = 1.0 - smoothstep(0.0, 0.72, rDist);
    let crossFlare =
      (1.0 - smoothstep(0.0, 0.22, abs(u))) * (1.0 - smoothstep(0.15, 0.98, abs(v))) +
      (1.0 - smoothstep(0.0, 0.22, abs(v))) * (1.0 - smoothstep(0.15, 0.98, abs(u)));
    mask = clamp(coreGlow * coreGlow * 0.9 + crossFlare * 0.35, 0.0, 1.0) * (0.55 + 0.45 * pulse);

    if (kindTag < 0.18) {
      tint = fl.emeraldColor.rgb;
    } else if (kindTag < 0.52) {
      tint = fl.amberColor.rgb;
    } else {
      tint = mix(fl.amberColor.rgb, vec3<f32>(1.15, 1.06, 0.88), 0.55);
    }
  } else {
    // Curving bio-luminescent canopy halo trail ribbon with luminous spine.
    let t = clamp(u, 0.0, 1.0);
    let acrossInv = clamp(1.0 - abs(v), 0.0, 1.0);
    let spine = smoothstep(0.0, 0.92, acrossInv);
    let ribbonFade = smoothstep(0.0, 0.12, t) * smoothstep(0.0, 0.26, 1.0 - t);
    mask = (spine * spine * 0.82 + smoothstep(0.0, 0.75, acrossInv) * 0.32) *
      ribbonFade *
      (0.55 + 0.45 * shimmer);
    tint = mix(fl.haloTrailColor.rgb, fl.emeraldColor.rgb, 0.28 + 0.22 * shimmer);
  }

  let rawAlpha =
    mask * density * fl.haloTrailColor.w * fl.params.w * fl.params.y;
  let alpha = clamp(rawAlpha, 0.0, fl.params.y);
  if (alpha <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  // Emphasize navigation strobes naturally at twilight and dusk/night while crisp at midday.
  let twilightBoost = 1.0 + 0.35 * clamp(fl.params.z, 0.0, 1.0);
  let litRgb = tint * twilightBoost * clamp(fl.emeraldColor.w, 0.5, 1.8);
  return vec4<f32>(litRgb * alpha, alpha);
}
