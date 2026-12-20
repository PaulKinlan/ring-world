// Volumetric azure-cyan Starwell optical skylight & bioluminescent vent beams
// (`?flags=starwell-beams`, order 356, Refs #736).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.

alias swf16 = f32;
alias swvec3 = vec3<f32>;

const SW_TWO_PI: f32 = 6.283185307179586;
const SW_HDR_CAP: f32 = 1.45;

// Metal-3 fast-math-safe ordered finite bounds (never use self-inequality).
fn swSafeF16Vec3(v: vec3<f32>) -> swvec3 {
  return swvec3(vec3<f32>(
    select(0.0, v.x, v.x >= -60000.0 && v.x <= 60000.0),
    select(0.0, v.y, v.y >= -60000.0 && v.y <= 60000.0),
    select(0.0, v.z, v.z >= -60000.0 && v.z <= 60000.0),
  ));
}

fn clampStarwellHdr(rgb: vec3<f32>) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x >= 0.0 && rgb.x <= 1e20),
    select(0.0, rgb.y, rgb.y >= 0.0 && rgb.y <= 1e20),
    select(0.0, rgb.z, rgb.z >= 0.0 && rgb.z <= 1e20),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (SW_HDR_CAP / max(peak, 1e-6)), peak > SW_HDR_CAP);
}

struct StarwellUniforms {
  // x: active count, y: timeS, z: reducedMotion (0 or 1), w: pulseHz (<= 0.25 Hz)
  info: vec4<f32>,
  // xyz: camRight, w: skyLight (0..1.5)
  camRightSky: vec4<f32>,
  // xyz: camUp, w: airDensity (0..2)
  camUpAir: vec4<f32>,
};

struct StarwellBeamData {
  // x: ds, y: du, z: baseH, w: radiusM
  base: vec4<f32>,
  // x: heightM, y: intensity, z: kindId (0=skylight, 1=biovent, 2=uplink), w: phaseOffset
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sw: StarwellUniforms;
@group(0) @binding(2) var<storage, read> beams: array<StarwellBeamData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat, either) phase: f32,
};

fn swBeamPalette(kindId: f32, vFrac: f32) -> vec3<f32> {
  if (kindId < 0.5) {
    // Sunlit skylight shaft: sapphire base rising into crisp sky azure.
    let baseCol = vec3<f32>(0.22, 0.72, 1.00);
    let topCol = vec3<f32>(0.64, 0.94, 1.00);
    return mix(baseCol, topCol, vFrac);
  }
  if (kindId < 1.5) {
    // Subterranean bioluminescent vent: turquoise emerald to cool cyan glow.
    let baseCol = vec3<f32>(0.14, 0.96, 0.88);
    let topCol = vec3<f32>(0.58, 1.00, 0.96);
    return mix(baseCol, topCol, vFrac);
  }
  // Horizon Starwell uplink beam: cobalt-cyan core fading into icy zenith cyan.
  let baseCol = vec3<f32>(0.34, 0.76, 1.00);
  let topCol = vec3<f32>(0.82, 0.96, 1.00);
  return mix(baseCol, topCol, vFrac);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.phase = 0.0;

  let activeCount = u32(max(sw.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let b = beams[iid];
  let radiusM = max(b.base.w, 4.0);
  let heightM = max(b.style.x, 20.0);
  let intensity = clamp(b.style.y, 0.0, 1.5);
  if (intensity <= 0.02) {
    return out;
  }

  let reducedMotion = sw.info.z > 0.5;
  let pulseHz = select(clamp(sw.info.w, 0.0, 0.25), 0.0, reducedMotion);
  let phase = select(sw.info.y * pulseHz * SW_TWO_PI, 0.0, reducedMotion) + b.style.w * SW_TWO_PI;
  let swayS = select(sin(phase * 0.7) * radiusM * 0.14, 0.0, reducedMotion);

  let baseRel = cylinderCamRelPos(
    b.base.x + swayS,
    b.base.y,
    b.base.z,
    frame.cameraRing.z,
    frame.ring.x,
  );
  let topRel = cylinderCamRelPos(
    b.base.x - swayS * 0.5,
    b.base.y,
    b.base.z + heightM,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let axis = topRel - baseRel;
  let axisLen2 = dot(axis, axis);
  if (!(axisLen2 > 1e-8 && axisLen2 <= 1e20)) {
    return out;
  }
  let axisDir = axis * inverseSqrt(axisLen2);

  let midRel = 0.5 * (baseRel + topRel);
  let midLen2 = dot(midRel, midRel);
  if (!(midLen2 > 1e-8 && midLen2 <= 1e20)) {
    return out;
  }
  let toCam = -midRel * inverseSqrt(midLen2);

  var side = cross(axisDir, toCam);
  let sideLen2 = dot(side, side);
  if (sideLen2 > 1e-8 && sideLen2 <= 1e20) {
    side = side * inverseSqrt(sideLen2);
  } else {
    let fallbackLen2 = dot(sw.camRightSky.xyz, sw.camRightSky.xyz);
    if (fallbackLen2 > 1e-8 && fallbackLen2 <= 1e20) {
      side = sw.camRightSky.xyz * inverseSqrt(fallbackLen2);
    } else {
      side = vec3<f32>(1.0, 0.0, 0.0);
    }
  }

  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vFrac = select(0.0, 1.0, (vid & 2u) != 0u);
  let widthM = radiusM * mix(0.88, 1.48, vFrac);
  let worldPos = mix(baseRel, topRel, vFrac) + side * (uCoord * widthM);

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (
    !(clip.w > 1e-4 &&
      clip.w <= 1e20 &&
      abs(clip.x) <= 1e20 &&
      abs(clip.y) <= 1e20 &&
      abs(clip.z) <= 1e20)
  ) {
    return out;
  }

  let dist = sqrt(midLen2);
  let distFade = 1.0 - smoothstep(4600.0, 9200.0, dist);
  let airGain = clamp(sw.camUpAir.w * 0.55 + 0.45, 0.35, 1.35);
  let skyGain = select(
    clamp(0.45 + sw.camRightSky.w * 0.65, 0.45, 1.35),
    clamp(0.85 + 0.25 * (1.0 - min(sw.camRightSky.w, 1.0)), 0.75, 1.25),
    b.style.z >= 0.5 && b.style.z < 1.5,
  );
  let pulse = select(0.86 + 0.14 * sin(phase), 0.92, reducedMotion);

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vFrac);
  out.color = swBeamPalette(b.style.z, vFrac) * (intensity * distFade * airGain * skyGain * pulse * 0.85);
  out.phase = phase;
  return out;
}

fn swMoteHash(cell: vec2<f32>) -> f32 {
  let h = fract(sin(dot(cell, vec2<f32>(127.1, 311.7))) * 43758.5453123);
  return h;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let rawU2 = in.uv.x * in.uv.x;
  let u2 = select(2.0, rawU2, rawU2 >= 0.0 && rawU2 <= 1e20);
  if (u2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth >= 0.0 && sceneDepth <= 1.0 && in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  let v = clamp(in.uv.y, 0.0, 1.0);
  let u2H = swf16(u2);
  let oneMinusU2 = swf16(1.0) - u2H;
  let outerHalo = oneMinusU2 * oneMinusU2;
  let innerCore = max(swf16(0.0), swf16(1.0) - u2H * swf16(3.5));
  let radial = outerHalo * swf16(0.65) + innerCore * innerCore * swf16(0.75);
  let bottomFade = swf16(smoothstep(0.0, 0.08, v));
  let topFade = swf16(1.0 - smoothstep(0.35, 1.0, v));
  let striation = swf16(0.82 + 0.18 * sin(in.uv.x * 4.0 * 3.14159265 + in.phase * 0.5));
  var energy = radial * bottomFade * (topFade * topFade) * striation;

  // Floating cavern dust-mote sparkle drifting calmly upward inside the illuminated shaft core
  // (frozen to exact 0-byte motion when reducedMotion sets sw.info.y = 0 and sw.info.z > 0.5).
  if (u2 < 0.55 && v > 0.04 && v < 0.90) {
    let driftTime = select(sw.info.y * 0.18, 0.0, sw.info.z > 0.5);
    let moteCoord = vec2<f32>(in.uv.x * 7.5 + in.phase * 0.35, v * 26.0 - driftTime);
    let cellId = floor(moteCoord);
    let cellF = fract(moteCoord) - vec2<f32>(0.5);
    let seed = swMoteHash(cellId);
    if (seed > 0.72) {
      let jitter = vec2<f32>(swMoteHash(cellId + vec2<f32>(19.3, 7.1)) - 0.5, seed - 0.86) * 0.45;
      let d2 = dot(cellF - jitter, cellF - jitter);
      if (d2 < 0.045) {
        let twinkle = select(
          0.72 + 0.28 * sin(sw.info.y * 1.1 + seed * SW_TWO_PI),
          0.85,
          sw.info.z > 0.5,
        );
        let moteSpot = swf16(1.0 - smoothstep(0.002, 0.045, d2));
        let coreGate = swf16(1.0 - smoothstep(0.20, 0.55, u2));
        energy += moteSpot * coreGate * bottomFade * topFade * swf16(0.42 * twinkle);
      }
    }
  }

  let clampedRgb = clampStarwellHdr(vec3<f32>(swSafeF16Vec3(in.color) * energy));
  return vec4<f32>(clampedRgb, 0.0);
}
