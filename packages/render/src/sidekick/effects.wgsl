// Instanced SK4 Sidekick Effects & AI Agent Holo-Badge shader (`?flags=sidekick`, order 235).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in effects.ts.
// Renders:
//   0: Design 37 Geometric AI Agent Holo-Badge (diamond + inner diamond + halo)
//   1: Ventral thruster ion ring / blocked status pulse
//   2: Dig / work ground collar
//   3: Ballistic terraforming dig sparks
//   4: Soft translucent soil/dust wisps (premultiplied alpha)
//   5: Survey scan wave ring

override SK_HW_DEPTH: bool = false;

const SK_TWO_PI: f32 = 6.283185307179586;
const SK_LOG2E: f32 = 1.4426950408889634;

struct SidekickUniforms {
  // x: instanceCount, y: timeS, z: reducedMotion (0|1), w: pulseHz
  info: vec4<f32>,
  // x: radiusM, y: camH, z: hdrCap, w: droneCount
  ringMeta: vec4<f32>,
  spare0: vec4<f32>,
  spare1: vec4<f32>,
};

struct SidekickEffectInstance {
  // x: camRelS, y: camRelU, z: camRelH, w: kind (0..5)
  posKind: vec4<f32>,
  // x: vx, y: vy, z: vz, w: sizeM
  axisSize: vec4<f32>,
  // x: hueSeed (<0 => amber alert), y: alpha, z: phase, w: seed
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sk: SidekickUniforms;
@group(0) @binding(2) var<storage, read> instances: array<SidekickEffectInstance>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: skvec2,
  @location(1) @interpolate(flat, either) color: skvec3,
  // x: kind (0..5), y: alpha, z: phase, w: modeFlag (0=emissive additive, 1=soft dust)
  @location(2) @interpolate(flat, either) fxMeta: skvec4,
};

fn skSafeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 > 1e-8) {
    return v * inverseSqrt(l2);
  }
  return fallback;
}

fn skClampHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let clamped = select(finite, vec3<f32>(cap), rgb > vec3<f32>(1e20));
  let peak = max(clamped.x, max(clamped.y, clamped.z));
  if (peak > cap && cap > 0.0) {
    return clamped * (cap / peak);
  }
  return clamped;
}

fn skPalette(kind: f32, hueSeed: f32) -> skvec3 {
  if (kind < 0.5) {
    // 0: Design 37 AI Agent Holo-Badge — electric cyan-violet.
    let h = skf16(clamp(hueSeed, 0.0, 1.0));
    return mix(
      skvec3(skf16(0.22), skf16(0.95), skf16(1.00)),
      skvec3(skf16(0.76), skf16(0.44), skf16(1.00)),
      skf16(0.35) + skf16(0.30) * h,
    );
  }
  if (kind < 1.5) {
    // 1: Thruster ion ring (cyan-blue; amber beacon when hueSeed < 0).
    if (hueSeed < 0.0) {
      return skvec3(skf16(1.00), skf16(0.66), skf16(0.18));
    }
    return skvec3(skf16(0.32), skf16(0.86), skf16(1.00));
  }
  if (kind < 2.5) {
    // 2: Work focus collar — warm survey gold-amber.
    return skvec3(skf16(1.00), skf16(0.74), skf16(0.26));
  }
  if (kind < 3.5) {
    // 3: Terraforming dig sparks — hot ember orange-gold.
    let h = skf16(clamp(hueSeed, 0.0, 1.0));
    return mix(
      skvec3(skf16(1.00), skf16(0.54), skf16(0.14)),
      skvec3(skf16(1.00), skf16(0.88), skf16(0.46)),
      h,
    );
  }
  if (kind < 4.5) {
    // 4: Soil/dust wisps — muted sunlit sandy ochre.
    let h = skf16(clamp(hueSeed, 0.0, 1.0));
    return mix(
      skvec3(skf16(0.56), skf16(0.49), skf16(0.39)),
      skvec3(skf16(0.70), skf16(0.62), skf16(0.50)),
      h,
    );
  }
  // 5: Survey scan pulse — crisp teal-emerald.
  return skvec3(skf16(0.24), skf16(0.92), skf16(0.78));
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = skvec2(skf16(0.0));
  out.color = skvec3(skf16(0.0));
  out.fxMeta = skvec4(skf16(0.0));

  let activeCount = u32(max(sk.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  // Keep vertex depthTex dimensions query active so Metal 3 readOnlyDepth hazards stay clean.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let inst = instances[iid];
  let kind = inst.posKind.w;
  let alpha = clamp(inst.style.y, 0.0, 2.0);
  let sizeM = max(inst.axisSize.w, 0.02);
  if (alpha <= 0.004) {
    return out;
  }

  let center = inst.posKind.xyz;
  let distCam = length(center);
  if (distCam < 0.25) {
    return out;
  }

  let radiusM = max(sk.ringMeta.x, 1000.0);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vSigned = select(-1.0, 1.0, (vid & 2u) != 0u);

  var axisX: vec3<f32>;
  var axisY: vec3<f32>;
  var halfW = sizeM;
  var halfH = sizeM;

  let isHorizontalDisc =
    (kind > 0.5 && kind < 1.5) || (kind > 1.5 && kind < 2.5) || (kind > 4.5);

  if (isHorizontalDisc) {
    // Orient thruster ion ring, ground work collar, and survey pulse tangent to the ring floor.
    axisX = skSafeNorm(cylinderRotateNormal(vec3<f32>(1.0, 0.0, 0.0), center.x, radiusM), vec3<f32>(1.0, 0.0, 0.0));
    axisY = vec3<f32>(0.0, 1.0, 0.0);
  } else {
    let viewDir = center / distCam;
    let localUp = cylinderRotateNormal(vec3<f32>(0.0, 0.0, 1.0), center.x, radiusM);
    let right = skSafeNorm(cross(viewDir, localUp), vec3<f32>(0.0, 1.0, 0.0));
    let up = skSafeNorm(cross(right, viewDir), localUp);

    if (kind > 2.5 && kind < 3.5) {
      // Stretch ballistic sparks along their velocity projected onto camera billboard axes.
      let vel = inst.axisSize.xyz;
      let speed = length(vel);
      if (speed > 0.05) {
        let dirProj = vec2<f32>(dot(vel, right), dot(vel, up));
        let projLen = length(dirProj);
        let dir2 = select(vec2<f32>(0.0, 1.0), dirProj / max(projLen, 1e-4), projLen > 1e-4);
        axisY = right * dir2.x + up * dir2.y;
        axisX = right * dir2.y - up * dir2.x;
        halfW = sizeM * 0.45;
        halfH = sizeM * (1.25 + min(speed, 4.0) * 0.35);
      } else {
        axisX = right;
        axisY = up;
      }
    } else {
      // Agent Holo-Badge keeps minimum angular size so it stays readable at distance.
      let minAngular = select(0.0, distCam * 0.014, kind < 0.5);
      halfW = max(sizeM, minAngular);
      halfH = halfW;
      axisX = right;
      axisY = up;
    }
  }

  let worldPos = center + axisX * (uCoord * halfW) + axisY * (vSigned * halfH);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let outClipZ = select(clip.z, min(clip.z + 2e-5 * max(clip.w, 0.0), clip.w), SK_HW_DEPTH);
  let isDust = select(0.0, 1.0, kind > 3.5 && kind < 4.5);

  out.pos = vec4<f32>(clip.x, clip.y, outClipZ, clip.w);
  out.uv = skvec2(skf16(uCoord), skf16(vSigned));
  out.color = skPalette(kind, inst.style.x);
  out.fxMeta = skvec4(
    skf16(clamp(kind, 0.0, 5.0)),
    skf16(alpha),
    skf16(fract(inst.style.z)),
    skf16(isDust),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let alphaH = in.fxMeta.y;
  if (!(alphaH > skf16(0.004))) {
    return vec4<f32>(0.0);
  }

  let p = in.uv;
  let rad2 = dot(p, p);
  if (!(rad2 <= skf16(1.1))) {
    return vec4<f32>(0.0);
  }

  if (!SK_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    let px = clamp(vec2<i32>(floor(in.pos.xy)), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
    let sceneDepth = textureLoad(depthTex, px, 0);
    let fragDepth = clamp(in.pos.z, 0.0, 1.0);
    if (sceneDepth > 0.0 && sceneDepth > fragDepth + 2e-5) {
      return vec4<f32>(0.0);
    }
  }

  let kindH = in.fxMeta.x;
  let phaseH = in.fxMeta.z;
  let isDust = in.fxMeta.w > skf16(0.5);
  let log2eH = skf16(SK_LOG2E);
  let minExpH = skf16(-20.0);
  let rad = sqrt(max(rad2, skf16(0.0)));

  if (isDust) {
    // 4: Soft translucent soil/dust wisp (premultiplied alpha).
    let edge = skf16(1.0) - smoothstep(skf16(0.18), skf16(0.98), rad);
    let soft = exp2(max(-rad2 * skf16(2.8 * SK_LOG2E), minExpH));
    let a = clamp((edge * skf16(0.65) + soft * skf16(0.35)) * alphaH, skf16(0.0), skf16(0.75));
    if (!(a > skf16(0.004))) {
      return vec4<f32>(0.0);
    }
    return vec4<f32>(vec3<f32>(in.color * a), f32(a));
  }

  var glowH = skf16(0.0);
  var coreH = skf16(0.0);

  if (kindH < skf16(0.5)) {
    // 0: Design 37 AI Agent Geometric Diamond + Outer Halo Emblem.
    let diamond = abs(p.x) + abs(p.y);
    let dOuter = clamp((diamond - skf16(0.68)) * skf16(11.0), skf16(-8.0), skf16(8.0));
    let outerDiamond = exp2(max(-(dOuter * dOuter) * log2eH, minExpH));
    let dInner = clamp((diamond - skf16(0.32)) * skf16(14.0), skf16(-8.0), skf16(8.0));
    let innerDiamond = exp2(max(-(dInner * dInner) * log2eH, minExpH));
    let dHalo = clamp((rad - skf16(0.86)) * skf16(13.0), skf16(-8.0), skf16(8.0));
    let outerHalo = exp2(max(-(dHalo * dHalo) * log2eH, minExpH)) * skf16(0.72);
    let centerCore = exp2(max(-rad2 * skf16(30.0 * SK_LOG2E), minExpH)) * skf16(0.95);
    let breathe = select(
      skf16(0.92),
      skf16(0.86) + skf16(0.14) * sin(phaseH * skf16(SK_TWO_PI)),
      sk.info.z < 0.5,
    );
    glowH = (outerDiamond * skf16(1.30) + innerDiamond * skf16(0.90) + outerHalo + centerCore) * breathe;
    coreH = min(skf16(1.0), outerDiamond * skf16(0.60) + centerCore * skf16(0.75));
  } else if (kindH < skf16(1.5)) {
    // 1: Thruster ion ring.
    let dRing = clamp((rad - skf16(0.66)) * skf16(12.0), skf16(-8.0), skf16(8.0));
    let ring = exp2(max(-(dRing * dRing) * log2eH, minExpH));
    let hub = exp2(max(-rad2 * skf16(14.0 * SK_LOG2E), minExpH)) * skf16(0.65);
    glowH = ring * skf16(1.15) + hub;
    coreH = min(skf16(1.0), ring * skf16(0.55) + hub * skf16(0.5));
  } else if (kindH < skf16(2.5)) {
    // 2: Work focus ground collar.
    let dRing = clamp((rad - skf16(0.78)) * skf16(14.0), skf16(-8.0), skf16(8.0));
    let ring = exp2(max(-(dRing * dRing) * log2eH, minExpH));
    let dInner = clamp((rad - skf16(0.42)) * skf16(10.0), skf16(-8.0), skf16(8.0));
    let inner = exp2(max(-(dInner * dInner) * log2eH, minExpH)) * skf16(0.45);
    glowH = ring * skf16(0.95) + inner;
    coreH = ring * skf16(0.40);
  } else if (kindH < skf16(3.5)) {
    // 3: Hot ballistic dig spark streak.
    let distSq = p.x * p.x * skf16(2.8) + p.y * p.y * skf16(1.1);
    let streak = exp2(max(-distSq * skf16(8.0 * SK_LOG2E), minExpH));
    glowH = streak * skf16(1.45);
    coreH = min(skf16(1.0), streak * skf16(0.85));
  } else {
    // 5: Expanding survey scan wave.
    let dWave = clamp((rad - skf16(0.82)) * skf16(15.0), skf16(-8.0), skf16(8.0));
    glowH = exp2(max(-(dWave * dWave) * log2eH, minExpH)) * skf16(1.10);
    coreH = glowH * skf16(0.35);
  }

  let energyH = clamp(glowH * alphaH, skf16(0.0), skf16(16.0));
  if (!(energyH > skf16(0.004))) {
    return vec4<f32>(0.0);
  }
  let hiH = clamp(coreH, skf16(0.0), skf16(0.85));
  let colH = mix(in.color, skvec3(skf16(0.96), skf16(0.99), skf16(1.0)), hiH);
  let hdrCap = max(0.5, sk.ringMeta.z);
  return vec4<f32>(skClampHdr(vec3<f32>(colH * energyH), hdrCap), 0.0);
}
