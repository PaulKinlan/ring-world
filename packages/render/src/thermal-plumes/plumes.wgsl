// Diegetic sunlit helical thermal updraft mist/pollen streamlines & rising wisps
// (`?flags=thermal-plumes`, order 338). Prepended with FRAME_UNIFORMS_WGSL in pass.ts.
// Uses explicit reversed-Z depthTex testing so draws coalesce cleanly into shared color passes.

const TP_TWO_PI: f32 = 6.283185307179586;
const TP_HDR_CAP: f32 = 1.65;

// Set to true on read-only-depth sharedColorPass pipelines where HW depthCompare('greater-equal')
// already performs the reversed-Z occlusion test in Early-Z without per-pixel depthTex loads.
override TP_HW_DEPTH: bool = false;

struct ThermalPlumeUniforms {
  // x: active plume count, y: timeS, z: reducedMotion (0 or 1), w: maxPulseHz (<= 0.35 Hz)
  info: vec4<f32>,
  // xyz: camera right unit vector, w: airDensity
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: ribbonsPerPlume
  camUp: vec4<f32>,
  // x: sunVisScale, y: nearFadeStartM, z: farFadeEndM, w: seededAmbient (0 or 1)
  optics: vec4<f32>,
};

struct ThermalPlumeData {
  // xyz: camera-relative base position (relS, relU, relH), w: radiusM
  relAndRadius: vec4<f32>,
  // x: heightM, y: intensity, z: kindId (0=spire, 1=waterfall, 2=cascade, 3=terminator), w: phaseOffset
  shapeAndKind: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> tp: ThermalPlumeUniforms;
@group(0) @binding(2) var<storage, read> plumes: array<ThermalPlumeData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat, either) mode: f32,
  @location(3) @interpolate(flat, either) phase: f32,
};

fn tpPlumeAlbedo(kindId: f32) -> vec3<f32> {
  if (kindId < 0.5) {
    // Dry sunlit highland / canyon thermal: warm pollen & golden dust mist.
    return vec3<f32>(0.98, 0.88, 0.68);
  }
  if (kindId < 1.5) {
    // Waterfall mist rebound: sunlit cool white-blue aerosol spray.
    return vec3<f32>(0.84, 0.94, 1.00);
  }
  if (kindId < 2.5) {
    // Rim ridge / cascade thermal: crisp alpine vapor & sunlit mist.
    return vec3<f32>(0.76, 0.94, 0.88);
  }
  // Terminator warm-front thermal: soft amber-rose twilight mist.
  return vec3<f32>(0.98, 0.78, 0.72);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.mode = 0.0;
  out.phase = 0.0;

  // Strict daylight gating: diegetic sunlit thermals vanish in darkness / eclipse.
  let liveSunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunVis = liveSunVis * clamp(tp.optics.x, 0.0, 1.0);
  let sunGain = smoothstep(0.15, 0.35, sunVis);
  if (sunGain <= 0.005) {
    return out;
  }

  let ribbonsPerPlume = max(u32(tp.camUp.w + 0.5), 1u);
  let plumeIdx = iid / ribbonsPerPlume;
  let subIdx = iid % ribbonsPerPlume;
  let activeCount = u32(max(tp.info.x, 0.0) + 0.5);
  if (plumeIdx >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let p = plumes[plumeIdx];
  let baseRel = p.relAndRadius.xyz;
  let radiusM = max(p.relAndRadius.w, 4.0);
  let heightM = max(p.shapeAndKind.x, 12.0);
  let intensity = clamp(p.shapeAndKind.y, 0.0, 1.5);
  let kindId = p.shapeAndKind.z;
  let phaseOffset = p.shapeAndKind.w;
  if (intensity <= 0.02) {
    return out;
  }

  let farEnd = max(tp.optics.z, 200.0);
  let nearStart = max(tp.optics.y, 0.0);
  let horizDist2 = dot(baseRel.xy, baseRel.xy);
  let maxDist = farEnd + 300.0;
  if (horizDist2 > maxDist * maxDist) {
    return out;
  }
  let horizDist = sqrt(max(horizDist2, 1.0));
  let nearFade = smoothstep(nearStart, nearStart + 34.0, horizDist);
  let farFade = 1.0 - smoothstep(farEnd * 0.62, farEnd, horizDist);
  let distFade = nearFade * farFade;
  if (distFade <= 0.005) {
    return out;
  }

  let reducedMotion = tp.info.z > 0.5;
  let timeS = select(tp.info.y, 0.0, reducedMotion);
  let pulseHz = select(clamp(tp.info.w, 0.0, 0.40), 0.0, reducedMotion);
  let densityGain = clamp(tp.camRight.w, 0.05, 1.5);
  let isAmbient = tp.optics.w > 0.5;

  let isWisp = subIdx >= 12u;
  let laneCount = select(12.0, 4.0, isWisp);
  let lane = f32(select(subIdx, subIdx - 12u, isWisp));
  let laneFrac = lane / laneCount;

  // Helical lift fraction in [0, 1): wraps upward smoothly, zero drift when reducedMotion is on.
  let riseRate = select(0.085 + 0.035 * intensity, 0.0, reducedMotion);
  let hBase = fract(laneFrac + phaseOffset + timeS * riseRate);
  let segSpan = select(0.20, 0.14, isWisp);
  let h0 = hBase;
  let h1 = min(hBase + segSpan, 1.0);
  let z0 = h0 * heightM;
  let z1 = h1 * heightM;

  let edgeFade0 = smoothstep(0.0, 0.16, h0) * (1.0 - smoothstep(0.74, 1.0, h0));
  let edgeFade1 = smoothstep(0.0, 0.16, h1) * (1.0 - smoothstep(0.74, 1.0, h1));
  let peakEnv = max(edgeFade0, edgeFade1);
  if (peakEnv <= 0.01) {
    return out;
  }

  // Organic rising funnel: narrows slightly at base, blossoms outward into sunlit upper thermals.
  let armIdx = lane % 3.0;
  let swirlRate = select(0.22 * intensity, 0.0, reducedMotion);
  let turns = select(2.35, 3.10, isWisp);
  let funnel0 = select(0.68 + 0.48 * h0, 0.22 + 0.24 * h0, isWisp);
  let funnel1 = select(0.68 + 0.48 * h1, 0.22 + 0.24 * h1, isWisp);
  let armAngle = armIdx * (TP_TWO_PI / 3.0);
  let theta0 = armAngle + phaseOffset * TP_TWO_PI + h0 * turns * TP_TWO_PI + timeS * swirlRate;
  let theta1 = armAngle + phaseOffset * TP_TWO_PI + h1 * turns * TP_TWO_PI + timeS * swirlRate;

  let p0 = baseRel + vec3<f32>(cos(theta0) * radiusM * funnel0, sin(theta0) * radiusM * funnel0, z0);
  let p1 = baseRel + vec3<f32>(cos(theta1) * radiusM * funnel1, sin(theta1) * radiusM * funnel1, z1);
  let pMid = 0.5 * (p0 + p1);
  let segVec = p1 - p0;
  let segLen = length(segVec);
  if (segLen <= 1e-4) {
    return out;
  }
  let tangent = segVec / segLen;
  let midLen2 = dot(pMid, pMid);
  if (midLen2 <= 1e-8) {
    return out;
  }
  let toCam = -pMid * inverseSqrt(midLen2);
  var side = cross(tangent, toCam);
  let sideLen = length(side);
  if (sideLen > 1e-4) {
    side = side / sideLen;
  } else {
    side = tp.camRight.xyz;
  }

  // Tapered air-streamline width: slender wispy threads that stay legible across 50..1,800 m.
  let baseHalfW = clamp(radiusM * select(0.095, 0.068, isWisp), 0.75, 4.6);
  let halfWidth = baseHalfW * (0.58 + 0.42 * peakEnv);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vCoord = select(0.0, 1.0, (vid & 2u) != 0u);
  let axialPos = mix(p0, p1, vCoord);
  let worldPos = axialPos + side * (uCoord * halfWidth);

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  // Algebraic Henyey-Greenstein forward Mie dust/vapor scattering (g = 0.65).
  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let sunDir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-6,
  );
  let cosTheta = clamp(dot(-toCam, sunDir), -1.0, 1.0);
  let mieDen = max(1.4225 - 1.30 * cosTheta, 0.08);
  let miePhase = clamp(0.5775 / (mieDen * sqrt(mieDen)), 0.35, 3.2);
  let sunColor = max(frame.sunColor.rgb, vec3<f32>(0.18));
  let skyAmbient = vec3<f32>(0.68, 0.78, 0.90);
  let litTint = mix(skyAmbient, sunColor * (0.82 + 0.34 * miePhase), 0.72);

  let pulseWave = sin(timeS * pulseHz * TP_TWO_PI + (laneFrac + phaseOffset) * TP_TWO_PI);
  let pulse = select(0.84 + 0.16 * pulseWave, 0.90, reducedMotion);
  let ambientScale = select(1.0, 0.78, isAmbient);
  let alpha = intensity * densityGain * sunGain * peakEnv * pulse * distFade * ambientScale * select(0.46, 0.64, isWisp);

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord * 2.0 - 1.0);
  out.color = tpPlumeAlbedo(kindId) * litTint * alpha;
  out.mode = select(0.0, 1.0, isWisp);
  out.phase = fract(laneFrac + phaseOffset);
  return out;
}

fn tpClampHdr(rawCol: tpvec3, cap: tpf16) -> tpvec3 {
  let peak = max(rawCol.r, max(rawCol.g, rawCol.b));
  return select(rawCol, rawCol * (cap / max(peak, tpf16(1e-4))), peak > cap);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u2 = in.uv.x * in.uv.x;
  let v2 = in.uv.y * in.uv.y;
  if (u2 >= 1.0 || v2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  if (!TP_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (in.pos.z < sceneDepth) {
      return vec4<f32>(0.0);
    }
  }

  // Soft wispy multi-filament streamline profile with delicate sunlit pollen/vapor core.
  let crossBase = (1.0 - u2) * (1.0 - u2);
  let crossCore = crossBase * (1.0 - u2) * 0.42;
  let axialEnv = (1.0 - v2) * (1.0 - v2 * 0.65);
  let wispMod = 0.78 + 0.22 * sin(in.uv.y * 4.5 + in.phase * TP_TWO_PI);
  let energy = (crossBase + crossCore) * axialEnv * wispMod * select(1.0, 1.22, in.mode > 0.5);
  let rawRgb = tpvec3(in.color) * tpf16(clamp(energy, 0.0, 4.0));
  let rgb = tpClampHdr(rawRgb, tpf16(TP_HDR_CAP));
  return vec4<f32>(vec3<f32>(rgb), 0.0);
}
