// GPU-driven subterranean bioluminescent mineral seams, fungal spore glow, and deep ember veins
// (`?flags=underground-caves`, #1111, docs/design/16-caves-and-underground.md).
// Runs at order 322 (after clouds = 310 & micro-life = 320, before resolve = 800 / post = 850)
// with additive HDR blend and explicit reversed-Z depth reads (`textureLoad(depthTex, ...)`),
// avoiding depthStencilAttachment loads on TBDR GPUs. Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const CAVE_TWO_PI: f32 = 6.283185307179586;
const UC_HDR_CAP: f32 = 2.4;

// Metal-3 fast-math-safe ordered hue-preserving finite bounds (never use self-inequality).
fn ucSafeF16Vec3(v: vec3<f32>, maxVal: f32) -> uc_v3 {
  let finite = select(vec3<f32>(0.0), v, (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(maxVal), v > vec3<f32>(1e20));
  let peak = max(bounded.x, max(bounded.y, bounded.z));
  let scale = select(1.0, maxVal / max(peak, maxVal), peak > maxVal);
  return uc_v3(bounded * scale);
}

fn clampUndergroundCaveHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let safe = select(finite, vec3<f32>(UC_HDR_CAP), rgb > vec3<f32>(1e20));
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (UC_HDR_CAP / max(peak, 1e-6)), peak > UC_HDR_CAP);
}

struct CaveGlowUniforms {
  // xyz: camera torus wrap fractions in [0, 1), w: timeS
  camWrap: vec4<f32>,
  // x: boxXY (m), y: boxZ (m), z: normalized ring seed, w: maxPulseHz (WCAG <= 0.45 Hz)
  box: vec4<f32>,
  // xyz: camera right unit vector
  camRight: vec4<f32>,
  // xyz: camera up unit vector
  camUp: vec4<f32>,
  // xyz: camera forward unit vector
  camFwd: vec4<f32>,
  // x: fungalGain, y: mineralGain, z: emberGain, w: depthFactor
  gains: vec4<f32>,
  // xyz: fungal linear HDR tint
  fungalRgb: vec4<f32>,
  // xyz: mineral linear HDR tint
  mineralRgb: vec4<f32>,
  // xyz: deep ember/foundation linear HDR tint
  emberRgb: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cave: CaveGlowUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: uc_v2,
  @location(1) @interpolate(flat, either) color: uc_v3,
  @location(2) @interpolate(flat, either) shape: uc_f,
};

fn caveHash(n: u32) -> f32 {
  var x = n;
  x = ((x >> 16u) ^ x) * 0x45d9f3bu;
  x = ((x >> 16u) ^ x) * 0x45d9f3bu;
  x = (x >> 16u) ^ x;
  return f32(x & 0x00ffffffu) / 16777216.0;
}

fn caveQuadCorner(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = uc_v2(uc_f(0.0));
  out.color = uc_v3(uc_f(0.0));
  out.shape = uc_f(0.0);

  let seedSalt = u32(clamp(cave.box.z, 0.0, 1.0) * 65535.0) * 1301u;
  let baseId = iid * 7u + seedSalt + 29u;

  // Deterministic partition: 0..48% fungal spores, 48..84% mineral crystal seams, 84..100% deep embers.
  let kindSel = caveHash(baseId + 6u);
  let isFungal = kindSel < 0.48;
  let isMineral = kindSel >= 0.48 && kindSel < 0.84;

  var gain: f32 = 0.0;
  if (isFungal) {
    gain = cave.gains.x;
  } else if (isMineral) {
    gain = cave.gains.y;
  } else {
    gain = cave.gains.z;
  }
  if (!(gain > 0.002) || !(gain <= 1e20)) {
    return out;
  }

  let h0 = caveHash(baseId);
  let h1 = caveHash(baseId + 1u);
  let h2 = caveHash(baseId + 2u);
  let h3 = caveHash(baseId + 3u);
  let h4 = caveHash(baseId + 4u);
  let h5 = caveHash(baseId + 5u);

  let t = cave.camWrap.w;
  let boxXY = max(cave.box.x, 1e-4);
  let boxZ = max(cave.box.y, 1e-4);

  // Fungal spores drift very slowly in still cave air; mineral seams and embers stay anchored to rock.
  var driftS: f32 = 0.0;
  var driftU: f32 = 0.0;
  var driftH: f32 = 0.0;
  if (isFungal) {
    driftS = sin(t * (0.14 + 0.12 * h3) + h4 * CAVE_TWO_PI) * 0.35 / boxXY;
    driftU = cos(t * (0.12 + 0.11 * h5) + h3 * CAVE_TWO_PI) * 0.35 / boxXY;
    driftH = sin(t * (0.18 + 0.10 * h4) + h5 * CAVE_TWO_PI) * 0.25 / boxZ;
  }

  let wrapS = fract(h0 + driftS - cave.camWrap.x) - 0.5;
  let wrapU = fract(h1 + driftU - cave.camWrap.y) - 0.5;
  let wrapH = fract(h2 + driftH - cave.camWrap.z) - 0.5;
  let rel = vec3<f32>(wrapS * boxXY, wrapU * boxXY, wrapH * boxZ);

  // Cull behind near plane or outside soft radial shell before projection.
  let fwdDist = dot(rel, cave.camFwd.xyz);
  if (fwdDist < 0.5) {
    return out;
  }
  let absRelZ = abs(rel.z);
  let maxRelZ = boxZ * 0.49;
  if (absRelZ >= maxRelZ) {
    return out;
  }
  let dist2 = dot(rel, rel);
  let maxDist = boxXY * 0.48;
  if (dist2 <= 0.25 || dist2 >= maxDist * maxDist) {
    return out;
  }
  let dist = sqrt(dist2);
  let nearFade = smoothstep(0.5, 1.8, dist);
  let farFade = 1.0 - smoothstep(boxXY * 0.30, maxDist, dist);
  let zFade = 1.0 - smoothstep(boxZ * 0.34, maxRelZ, absRelZ);
  let envFade = nearFade * farFade * zFade;
  if (envFade <= 0.002) {
    return out;
  }

  let centerClip = frame.viewProj * vec4<f32>(rel, 1.0);
  if (centerClip.w <= 1e-6 || !(centerClip.w <= 1e20)) {
    return out;
  }
  let invCenterW = 1.0 / centerClip.w;
  let centerNdc = centerClip.xyz * invCenterW;
  if (!(abs(centerNdc.x) <= 1.25 && abs(centerNdc.y) <= 1.25)) {
    return out;
  }

  // Coarse center reversed-Z occlusion cull so rock walls block hidden cavern accents with zero
  // fragment overdraw; fragment shader still performs exact per-pixel depth testing.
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

  let corner = caveQuadCorner(vid);
  // Smooth WCAG-safe breathing wave strictly <= maxPulseHz (0.45 Hz << 3 Hz).
  let freq = (0.10 + 0.30 * h3) * clamp(cave.box.w / 0.45, 0.0, 1.0);
  let waveH = uc_f(sin(t * freq * CAVE_TWO_PI + h4 * CAVE_TWO_PI));
  let w2H = waveH * waveH;
  let gainEnvH = uc_f(min(gain, 16.0) * clamp(envFade, 0.0, 1.0));
  let h3H = uc_f(h3);

  var sizeM: f32 = 0.08;
  var colH = uc_v3(uc_f(0.0));
  var shape: f32 = 0.0; // 0 = soft fungal spore halo, 1 = elongated crystalline mineral seam

  if (isFungal) {
    let pulseH = uc_f(0.42) + uc_f(0.58) * (w2H * w2H);
    sizeM = 0.075 + 0.065 * h5;
    let tintH = mix(
      ucSafeF16Vec3(cave.fungalRgb.xyz, 64.0),
      uc_v3(uc_f(0.62), uc_f(1.0), uc_f(0.88)),
      h3H * uc_f(0.35),
    );
    colH = tintH * (gainEnvH * pulseH * uc_f(1.65));
    shape = 0.0;
  } else if (isMineral) {
    let shimmerH = uc_f(0.72) + uc_f(0.28) * w2H;
    sizeM = 0.095 + 0.085 * h5;
    let tintH = mix(
      ucSafeF16Vec3(cave.mineralRgb.xyz, 64.0),
      uc_v3(uc_f(0.86), uc_f(0.96), uc_f(1.0)),
      h3H * uc_f(0.30),
    );
    colH = tintH * (gainEnvH * shimmerH * uc_f(1.45));
    shape = 1.0;
  } else {
    let glowH = uc_f(0.65) + uc_f(0.35) * w2H;
    sizeM = 0.11 + 0.09 * h5;
    colH = ucSafeF16Vec3(cave.emberRgb.xyz, 64.0) * (gainEnvH * glowH * uc_f(1.55));
    shape = 1.0;
  }

  let stretch = select(vec2<f32>(1.0, 1.0), vec2<f32>(2.1, 0.42), shape > 0.5);
  var rotQ = corner * stretch;
  if (shape > 0.5) {
    let angle = h5 * CAVE_TWO_PI;
    let ca = cos(angle);
    let sa = sin(angle);
    rotQ = vec2<f32>(rotQ.x * ca - rotQ.y * sa, rotQ.x * sa + rotQ.y * ca);
  }

  let worldOffset = cave.camRight.xyz * (rotQ.x * sizeM) + cave.camUp.xyz * (rotQ.y * sizeM);
  let clip = frame.viewProj * vec4<f32>(rel + worldOffset, 1.0);
  let clipValid =
    clip.w > 1e-6 &&
    clip.w <= 1e20 &&
    abs(clip.x) <= 1e20 &&
    abs(clip.y) <= 1e20 &&
    abs(clip.z) <= 1e20;
  if (!clipValid) {
    return out;
  }

  out.pos = clip;
  out.uv = uc_v2(corner);
  out.color = colH;
  out.shape = uc_f(shape);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let rawR2 = dot(in.uv, in.uv);
  if (!(rawR2 >= uc_f(0.0) && rawR2 < uc_f(1.0))) {
    return vec4<f32>(0.0);
  }
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth >= 0.0 && sceneDepth <= 1.0 && in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  let w = uc_f(1.0) - rawR2;
  let w2 = w * w;
  let w4 = w2 * w2;
  let w8 = w4 * w4;
  let isCrystal = in.shape > uc_f(0.5);
  // Crisp diamond-faceted cross-sheen along mineral crystal veins vs soft glowing fungal halos.
  let absUv = abs(in.uv);
  let diamond = clamp(uc_f(1.0) - (absUv.x * uc_f(0.85) + absUv.y * uc_f(1.15)), uc_f(0.0), uc_f(1.0));
  let facet = (diamond * diamond * diamond) * uc_f(0.45);
  let falloff = select(w4 * w, w4 + facet, isCrystal);
  let core = (w8 * w4 * w2) * select(uc_f(0.55), uc_f(0.85), isCrystal);
  let hdr = clampUndergroundCaveHdr(vec3<f32>(in.color * (falloff + core)));
  return vec4<f32>(hdr, 0.0);
}
