// Rising spiral thermal updraft ribbons & lift wisps (`?flags=thermal-plumes`, order 338).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts. Uses explicit reversed-Z depthTex testing
// (zero depthStencilAttachment) so draws coalesce cleanly into depthless shared color passes.

const TP_TWO_PI: f32 = 6.283185307179586;

struct ThermalPlumeUniforms {
  // x: active plume count, y: timeS, z: reducedMotion (0 or 1), w: maxPulseHz (<= 0.35 Hz)
  info: vec4<f32>,
  // xyz: camera right unit vector, w: airDensity
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: ribbonsPerPlume
  camUp: vec4<f32>,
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
  @location(2) @interpolate(flat) mode: f32,
};

fn tpPlumeColor(kindId: f32) -> vec3<f32> {
  if (kindId < 0.5) {
    // Builder spire: warm solar amber-gold updraft ribbon.
    return vec3<f32>(1.00, 0.78, 0.28);
  }
  if (kindId < 1.5) {
    // Waterfall mist rebound: brisk cyan-white aerosol ribbon.
    return vec3<f32>(0.52, 0.94, 1.00);
  }
  if (kindId < 2.5) {
    // Rim cascade plume: crisp emerald-teal lift band.
    return vec3<f32>(0.30, 0.96, 0.68);
  }
  // Terminator penumbra thermal: rose-violet twilight thermal.
  return vec3<f32>(0.98, 0.56, 0.74);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.mode = 0.0;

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

  let horizDist2 = dot(baseRel.xy, baseRel.xy);
  if (horizDist2 > 6500.0 * 6500.0) {
    return out;
  }

  let reducedMotion = tp.info.z > 0.5;
  let timeS = select(tp.info.y, 0.0, reducedMotion);
  let pulseHz = select(clamp(tp.info.w, 0.0, 0.40), 0.0, reducedMotion);
  let densityGain = clamp(tp.camRight.w, 0.05, 1.5);

  let isWisp = subIdx >= 12u;
  let laneCount = select(12.0, 4.0, isWisp);
  let lane = f32(select(subIdx, subIdx - 12u, isWisp));
  let laneFrac = lane / laneCount;

  // Helical lift fraction in [0, 1): wraps upward smoothly, zero drift when reducedMotion is on.
  let riseRate = select(0.10 + 0.04 * intensity, 0.0, reducedMotion);
  let hBase = fract(laneFrac + phaseOffset + timeS * riseRate);
  let segSpan = select(0.18, 0.12, isWisp);
  let h0 = hBase;
  let h1 = min(hBase + segSpan, 1.0);
  let z0 = h0 * heightM;
  let z1 = h1 * heightM;

  let edgeFade0 = smoothstep(0.0, 0.14, h0) * (1.0 - smoothstep(0.76, 1.0, h0));
  let edgeFade1 = smoothstep(0.0, 0.14, h1) * (1.0 - smoothstep(0.76, 1.0, h1));
  let peakEnv = max(edgeFade0, edgeFade1);
  if (peakEnv <= 0.01) {
    return out;
  }

  let armIdx = lane % 2.0;
  let swirlRate = select(0.26 * intensity, 0.0, reducedMotion);
  let turns = 2.6;
  let radiusScale0 = select(0.78 + 0.30 * (1.0 - h0), 0.24 + 0.16 * h0, isWisp);
  let radiusScale1 = select(0.78 + 0.30 * (1.0 - h1), 0.24 + 0.16 * h1, isWisp);
  let theta0 = armIdx * 3.14159265 + phaseOffset * TP_TWO_PI + h0 * turns * TP_TWO_PI + timeS * swirlRate;
  let theta1 = armIdx * 3.14159265 + phaseOffset * TP_TWO_PI + h1 * turns * TP_TWO_PI + timeS * swirlRate;

  let p0 = baseRel + vec3<f32>(cos(theta0) * radiusM * radiusScale0, sin(theta0) * radiusM * radiusScale0, z0);
  let p1 = baseRel + vec3<f32>(cos(theta1) * radiusM * radiusScale1, sin(theta1) * radiusM * radiusScale1, z1);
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

  let halfWidth = clamp(radiusM * select(0.11, 0.08, isWisp), 0.9, 5.5);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vCoord = select(0.0, 1.0, (vid & 2u) != 0u);
  let axialPos = mix(p0, p1, vCoord);
  let worldPos = axialPos + side * (uCoord * halfWidth);

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let pulseWave = sin(timeS * pulseHz * TP_TWO_PI + (laneFrac + phaseOffset) * TP_TWO_PI);
  let pulse = select(0.78 + 0.22 * pulseWave, 0.88, reducedMotion);
  let distFade = 1.0 - smoothstep(2600.0, 6200.0, sqrt(max(horizDist2, 1.0)));
  let alpha = intensity * densityGain * peakEnv * pulse * distFade * select(0.55, 0.72, isWisp);

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord * 2.0 - 1.0);
  out.color = tpPlumeColor(kindId) * alpha;
  out.mode = select(0.0, 1.0, isWisp);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u2 = in.uv.x * in.uv.x;
  let v2 = in.uv.y * in.uv.y;
  if (u2 >= 1.0 || v2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  let crossProfile = (1.0 - u2) * (1.0 - u2);
  let axialProfile = 1.0 - v2 * v2;
  let core = (1.0 - u2) * (1.0 - u2) * (1.0 - u2) * 0.45;
  let energy = (crossProfile + core) * axialProfile * select(1.0, 1.25, in.mode > 0.5);
  return vec4<f32>(in.color * energy, 0.0);
}
