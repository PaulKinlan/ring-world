// GPU-driven instanced local micro-life, pollen, fireflies, and drifting debris (?flags=micro-life, #192 PR 2).
// Runs at order 320 (after clouds = 310, before resolve = 800 / post = 850) with additive HDR blend
// and explicit reversed-Z depth reads (`textureLoad(depthTex, ...)`, no depthStencilAttachment)
// so TBDR GPUs skip full-screen depth tile loads/transitions (#736).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const ML_TWO_PI: f32 = 6.283185307179586;
const ML_HDR_CAP: f32 = 2.4;

struct MicroLifeUniforms {
  // xyz: camera torus wrap fractions in [0, 1), w: timeS
  camWrap: vec4<f32>,
  // x: boxXY (m), y: boxZ (m), z: normalized ring seed, w: maxPulseHz (WCAG <= 0.6 Hz)
  box: vec4<f32>,
  // xyz: camera right unit vector
  camRight: vec4<f32>,
  // xyz: camera up unit vector
  camUp: vec4<f32>,
  // xyz: camera forward unit vector
  camFwd: vec4<f32>,
  // x: pollenGain, y: fireflyGain, z: debrisGain, w: coolTint
  gains: vec4<f32>,
  // xyz: star color RGB
  starTint: vec4<f32>,
  // xyz: local sun direction
  sunDir: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ml: MicroLifeUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: mlvec2,
  @location(1) @interpolate(flat, either) color: mlvec3,
  @location(2) @interpolate(flat, either) shape: mlf16,
};

fn mlSafeF16Vec3(rgb: vec3<f32>, maxVal: f32) -> mlvec3 {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(maxVal), rgb > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, maxVal / max(peak, maxVal), peak > maxVal);
  return mlvec3(bounded * scale);
}

fn mlHash(n: u32) -> f32 {
  var x = n;
  x = ((x >> 16u) ^ x) * 0x45d9f3bu;
  x = ((x >> 16u) ^ x) * 0x45d9f3bu;
  x = (x >> 16u) ^ x;
  return f32(x & 0x00ffffffu) / 16777216.0;
}

fn quadCorner(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = mlvec2(mlf16(0.0));
  out.color = mlvec3(mlf16(0.0));
  out.shape = mlf16(0.0);

  let seedSalt = u32(clamp(ml.box.z, 0.0, 1.0) * 65535.0) * 977u;
  let baseId = iid * 7u + seedSalt + 13u;

  // Partition instances deterministically: 0..45% pollen, 46..73% fireflies, 74..99% wind debris.
  // Early-exit inactive populations before computing hashes or trig.
  let kindSel = mlHash(baseId + 6u);
  let isPollen = kindSel < 0.46;
  let isFirefly = kindSel >= 0.46 && kindSel < 0.74;

  var gain: f32 = 0.0;
  if (isPollen) {
    gain = ml.gains.x;
  } else if (isFirefly) {
    gain = ml.gains.y;
  } else {
    gain = ml.gains.z;
  }
  if (!(gain > 0.002) || !(gain <= 1e20)) {
    return out;
  }

  let h0 = mlHash(baseId);
  let h1 = mlHash(baseId + 1u);
  let h2 = mlHash(baseId + 2u);
  let h3 = mlHash(baseId + 3u);
  let h4 = mlHash(baseId + 4u);
  let h5 = mlHash(baseId + 5u);

  let t = ml.camWrap.w;
  let boxXY = max(ml.box.x, 1e-4);
  let boxZ = max(ml.box.y, 1e-4);
  let wind = frame.wind.xy;
  let windSpeed = length(wind);

  // Base drift + organic flutter in torus-normalized coordinates.
  var driftS = (wind.x * (0.35 + 0.45 * h3) + (h4 - 0.5) * 0.4) * t / boxXY;
  var driftU = (wind.y * (0.35 + 0.45 * h3) + (h5 - 0.5) * 0.4) * t / boxXY;
  var driftH = 0.0;

  if (isFirefly) {
    // Lazy figure-eight hover with minimal wind carry so dusk fireflies linger in glades.
    driftS = (wind.x * 0.12 * t + sin(t * (0.35 + 0.25 * h3) + h4 * ML_TWO_PI) * 1.4) / boxXY;
    driftU = (wind.y * 0.12 * t + cos(t * (0.29 + 0.21 * h5) + h3 * ML_TWO_PI) * 1.4) / boxXY;
    driftH = sin(t * (0.42 + 0.24 * h4) + h5 * ML_TWO_PI) * 0.65 / boxZ;
  } else if (isPollen) {
    driftS += sin(t * (0.25 + 0.2 * h4) + h3 * ML_TWO_PI) * 0.45 / boxXY;
    driftU += cos(t * (0.22 + 0.18 * h5) + h4 * ML_TWO_PI) * 0.45 / boxXY;
    driftH = (sin(t * (0.3 + 0.2 * h3) + h5 * ML_TWO_PI) * 0.35 - 0.06 * t) / boxZ;
  } else {
    // Wind-carried leaves / seed fluff / diamond-dust tumble faster along gusts.
    let gustMul = 0.75 + 0.9 * frame.wind.z + 0.25 * windSpeed;
    driftS = (wind.x * gustMul + 0.45 * (h4 - 0.5)) * t / boxXY;
    driftU = (wind.y * gustMul + 0.45 * (h5 - 0.5)) * t / boxXY;
    driftH = (-0.24 * (0.5 + h3) * t + sin(t * 0.9 + h4 * ML_TWO_PI) * 0.4) / boxZ;
  }

  let wrapS = fract(h0 + driftS - ml.camWrap.x) - 0.5;
  let wrapU = fract(h1 + driftU - ml.camWrap.y) - 0.5;
  let wrapH = fract(h2 + driftH - ml.camWrap.z) - 0.5;
  let rel = vec3<f32>(wrapS * boxXY, wrapU * boxXY, wrapH * boxZ);

  // Cull behind near plane or outside soft radial shell before projection.
  let fwdDist = dot(rel, ml.camFwd.xyz);
  if (fwdDist < 0.45) {
    return out;
  }
  let dist2 = dot(rel, rel);
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let dist = dist2 * invDist;
  let nearFade = smoothstep(1.2, 3.2, dist);
  let farFade = 1.0 - smoothstep(boxXY * 0.32, boxXY * 0.48, dist);
  let zFade = 1.0 - smoothstep(boxZ * 0.34, boxZ * 0.49, abs(rel.z));
  let envFade = nearFade * farFade * zFade;
  if (envFade <= 0.002) {
    return out;
  }

  // Frustum-cull particle center before color/rotation/quad expansion.
  let centerClip = frame.viewProj * vec4<f32>(rel, 1.0);
  if (centerClip.w <= 1e-6) {
    return out;
  }
  let invCenterW = 1.0 / centerClip.w;
  let centerNdc = centerClip.xyz * invCenterW;
  if (abs(centerNdc.x) > 1.25 || abs(centerNdc.y) > 1.25) {
    return out;
  }

  // Coarse center depth-cull against reversed-Z depth buffer when the center is on-screen so
  // terrain-occluded billboards emit zero rasterized fragments (fragment shader still performs
  // exact per-pixel depth testing, including for particles straddling the viewport edge).
  if (abs(centerNdc.x) <= 1.0 && abs(centerNdc.y) <= 1.0) {
    let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDims.x > 0 && depthDims.y > 0) {
      let centerUv = vec2<f32>(centerNdc.x * 0.5 + 0.5, 0.5 - centerNdc.y * 0.5);
      let centerPx = clamp(
        vec2<i32>(centerUv * vec2<f32>(depthDims)),
        vec2<i32>(0),
        max(depthDims - vec2<i32>(1), vec2<i32>(0)),
      );
      if (centerNdc.z < textureLoad(depthTex, centerPx, 0)) {
        return out;
      }
    }
  }

  let corner = quadCorner(vid);
  let gainEnvH = mlf16(min(gain, 16.0) * clamp(envFade, 0.0, 1.0));
  let h3H = mlf16(h3);
  var sizeM: f32 = 0.045;
  var colH = mlvec3(mlf16(0.0));
  var shape: f32 = 0.0; // 0 = soft sphere, 1 = elongated wisp/leaf

  if (isFirefly) {
    // Smooth WCAG-safe sin^2 glow wave strictly <= maxPulseHz (0.55 Hz << 3 Hz).
    let freq = (0.16 + 0.36 * h3) * clamp(ml.box.w / 0.55, 0.0, 1.0);
    let waveH = mlf16(sin(t * freq * ML_TWO_PI + h4 * ML_TWO_PI));
    let w2H = waveH * waveH;
    let pulseH = mlf16(0.14) + mlf16(0.86) * (w2H * w2H);
    sizeM = 0.048 + 0.036 * h5;
    let warmFireflyH = mix(
      mlvec3(mlf16(0.78), mlf16(1.0), mlf16(0.28)),
      mlvec3(mlf16(1.0), mlf16(0.78), mlf16(0.24)),
      h3H,
    );
    colH = warmFireflyH * (gainEnvH * pulseH * mlf16(2.2));
    shape = 0.0;
  } else if (isPollen) {
    sizeM = 0.018 + 0.018 * h5;
    let viewDir = rel * invDist;
    let mieBaseH = mlf16(clamp(dot(viewDir, ml.sunDir.xyz), 0.0, 1.0));
    let mie2H = mieBaseH * mieBaseH;
    let shimmerH = mlf16(0.78 + 0.22 * sin(t * 0.85 + h4 * ML_TWO_PI));
    let sparkleH = (mlf16(0.68) + mlf16(1.25) * (mie2H * mie2H)) * shimmerH;
    let starH = mlSafeF16Vec3(ml.starTint.xyz, 64.0);
    let pollenColH = mix(starH, mlvec3(mlf16(1.0), mlf16(0.96), mlf16(0.76)), mlf16(0.50));
    colH = pollenColH * (gainEnvH * sparkleH * mlf16(0.85));
    shape = 0.0;
  } else {
    sizeM = 0.032 + 0.028 * h5;
    let coolTintH = mlf16(clamp(ml.gains.w, 0.0, 1.0));
    let warmLeafH = mix(
      mlvec3(mlf16(0.96), mlf16(0.84), mlf16(0.46)),
      mlvec3(mlf16(0.76), mlf16(0.94), mlf16(0.52)),
      h3H,
    );
    let leafColH = mix(warmLeafH, mlvec3(mlf16(0.76), mlf16(0.92), mlf16(1.0)), coolTintH);
    let glintH = mlf16(0.65 + 0.35 * sin(t * 1.1 + h3 * ML_TWO_PI));
    let starH = mlSafeF16Vec3(ml.starTint.xyz, 64.0);
    colH = leafColH * starH * (gainEnvH * glintH * mlf16(0.78));
    shape = 1.0;
  }

  let stretch = select(vec2<f32>(1.0, 1.0), vec2<f32>(1.55, 0.55), shape > 0.5);
  var rotQ = corner * stretch;
  if (shape > 0.5) {
    let angle = t * (0.4 + 0.6 * h4) + h5 * ML_TWO_PI;
    let ca = cos(angle);
    let sa = sin(angle);
    rotQ = vec2<f32>(rotQ.x * ca - rotQ.y * sa, rotQ.x * sa + rotQ.y * ca);
  }

  let worldOffset = ml.camRight.xyz * (rotQ.x * sizeM) + ml.camUp.xyz * (rotQ.y * sizeM);
  let clip = frame.viewProj * vec4<f32>(rel + worldOffset, 1.0);

  out.pos = clip;
  out.uv = mlvec2(corner);
  out.color = colH;
  out.shape = mlf16(shape);
  return out;
}

fn mlClampHdr(rawCol: mlvec3, cap: mlf16) -> mlvec3 {
  let c32 = vec3<f32>(rawCol);
  let safeCap = max(f32(cap), 1e-4);
  let finite = select(vec3<f32>(0.0), c32, (c32 >= vec3<f32>(0.0)) & (c32 <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(safeCap), c32 > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return mlvec3(bounded * scale);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let r2H = dot(in.uv, in.uv);
  if (!(r2H < mlf16(1.0))) {
    return vec4<f32>(0.0);
  }
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }
  // Polynomial approximation of exp(-k * r2) * (1 - r2) + exp(-14 * r2) with zero exp() ALU:
  // (1 - r2)^5 ≈ exp(-4.2 * r2) * (1 - r2), (1 - r2)^4 ≈ exp(-3.0 * r2) * (1 - r2),
  // (1 - r2)^14 ≈ exp(-14.0 * r2).
  let wH = mlf16(1.0) - r2H;
  let w2H = wH * wH;
  let w4H = w2H * w2H;
  let w8H = w4H * w4H;
  let isWisp = in.shape > mlf16(0.5);
  let falloffH = select(w4H * wH, w4H, isWisp);
  let coreH = (w8H * w4H * w2H) * select(mlf16(0.75), mlf16(0.38), isWisp);
  let rawRgb = in.color * clamp(falloffH + coreH, mlf16(0.0), mlf16(2.0));
  let rgb = mlClampHdr(rawRgb, mlf16(ML_HDR_CAP));
  return vec4<f32>(vec3<f32>(rgb), 0.0);
}
