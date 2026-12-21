// Instanced modular building structures shader (`?flags=building`, #1366).
// Composed after FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, shadowAtWgsl(1), and ambientSampleWgsl(2).

override BLDG_HAS_AMBIENT: bool = true;
override BLDG_HAS_WEATHERING: bool = true;
override BLDG_HAS_BEACON: bool = true;
override BLDG_HAS_PITCH: bool = true;
override BLDG_UNIFORM_SCALE: bool = false;
override BLDG_LARGE_RING: bool = false;

const BUILDING_HDR_CAP: f32 = 3.2;

fn clampBuildingHdr(rgb: b_v3) -> b_v3 {
  let c32 = vec3<f32>(rgb);
  let finite = select(vec3<f32>(0.0), c32, (c32 >= vec3<f32>(0.0)) & (c32 <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(BUILDING_HDR_CAP), c32 > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, BUILDING_HDR_CAP / max(peak, 1e-6), peak > BUILDING_HDR_CAP);
  return b_v3(bounded * scale);
}

struct BuildingParams {
  // x: drawDistanceM, y: fadeStartM, z: motionScale, w: reserved
  config: vec4<f32>,
};

struct BuildingInstance {
  // xyz: camera-relative tangent ds, du, absolute h (m); w: yawRad
  posYaw: vec4<f32>,
  // xyz: scaleX, scaleY, scaleZ (m multiplier); w: pitchRad
  scalePitch: vec4<f32>,
  // rgb: province-tinted linear PBR [0.02, 0.65], w: sheltered/enclosed (0/1)
  tintSheltered: vec4<f32>,
  // x: kindId, y: weathering/patina [0..1], z: seedNorm [-1..1], w: previewMode (0=solid, 1=valid, 2=blocked, 3=placed)
  stateMeta: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> bParams: BuildingParams;
@group(0) @binding(2) var<storage, read> instances: array<BuildingInstance>;

struct VIn {
  // xyz: local architectural coordinate (m), w: accent mask [0..1]
  @location(0) posAccent: vec4<f32>,
  // xyz: outward unit normal, w: material roughness [0..1]
  @location(1) normRough: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: b_v3,
  @location(1) camRelPos: vec3<f32>,
  @location(2) albedo: b_v3,
  // x: roughness, y: weathering [0..1], z: warm beacon glow, w: sheltered [0..1]
  @location(3) matMeta: b_v4,
  // xyz: object-space scaled architectural coordinate (m), w: per-instance seedNorm [-1..1]
  @location(4) localMeta: vec4<f32>,
  // x: previewMode (0..3), y: vertex accent mask [0..1]
  @location(5) previewMeta: b_v2,
};

@vertex
fn vsBuilding(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let inst = instances[instIdx];
  let ds0 = inst.posYaw.x;
  let du0 = inst.posYaw.y;
  let absH = inst.posYaw.z;
  let yaw = inst.posYaw.w;

  let dhCam = absH - frame.cameraRing.z;
  let approxDistSq = ds0 * ds0 + du0 * du0 + dhCam * dhCam;
  let drawDist = max(60.0, bParams.config.x);
  let fadeStart = min(max(40.0, bParams.config.y), drawDist - 1.0);
  var dead: VOut;
  dead.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  dead.worldNormal = b_v3(0.0, 0.0, 1.0);
  dead.camRelPos = vec3<f32>(0.0);
  dead.albedo = b_v3(0.0);
  dead.matMeta = b_v4(0.0);
  dead.localMeta = vec4<f32>(0.0);
  dead.previewMeta = b_v2(b_f(0.0), b_f(0.0));
  if (!(approxDistSq >= 0.0) || !(approxDistSq < drawDist * drawDist)) {
    return dead;
  }
  var distFade = 1.0;
  if (approxDistSq >= fadeStart * fadeStart) {
    distFade = 1.0 - smoothstep(fadeStart, drawDist, sqrt(approxDistSq));
    distFade = select(0.0, distFade, (distFade > 0.0) && (distFade <= 1e20));
    if (distFade <= 0.01) {
      return dead;
    }
  }

  let sPos = in.posAccent.xyz * inst.scalePitch.xyz * distFade;
  let pitch = inst.scalePitch.w;

  var px = sPos.x;
  var pz = sPos.z;
  var cp = 1.0;
  var sp = 0.0;
  if (BLDG_HAS_PITCH) {
    cp = cos(pitch);
    sp = sin(pitch);
    px = sPos.x * cp - sPos.z * sp;
    pz = sPos.x * sp + sPos.z * cp;
  }

  let cy = cos(yaw);
  let sy = sin(yaw);
  let ls = px * cy - sPos.y * sy;
  let lu = px * sy + sPos.y * cy;

  let worldDs = ds0 + ls;
  let worldDu = du0 + lu;
  let worldH = absH + pz;

  let R = max(1000.0, frame.ring.x);
  let theta = worldDs / R;
  let halfTheta = 0.5 * theta;
  var s1 = 1.0;
  var s2 = 1.0;
  if (BLDG_LARGE_RING) {
    let t2 = theta * theta;
    let ht2 = halfTheta * halfTheta;
    s1 = 1.0 - t2 * (1.0 / 6.0 - t2 / 120.0);
    s2 = 1.0 - ht2 * (1.0 / 6.0 - ht2 / 120.0);
  } else {
    s1 = sincSafe(theta);
    s2 = sincSafe(halfTheta);
  }
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  // Transform non-uniformly scaled normal accurately by inverse transpose scale (skipped when uniform).
  var nScaled = in.normRough.xyz;
  if (!BLDG_UNIFORM_SCALE) {
    let invScale = vec3<f32>(1.0) / max(inst.scalePitch.xyz, vec3<f32>(0.05));
    let rawNorm = nScaled * invScale;
    let rawNormLen2 = dot(rawNorm, rawNorm);
    nScaled = select(
      vec3<f32>(0.0, 0.0, 1.0),
      rawNorm * inverseSqrt(max(rawNormLen2, 1e-8)),
      rawNormLen2 > 1e-8,
    );
  }
  var npX = nScaled.x;
  var npZ = nScaled.z;
  if (BLDG_HAS_PITCH) {
    npX = nScaled.x * cp - nScaled.z * sp;
    npZ = nScaled.x * sp + nScaled.z * cp;
  }
  let nRot = vec3<f32>(npX * cy - nScaled.y * sy, npX * sy + nScaled.y * cy, npZ);
  let rotWorldN = vec3<f32>(
    nRot.x * cosTheta - nRot.z * sinTheta,
    nRot.y,
    nRot.x * sinTheta + nRot.z * cosTheta,
  );
  var worldNormal = rotWorldN;
  if (!BLDG_UNIFORM_SCALE) {
    let nLen2 = dot(rotWorldN, rotWorldN);
    worldNormal = select(
      vec3<f32>(0.0, 0.0, 1.0),
      rotWorldN * inverseSqrt(max(nLen2, 1e-8)),
      nLen2 > 1e-8,
    );
  }

  let kindId = i32(inst.stateMeta.x + 0.5);
  var beaconGlow = 0.0;
  if (BLDG_HAS_BEACON) {
    let isBeaconCore = (kindId == 4 || kindId == 14) && (in.posAccent.w > 0.90);
    beaconGlow = select(0.0, select(0.48, 1.0, inst.tintSheltered.w > 0.5), isBeaconCore);
  }
  let accentTint = clamp(inst.tintSheltered.rgb * 0.55 + vec3<f32>(0.08, 0.075, 0.07), vec3<f32>(0.02), vec3<f32>(0.65));

  let safeWeather = select(0.0, clamp(inst.stateMeta.y, 0.0, 1.0), inst.stateMeta.y > 0.0);
  let rawPreview = inst.stateMeta.w;
  let safePreview = select(0.0, clamp(rawPreview, 0.0, 3.0), (rawPreview >= 0.0) && (rawPreview <= 3.0));
  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = b_v3(worldNormal);
  out.camRelPos = camRelPos;
  out.albedo = b_v3(mix(inst.tintSheltered.rgb, accentTint, clamp(in.posAccent.w, 0.0, 1.0)));
  out.matMeta = b_v4(
    b_f(clamp(in.normRough.w, 0.15, 0.95)),
    b_f(safeWeather),
    b_f(beaconGlow),
    b_f(clamp(inst.tintSheltered.w, 0.0, 1.0)),
  );
  out.localMeta = vec4<f32>(sPos, inst.stateMeta.z);
  out.previewMeta = b_v2(b_f(safePreview), b_f(clamp(in.posAccent.w, 0.0, 1.0)));
  return out;
}

@fragment
fn fsBuilding(in: VOut) -> @location(0) vec4<f32> {
  // All prism/quad normals are flat per-face unit vectors normalized in vsBuilding.
  let Nh = in.worldNormal;
  let N = vec3<f32>(Nh);
  let camRel = in.camRelPos;
  let distSq = dot(camRel, camRel);
  let pMode = in.previewMeta.x;
  let motionScale = select(0.0, clamp(bParams.config.z, 0.0, 1.0), (bParams.config.z >= 0.0) && (bParams.config.z <= 1.0));

  // Translucent valid (green) / blocked (red) placement ghosts (#4839): no shadows or patina.
  if (pMode > b_f(0.5) && pMode < b_f(2.5)) {
    let invDist = inverseSqrt(max(distSq, 1e-8));
    let V = -camRel * invDist;
    let ndotv = clamp(dot(Nh, b_v3(V)), b_f(0.0), b_f(1.0));
    let omv = b_f(1.0) - ndotv;
    let rim = omv * omv;
    let upFactor = b_f(0.5) + b_f(0.5) * Nh.z;
    let accentMix = clamp(in.previewMeta.y, b_f(0.0), b_f(1.0));
    let shade = b_f(0.55) + b_f(0.35) * upFactor + b_f(0.45) * rim + b_f(0.15) * accentMix;
    let isBlocked = pMode >= b_f(1.5);
    let ghostTint = select(
      b_v3(b_f(0.10), b_f(0.72), b_f(0.28)),
      b_v3(b_f(0.84), b_f(0.12), b_f(0.10)),
      isBlocked,
    );
    let breathe = b_f(1.0 + 0.14 * sin(frame.time.x * 3.8) * motionScale);
    let ghostRgb = vec3<f32>(clampBuildingHdr(ghostTint * (shade * breathe)));
    let ghostAlpha = select(b_f(0.42), b_f(0.48), isBlocked) + b_f(0.20) * rim;
    return vec4<f32>(ghostRgb, clamp(f32(ghostAlpha), 0.35, 0.72));
  }

  let sunVis = select(
    0.0,
    clamp(frame.sunDir.w, 0.0, 1.0),
    (frame.sunDir.w >= -1e20) && (frame.sunDir.w <= 1e20),
  );
  let safeSunRgb = select(
    vec3<f32>(0.0),
    min(frame.sunColor.rgb, vec3<f32>(64.0)),
    (frame.sunColor.rgb >= vec3<f32>(0.0)) & (frame.sunColor.rgb <= vec3<f32>(1e20)),
  );
  let sunCol = b_v3(safeSunRgb);

  var ao = 1.0;
  if (BLDG_HAS_AMBIENT && distSq < 67600.0 && ambientSampleParams.x > 0.0) {
    let distM = sqrt(max(distSq, 1e-8));
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }

  // World-locked object-space architectural weathering patina, foundation moss/soot grounding,
  // and subtle course seam darkening (zero camera-relative texture swimming).
  var weatherDarken = b_f(1.0);
  var weatherTint = b_v3(b_f(1.0));
  if (BLDG_HAS_WEATHERING) {
    if (in.matMeta.y > 1e-4) {
      let wAmt = min(in.matMeta.y, b_f(1.0));
      let seedOff = in.localMeta.w * 19.37;
      let cell = floor(in.localMeta.xyz * 4.5 + vec3<f32>(seedOff, -seedOff * 0.7, seedOff * 0.4));
      let h1 = fract(sin(dot(cell, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
      let streakCell = floor(vec2<f32>(in.localMeta.x + in.localMeta.y, in.localMeta.z * 0.35) * 3.0 + vec2<f32>(seedOff, 0.0));
      let streak = fract(sin(dot(streakCell, vec2<f32>(27.13, 91.7))) * 28461.23);
      let baseGround = b_f(1.0 - smoothstep(-1.1, 0.45, in.localMeta.z));
      let courseFrac = fract(in.localMeta.z * 1.85 + 0.5);
      let courseSeam = b_f(1.0 - smoothstep(0.0, 0.09, min(courseFrac, 1.0 - courseFrac)));
      let patina =
        b_f(0.16) * b_f(smoothstep(0.48, 0.96, h1)) +
        b_f(0.11) * b_f(smoothstep(0.55, 0.95, streak)) +
        b_f(0.18) * baseGround +
        b_f(0.09) * courseSeam;
      weatherDarken = max(b_f(0.52), b_f(1.0) - wAmt * patina);
      // Subtle mineral/lichen shift near foundation base while staying strictly within PBR albedo bounds.
      weatherTint = mix(b_v3(b_f(1.0)), b_v3(b_f(0.92), b_f(0.98), b_f(0.88)), wAmt * baseGround * b_f(0.55));
    }
  }
  let albedo = in.albedo * weatherTint * weatherDarken;

  var direct = b_v3(b_f(0.0));
  var specAmt = b_f(0.0);
  var sunRim = b_v3(b_f(0.0));
  if (sunVis > 1e-5) {
    let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
    let L = select(
      vec3<f32>(0.0, 0.0, 1.0),
      frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
      sunLen2 > 1e-8,
    );
    let rawNdotL = dot(N, L);
    let ndotl = max(rawNdotL, 0.0);
    var needShadow = ndotl > 0.0;
    var cachedV = vec3<f32>(0.0);
    var hasV = false;
    var maybeSpecCached = false;
    if (!needShadow) {
      let invDist = inverseSqrt(max(distSq, 1e-8));
      cachedV = -camRel * invDist;
      hasV = true;
      let hv = L + cachedV;
      // H = normalize(L + V) => dot(N, H) > 0 iff dot(N, L) + dot(N, V) > 0 (or L == -V fallback).
      maybeSpecCached = rawNdotL + dot(N, cachedV) > 0.0 || dot(hv, hv) <= 1e-8;
      needShadow = maybeSpecCached;
    }
    if (needShadow) {
      let sh = shadowAt(camRel, N);
      if (sh > 0.0) {
        let sunLit = b_f(sunVis * sh);
        let ndotlH = clamp(b_f(ndotl), b_f(0.0), b_f(1.0));
        direct = albedo * sunCol * (ndotlH * b_f(1.9) * sunLit);
        if (!hasV) {
          let invDist = inverseSqrt(max(distSq, 1e-8));
          cachedV = -camRel * invDist;
          hasV = true;
          let hv = L + cachedV;
          maybeSpecCached = rawNdotL + dot(N, cachedV) > 0.0 || dot(hv, hv) <= 1e-8;
        }
        let oneMinusRough = clamp(b_f(1.0) - in.matMeta.x, b_f(0.0), b_f(1.0));
        // Power-free architectural alloy/slate specular glint (stronger on low-roughness struts/collars).
        if (maybeSpecCached) {
          let hv = L + cachedV;
          let hvLen2 = dot(hv, hv);
          let H = select(N, hv * inverseSqrt(max(hvLen2, 1e-8)), hvLen2 > 1e-8);
          let ndoth = clamp(dot(Nh, b_v3(H)), b_f(0.0), b_f(1.0));
          if (ndoth > b_f(1e-3)) {
            let ndh2 = ndoth * ndoth;
            let ndh4 = ndh2 * ndh2;
            let ndh8 = ndh4 * ndh4;
            let ndh16 = ndh8 * ndh8;
            let ndh32 = ndh16 * ndh16;
            let specLobe = mix(ndh8, ndh32, smoothstep(0.2, 0.9, oneMinusRough));
            specAmt = specLobe * oneMinusRough * b_f(0.28) * sunLit;
          }
        }
        // Power-free sunlit architectural bevel rim highlight (strictly 0 in shadow or at night).
        let omv = clamp(b_f(1.0) - max(dot(Nh, b_v3(cachedV)), b_f(0.0)), b_f(0.0), b_f(1.0));
        let omv2 = omv * omv;
        let rimLobe = omv2 * omv2;
        sunRim =
          sunCol *
          (rimLobe * (b_f(0.04) + b_f(0.10) * oneMinusRough) * (b_f(0.25) + b_f(0.75) * ndotlH) * sunLit);
      }
    }
  }

  let upFactor = b_f(0.5) + b_f(0.5) * Nh.z;
  let sunVisH = b_f(sunVis);
  let skyCol = max(sunCol * (b_f(0.28) * sunVisH), b_v3(b_f(0.035), b_f(0.048), b_f(0.072)));
  let groundBounce = b_v3(b_f(0.065), b_f(0.058), b_f(0.046)) * (b_f(0.3) + b_f(0.7) * sunVisH);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Calm WCAG-safe warm hearth/beacon glow (freezes bit-exact at motionScale == 0 under reducedMotion).
  var hearth = b_v3(b_f(0.0));
  if (BLDG_HAS_BEACON && in.matMeta.z > b_f(0.001)) {
    let pulse = b_f(
      1.0 + 0.07 * sin(frame.time.x * 1.13 + in.localMeta.w * 6.2831853) * bParams.config.z,
    );
    hearth = b_v3(b_f(1.15), b_f(0.72), b_f(0.28)) * (in.matMeta.z * pulse);
  }
  let shelterWarmth =
    albedo * b_v3(b_f(0.11), b_f(0.072), b_f(0.034)) * (in.matMeta.w * (b_f(1.0) - b_f(0.5) * upFactor));

  // Short placement pulse on newly placed part (stateMeta.w = 3; calm static glow when reducedMotion).
  var placedPulse = b_v3(b_f(0.0));
  if (pMode >= b_f(2.5)) {
    let pulseEnv = b_f((0.55 + 0.45 * sin(frame.time.x * 12.0)) * motionScale + 0.65 * (1.0 - motionScale));
    let invDist = inverseSqrt(max(distSq, 1e-8));
    let V = -camRel * invDist;
    let omv = b_f(1.0) - clamp(dot(Nh, b_v3(V)), b_f(0.0), b_f(1.0));
    placedPulse = b_v3(b_f(0.14), b_f(0.55), b_f(0.24)) * (pulseEnv * (b_f(0.45) + b_f(0.55) * omv));
  }

  let rawColor = vec3<f32>(
    albedo * hemi * b_f(ao) + direct + sunCol * specAmt + sunRim + hearth + shelterWarmth + placedPulse,
  );
  let finiteColor = select(
    vec3<f32>(0.0),
    rawColor,
    (rawColor >= vec3<f32>(0.0)) & (rawColor <= vec3<f32>(1e20)),
  );
  let safeColor = select(finiteColor, vec3<f32>(BUILDING_HDR_CAP), rawColor > vec3<f32>(1e20));
  let cappedColor = vec3<f32>(clampBuildingHdr(b_v3(min(safeColor, vec3<f32>(65000.0)))));
  return vec4<f32>(cappedColor, 1.0);
}
