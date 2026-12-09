// World-anchored ecological vitality, canopy pollen, and damp mist billboard shader
// (`?flags=ecology`, order 325, docs/tasks/render-ecology.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts. Uses explicit reversed-Z depthTex testing
// (zero depthStencilAttachment) so draws coalesce cleanly into depthless shared color passes.

const ECO_TWO_PI: f32 = 6.283185307179586;

// Pipeline specialization overrides (slot default: all 3 species active, full motion).
override ECO_KIND_MASK: u32 = 7u;
override ECO_REDUCED_MOTION: bool = false;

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
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat) shape: f32,
};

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
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.shape = 0.0;

  let seedSalt = u32(clamp(eco.box.z, 0.0, 1.0) * 65535.0) * 977u;
  let baseId = iid * 7u + seedSalt + 29u;

  // Partition instances deterministically:
  //   0.00..0.44: seasonal canopy bloom pollen & nectar motes (mask bit 0 = 1u)
  //   0.44..0.78: ground/meadow seed-head drift & bioturbation plumes (mask bit 1 = 2u)
  //   0.78..1.00: shaded moisture spores & dusk glints (mask bit 2 = 4u)
  let kindSel = ecoHash(baseId + 6u);
  var isBloom = false;
  var isSpore = false;
  var gain = eco.gains.z;

  if (ECO_KIND_MASK == 1u) {
    if (kindSel >= 0.44) {
      return out;
    }
    isBloom = true;
    gain = eco.gains.y;
  } else if (ECO_KIND_MASK == 2u) {
    if (kindSel < 0.44 || kindSel >= 0.78) {
      return out;
    }
    isSpore = true;
    gain = eco.gains.x;
  } else if (ECO_KIND_MASK == 4u) {
    if (kindSel < 0.78) {
      return out;
    }
    gain = eco.gains.z;
  } else {
    isBloom = kindSel < 0.44;
    isSpore = !isBloom && kindSel < 0.78;
    if ((ECO_KIND_MASK & 1u) == 0u && isBloom) {
      return out;
    }
    if ((ECO_KIND_MASK & 2u) == 0u && isSpore) {
      return out;
    }
    if ((ECO_KIND_MASK & 4u) == 0u && !isBloom && !isSpore) {
      return out;
    }
    if (isBloom) {
      gain = eco.gains.y;
    } else if (isSpore) {
      gain = eco.gains.x;
    }
  }
  if (gain <= 0.002) {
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
  let invBoxXY = 1.0 / boxXY;
  let invBoxZ = 1.0 / boxZ;
  let wind = frame.wind.xy;

  var driftS = 0.0;
  var driftU = 0.0;
  var driftH = 0.0;

  if (isBloom) {
    // Rising thermal pollen eddies modulated cleanly by seasonal wind.
    driftS = (wind.x * (0.28 + 0.35 * h3) + (h4 - 0.5) * 0.25) * t * invBoxXY
      + sin(t * (0.20 + 0.16 * h4) + h3 * ECO_TWO_PI) * 0.50 * invBoxXY;
    driftU = (wind.y * (0.28 + 0.35 * h3) + (h5 - 0.5) * 0.25) * t * invBoxXY
      + cos(t * (0.18 + 0.14 * h5) + h4 * ECO_TWO_PI) * 0.50 * invBoxXY;
    driftH = (0.04 * t + sin(t * (0.22 + 0.15 * h3) + h5 * ECO_TWO_PI) * 0.32) * invBoxZ;
  } else if (isSpore) {
    // Grazing-disturbed seed tufts settling gently across meadow grass.
    let gustMul = 0.55 + 0.65 * max(frame.wind.z, 0.0);
    driftS = (wind.x * gustMul + 0.35 * (h4 - 0.5)) * t * invBoxXY;
    driftU = (wind.y * gustMul + 0.35 * (h5 - 0.5)) * t * invBoxXY;
    driftH = (-0.08 * (0.5 + h3) * t + cos(t * 0.35 + h4 * ECO_TWO_PI) * 0.28) * invBoxZ;
  } else {
    // Moist twilight spores hovering slowly in sheltered pockets.
    driftS = (wind.x * 0.14 * t + sin(t * 0.24 + h4 * ECO_TWO_PI) * 0.75) * invBoxXY;
    driftU = (wind.y * 0.14 * t + cos(t * 0.21 + h5 * ECO_TWO_PI) * 0.75) * invBoxXY;
    driftH = sin(t * 0.28 + h3 * ECO_TWO_PI) * 0.35 * invBoxZ;
  }

  let wrapS = fract(h0 + driftS - eco.camWrap.x) - 0.5;
  let wrapU = fract(h1 + driftU - eco.camWrap.y) - 0.5;
  let wrapH = fract(h2 + driftH - eco.camWrap.z) - 0.5;
  let rel = vec3<f32>(wrapS * boxXY, wrapU * boxXY, wrapH * boxZ);

  let fwdDist = dot(rel, eco.camFwd.xyz);
  if (fwdDist < 0.45) {
    return out;
  }
  let maxDist = boxXY * 0.48;
  let maxZ = boxZ * 0.49;
  let dist2 = dot(rel, rel);
  if (dist2 <= 1.21 || dist2 >= maxDist * maxDist || abs(rel.z) >= maxZ) {
    return out;
  }
  let dist = sqrt(dist2);
  let nearFade = smoothstep(1.1, 3.0, dist);
  let farFade = 1.0 - smoothstep(boxXY * 0.32, maxDist, dist);
  let zFade = 1.0 - smoothstep(boxZ * 0.34, maxZ, abs(rel.z));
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
  let reducedMotion = ECO_REDUCED_MOTION || eco.camUp.w > 0.5;
  let stressMix = clamp(eco.gains.w, 0.0, 1.0);
  let springWarm = clamp(0.5 + 0.5 * eco.starTint.w, 0.0, 1.0);
  let dryShift = vec3<f32>(0.92, 0.78, 0.54);

  var sizeM = 0.036;
  var col = vec3<f32>(0.0);
  var shape = 0.0;

  if (isBloom) {
    sizeM = 0.024 + 0.020 * h5;
    let viewDir = rel / max(dist, 1e-4);
    let mieBase = max(dot(viewDir, eco.sunDir.xyz), 0.0);
    let mie2 = mieBase * mieBase;
    let pulseFreq = select((0.12 + 0.13 * h3) * clamp(eco.box.w / 0.25, 0.0, 1.0), 0.0, reducedMotion);
    let shimmer = 0.82 + 0.18 * sin(eco.camWrap.w * pulseFreq * ECO_TWO_PI + h4 * ECO_TWO_PI);
    let springCol = vec3<f32>(0.88, 1.0, 0.52);
    let summerCol = vec3<f32>(1.0, 0.90, 0.54);
    let pollenCol = mix(mix(summerCol, springCol, springWarm), dryShift, stressMix * 0.65);
    col = pollenCol * eco.starTint.rgb * (gain * envFade * (0.72 + 0.95 * (mie2 * mie2)) * shimmer * 0.95);
    shape = 0.0;
  } else if (isSpore) {
    sizeM = 0.030 + 0.024 * h5;
    let seedBase = mix(vec3<f32>(0.96, 0.88, 0.62), vec3<f32>(0.76, 0.94, 0.58), h3);
    let seedCol = mix(seedBase, dryShift, stressMix * 0.75);
    col = seedCol * eco.starTint.rgb * (gain * envFade * 0.82);
    shape = 1.0;
  } else {
    sizeM = 0.042 + 0.032 * h5;
    let pulseFreq = select((0.10 + 0.15 * h3) * clamp(eco.box.w / 0.25, 0.0, 1.0), 0.0, reducedMotion);
    let wave = sin(eco.camWrap.w * pulseFreq * ECO_TWO_PI + h5 * ECO_TWO_PI);
    let w2 = wave * wave;
    let pulse = select(0.55 + 0.45 * (w2 * w2), 0.85, reducedMotion);
    let moistCol = mix(vec3<f32>(0.44, 0.98, 0.74), vec3<f32>(0.56, 0.92, 1.0), h4);
    col = moistCol * (gain * envFade * pulse * 1.45);
    shape = 0.0;
  }

  var rotQ = corner;
  if ((ECO_KIND_MASK & 2u) != 0u && shape > 0.5) {
    rotQ = corner * vec2<f32>(1.48, 0.60);
    let angle = select(t * (0.25 + 0.35 * h4), 0.0, reducedMotion) + h5 * ECO_TWO_PI;
    let ca = cos(angle);
    let sa = sin(angle);
    rotQ = vec2<f32>(rotQ.x * ca - rotQ.y * sa, rotQ.x * sa + rotQ.y * ca);
  }

  let worldOffset = eco.camRight.xyz * (rotQ.x * sizeM) + eco.camUp.xyz * (rotQ.y * sizeM);
  let clip = frame.viewProj * vec4<f32>(rel + worldOffset, 1.0);

  out.pos = clip;
  out.uv = corner;
  out.color = col;
  out.shape = shape;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.uv, in.uv);
  if (r2 >= 1.0) {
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
  // Pure polynomial Gaussian/core approximation avoiding pow(0, y) UB and exp() ALU.
  let w = 1.0 - r2;
  let w2 = w * w;
  let w4 = w2 * w2;
  let w8 = w4 * w4;
  var isSeed = false;
  if (ECO_KIND_MASK == 2u) {
    isSeed = true;
  } else if ((ECO_KIND_MASK & 2u) != 0u) {
    isSeed = in.shape > 0.5;
  }
  let falloff = select(w4 * w, w4, isSeed);
  let core = (w8 * w4 * w2) * select(0.70, 0.36, isSeed);
  return vec4<f32>(in.color * (falloff + core), 0.0);
}
