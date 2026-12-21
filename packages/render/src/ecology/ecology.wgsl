// World-anchored ecological vitality, canopy pollen, and damp mist billboard shader
// (`?flags=ecology`, order 325, docs/tasks/render-ecology.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts. Uses explicit reversed-Z depthTex testing
// (zero depthStencilAttachment) so draws coalesce cleanly into depthless shared color passes.

const ECO_TWO_PI: f32 = 6.283185307179586;
const ECO_HDR_CAP: f32 = 2.2;

struct EcologyUniforms {
  // xyz: camera torus wrap fractions in [0, 1), w: timeS
  camWrap: vec4<f32>,
  // x: boxXY (m), y: boxZ (m), z: normalized seed, w: maxPulseHz (<= 0.25 Hz)
  box: vec4<f32>,
  // xyz: camera right unit vector, w: driftScale (0.15x under reduced-motion)
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: reducedMotion (0.0 or 1.0)
  camUp: vec4<f32>,
  // xyz: camera forward unit vector, w: cos(seasonPhase)
  camFwd: vec4<f32>,
  // x: sporeGain, y: bloomGain, z: mistGain, w: stressMix
  gains: vec4<f32>,
  // rgb: star colour tint, w: sin(seasonPhase)
  starTint: vec4<f32>,
  // xyz: normalized local sun direction
  sunDir: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> eco: EcologyUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: ecovec2,
  @location(1) @interpolate(flat, either) color: ecovec3,
  @location(2) @interpolate(flat, either) shape: ecof16,
};

fn ecoSafeF16Vec3(rgb: vec3<f32>, maxVal: f32) -> ecovec3 {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(maxVal), rgb > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, maxVal / max(peak, maxVal), peak > maxVal);
  return ecovec3(bounded * scale);
}

fn ecoHash(n: u32) -> f32 {
  var x = n;
  x = ((x >> 16u) ^ x) * 0x45d9f3bu;
  x = ((x >> 16u) ^ x) * 0x45d9f3bu;
  x = (x >> 16u) ^ x;
  return f32(x & 0x00ffffffu) / 16777216.0;
}

fn ecoQuadCorner(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = ecovec2(ecof16(0.0));
  out.color = ecovec3(ecof16(0.0));
  out.shape = ecof16(0.0);

  let seedSalt = u32(clamp(eco.box.z, 0.0, 1.0) * 65535.0) * 977u;
  let baseId = iid * 7u + seedSalt + 29u;

  // Partition instances deterministically:
  //   0.00..0.44: seasonal canopy bloom pollen & nectar motes
  //   0.44..0.78: ground/meadow seed-head drift & bioturbation plumes
  //   0.78..1.00: shaded moisture spores & dusk glints
  let kindSel = ecoHash(baseId + 6u);
  let isBloom = kindSel < 0.44;
  let isSpore = kindSel >= 0.44 && kindSel < 0.78;

  var gain = 0.0;
  if (isBloom) {
    gain = eco.gains.y;
  } else if (isSpore) {
    gain = eco.gains.x;
  } else {
    gain = eco.gains.z;
  }
  if (!(gain > 0.002) || !(gain <= 1e20)) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let h0 = ecoHash(baseId);
  let h1 = ecoHash(baseId + 1u);
  let h2 = ecoHash(baseId + 2u);
  let h3 = ecoHash(baseId + 3u);
  let h4 = ecoHash(baseId + 4u);
  let h5 = ecoHash(baseId + 5u);

  let driftScale = max(eco.camRight.w, 0.0);
  let t = eco.camWrap.w * driftScale;
  let boxXY = max(eco.box.x, 1e-4);
  let boxZ = max(eco.box.y, 1e-4);
  let wind = frame.wind.xy;

  var driftS = (wind.x * (0.28 + 0.35 * h3) + (h4 - 0.5) * 0.25) * t / boxXY;
  var driftU = (wind.y * (0.28 + 0.35 * h3) + (h5 - 0.5) * 0.25) * t / boxXY;
  var driftH = 0.0;

  if (isBloom) {
    // Rising thermal pollen eddies modulated cleanly by seasonal wind.
    driftS += sin(t * (0.20 + 0.16 * h4) + h3 * ECO_TWO_PI) * 0.50 / boxXY;
    driftU += cos(t * (0.18 + 0.14 * h5) + h4 * ECO_TWO_PI) * 0.50 / boxXY;
    driftH = (0.04 * t + sin(t * (0.22 + 0.15 * h3) + h5 * ECO_TWO_PI) * 0.32) / boxZ;
  } else if (isSpore) {
    // Grazing-disturbed seed tufts settling gently across meadow grass.
    let gustMul = 0.55 + 0.65 * max(frame.wind.z, 0.0);
    driftS = (wind.x * gustMul + 0.35 * (h4 - 0.5)) * t / boxXY;
    driftU = (wind.y * gustMul + 0.35 * (h5 - 0.5)) * t / boxXY;
    driftH = (-0.08 * (0.5 + h3) * t + cos(t * 0.35 + h4 * ECO_TWO_PI) * 0.28) / boxZ;
  } else {
    // Moist twilight spores hovering slowly in sheltered pockets.
    driftS = (wind.x * 0.14 * t + sin(t * 0.24 + h4 * ECO_TWO_PI) * 0.75) / boxXY;
    driftU = (wind.y * 0.14 * t + cos(t * 0.21 + h5 * ECO_TWO_PI) * 0.75) / boxXY;
    driftH = sin(t * 0.28 + h3 * ECO_TWO_PI) * 0.35 / boxZ;
  }

  let wrapS = fract(h0 + driftS - eco.camWrap.x) - 0.5;
  let wrapU = fract(h1 + driftU - eco.camWrap.y) - 0.5;
  let wrapH = fract(h2 + driftH - eco.camWrap.z) - 0.5;
  let rel = vec3<f32>(wrapS * boxXY, wrapU * boxXY, wrapH * boxZ);

  let fwdDist = dot(rel, eco.camFwd.xyz);
  if (fwdDist < 0.45) {
    return out;
  }
  let dist2 = dot(rel, rel);
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let dist = dist2 * invDist;
  let nearFade = smoothstep(1.1, 3.0, dist);
  let farFade = 1.0 - smoothstep(boxXY * 0.32, boxXY * 0.48, dist);
  let zFade = 1.0 - smoothstep(boxZ * 0.34, boxZ * 0.49, abs(rel.z));
  let envFade = nearFade * farFade * zFade;
  if (envFade <= 0.002) {
    return out;
  }

  let centerClip = frame.viewProj * vec4<f32>(rel, 1.0);
  if (centerClip.w <= 1e-6) {
    return out;
  }
  let invCenterW = 1.0 / centerClip.w;
  let centerNdc = centerClip.xyz * invCenterW;
  if (abs(centerNdc.x) > 1.25 || abs(centerNdc.y) > 1.25) {
    return out;
  }

  // Coarse center depth-cull against reversed-Z depth buffer when inside the viewport.
  if (abs(centerNdc.x) <= 1.0 && abs(centerNdc.y) <= 1.0) {
    let centerUv = vec2<f32>(centerNdc.x * 0.5 + 0.5, 0.5 - centerNdc.y * 0.5);
    let centerPx = clamp(
      vec2<i32>(centerUv * vec2<f32>(depthDims)),
      vec2<i32>(0),
      depthDims - vec2<i32>(1),
    );
    if (centerNdc.z < textureLoad(depthTex, centerPx, 0)) {
      return out;
    }
  }

  let corner = ecoQuadCorner(vid);
  let reducedMotion = eco.camUp.w > 0.5;
  let stressMixH = ecof16(clamp(eco.gains.w, 0.0, 1.0));
  let springWarmH = ecof16(clamp(0.5 + 0.5 * eco.starTint.w, 0.0, 1.0));
  let dryShiftH = ecovec3(ecof16(0.92), ecof16(0.78), ecof16(0.54));
  let gainEnvH = ecof16(min(gain, 16.0) * clamp(envFade, 0.0, 1.0));

  var sizeM = 0.036;
  var colH = ecovec3(ecof16(0.0));
  var shape = 0.0;

  if (isBloom) {
    sizeM = 0.024 + 0.020 * h5;
    let viewDir = rel * invDist;
    let mieBaseH = ecof16(clamp(dot(viewDir, eco.sunDir.xyz), 0.0, 1.0));
    let mie2H = mieBaseH * mieBaseH;
    let pulseFreq = select((0.12 + 0.13 * h3) * clamp(eco.box.w / 0.25, 0.0, 1.0), 0.0, reducedMotion);
    let shimmerH = ecof16(0.82 + 0.18 * sin(eco.camWrap.w * pulseFreq * ECO_TWO_PI + h4 * ECO_TWO_PI));
    let springColH = ecovec3(ecof16(0.88), ecof16(1.0), ecof16(0.52));
    let summerColH = ecovec3(ecof16(1.0), ecof16(0.90), ecof16(0.54));
    let pollenColH = mix(mix(summerColH, springColH, springWarmH), dryShiftH, stressMixH * ecof16(0.65));
    let starH = ecoSafeF16Vec3(eco.starTint.rgb, 64.0);
    colH =
      pollenColH *
      starH *
      (gainEnvH * (ecof16(0.72) + ecof16(0.95) * (mie2H * mie2H)) * shimmerH * ecof16(0.95));
    shape = 0.0;
  } else if (isSpore) {
    sizeM = 0.030 + 0.024 * h5;
    let seedBaseH = mix(
      ecovec3(ecof16(0.96), ecof16(0.88), ecof16(0.62)),
      ecovec3(ecof16(0.76), ecof16(0.94), ecof16(0.58)),
      ecof16(h3),
    );
    let seedColH = mix(seedBaseH, dryShiftH, stressMixH * ecof16(0.75));
    let starH = ecoSafeF16Vec3(eco.starTint.rgb, 64.0);
    colH = seedColH * starH * (gainEnvH * ecof16(0.82));
    shape = 1.0;
  } else {
    sizeM = 0.042 + 0.032 * h5;
    let pulseFreq = select((0.10 + 0.15 * h3) * clamp(eco.box.w / 0.25, 0.0, 1.0), 0.0, reducedMotion);
    let waveH = ecof16(sin(eco.camWrap.w * pulseFreq * ECO_TWO_PI + h5 * ECO_TWO_PI));
    let w2H = waveH * waveH;
    let pulseH = select(ecof16(0.55) + ecof16(0.45) * (w2H * w2H), ecof16(0.85), reducedMotion);
    let moistColH = mix(
      ecovec3(ecof16(0.44), ecof16(0.98), ecof16(0.74)),
      ecovec3(ecof16(0.56), ecof16(0.92), ecof16(1.0)),
      ecof16(h4),
    );
    colH = moistColH * (gainEnvH * pulseH * ecof16(1.45));
    shape = 0.0;
  }

  let stretch = select(vec2<f32>(1.0, 1.0), vec2<f32>(1.48, 0.60), shape > 0.5);
  var rotQ = corner * stretch;
  if (shape > 0.5) {
    let angle = select(t * (0.25 + 0.35 * h4), 0.0, reducedMotion) + h5 * ECO_TWO_PI;
    let ca = cos(angle);
    let sa = sin(angle);
    rotQ = vec2<f32>(rotQ.x * ca - rotQ.y * sa, rotQ.x * sa + rotQ.y * ca);
  }

  let worldOffset = eco.camRight.xyz * (rotQ.x * sizeM) + eco.camUp.xyz * (rotQ.y * sizeM);
  let clip = frame.viewProj * vec4<f32>(rel + worldOffset, 1.0);

  out.pos = clip;
  out.uv = ecovec2(corner);
  out.color = colH;
  out.shape = ecof16(shape);
  return out;
}

fn ecoClampHdr(rawCol: ecovec3, cap: ecof16) -> ecovec3 {
  let c32 = vec3<f32>(rawCol);
  let safeCap = max(f32(cap), 1e-4);
  let finite = select(vec3<f32>(0.0), c32, (c32 >= vec3<f32>(0.0)) & (c32 <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(safeCap), c32 > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return ecovec3(bounded * scale);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let r2H = dot(in.uv, in.uv);
  if (!(r2H < ecof16(1.0))) {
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
  // Pure polynomial Gaussian/core approximation avoiding power calls and exp() ALU.
  let wH = ecof16(1.0) - r2H;
  let w2H = wH * wH;
  let w4H = w2H * w2H;
  let w8H = w4H * w4H;
  let isSeed = in.shape > ecof16(0.5);
  let falloffH = select(w4H * wH, w4H, isSeed);
  let coreH = (w8H * w4H * w2H) * select(ecof16(0.70), ecof16(0.36), isSeed);
  let rawRgb = in.color * clamp(falloffH + coreH, ecof16(0.0), ecof16(2.0));
  let rgb = ecoClampHdr(rawRgb, ecof16(ECO_HDR_CAP));
  return vec4<f32>(vec3<f32>(rgb), 0.0);
}
