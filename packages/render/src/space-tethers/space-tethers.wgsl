// Orbital Space-Elevator Tethers, Highland Anchor Stations & Climbing Cargo Light-Pods
// (`?flags=space-tethers`, order 352). Prepended by `pass.ts` with conditional `shader-f16`
// aliases (`stf16`, `stvec2`, `stvec3`), FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Invariants:
// - Curved cylinder placement via `cylinderCamRelPos`, reversed-Z occluded (`depthWriteEnabled: false`,
//   `depthCompare: 'greater-equal'`), additive HDR blending coalesced into `ctx.sharedColorPass`.
// - Zero `pow()`, zero `dpdx`/`dpdy`/`fwidth`, zero barriers, zero `discard;`.
// - Exact 0-byte `prefers-reduced-motion` freeze when `st.config0.y == 0.0`.

alias stf16 = f32;
alias stvec2 = vec2<f32>;
alias stvec3 = vec3<f32>;

struct SpaceTetherUniforms {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: visibilityGain, w: intensity
  config0: vec4<f32>,
  // x: pixAngApprox, y: podBrightness, z: maxHdr, w: reserved
  config1: vec4<f32>,
  // xyz: starTintRGB, w: sunVis
  starTint: vec4<f32>,
};

struct SpaceTetherInstance {
  // x: ds, y: du, z: baseH, w: spanH
  anchor0: vec4<f32>,
  // x: halfWidthM, y: phase01, z: speedScale, w: isAxisHub (0=Ringworld, 1=O'Neill axis hub)
  style0: vec4<f32>,
  // xyz: tetherTintRGB, w: fadeAlpha
  color0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> st: SpaceTetherUniforms;
@group(0) @binding(2) var<storage, read> tethers: array<SpaceTetherInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // ribbon: (side [-1,1], v [0,1]); beacon/pod: (qx [-1,1], qy [-1,1])
  @location(0) uv: stvec2,
  @location(1) color: stvec3,
  // x: partId (0=ribbon, 1=anchor, 2=pod), y: isAxisHub, z: phase01, w: pulseFactor
  @location(2) aux: vec4<f32>,
};

const ST_TWO_PI: f32 = 6.28318530718;

// Hue-preserving NaN-safe HDR clamp at the single additive fragment exit.
fn clampSpaceTetherHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = max(select(2.2, maxHdr, maxHdr >= 0.0), 0.0);
  let finite = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= cap) {
    return finite;
  }
  return finite * (cap / peak);
}

@vertex
fn vsSpaceTether(
  @location(0) local0: vec4<f32>,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  var out: VOut;
  let t = tethers[instIdx];
  let fadeAlpha = t.color0.w * st.config0.w;
  if (fadeAlpha <= 1e-4) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let ds = t.anchor0.x;
  let du = t.anchor0.y;
  let baseH = t.anchor0.z;
  let spanH = max(100.0, t.anchor0.w);
  let halfWidthM = max(1.0, t.style0.x);
  let phase01 = t.style0.y;
  let speedScale = t.style0.z;
  let isAxisHub = t.style0.w;

  let animTime = st.config0.x;
  let motionScale = clamp(st.config0.y, 0.0, 1.0);
  let visGain = st.config0.z;
  let pixAng = max(st.config1.x, 1e-5);
  let podBright = st.config1.y;

  let R = max(1000.0, frame.ring.x);
  let camH = frame.cameraRing.z;
  let partId = local0.z;

  let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
  let vpSize = select(frame.viewport.xy, frame.internalSize.xy, hasInternal);
  let invVp = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
  let aspect = max(0.25, vpSize.x * invVp.y);
  let focalY = max(0.25, abs(frame.viewProj[1].y));

  if (partId < 0.5) {
    // Part 0: Curved vertical carbon-nanotube orbital elevator ribbon.
    let side = local0.x;
    let v = local0.y;
    let h = baseH + v * spanH;
    let pCenter = cylinderCamRelPos(ds, du, h, camH, R);
    let pUpRaw = cylinderCamRelPos(ds, du, h + 12.0, camH, R) - pCenter;
    let upLenSq = dot(pUpRaw, pUpRaw);
    let upDir = select(vec3<f32>(0.0, 0.0, 1.0), pUpRaw * inverseSqrt(upLenSq), upLenSq > 1e-8);

    let sideRaw = cross(pCenter, upDir);
    let sideLenSq = dot(sideRaw, sideRaw);
    let sideDir = select(vec3<f32>(0.0, 1.0, 0.0), sideRaw * inverseSqrt(sideLenSq), sideLenSq > 1e-8);

    let distM = length(pCenter);
    // Keep ribbon visibly crisp across 1..16 km without sub-pixel aliasing.
    let effHalfW = clamp(max(halfWidthM, distM * pixAng * 1.45), halfWidthM, 160.0);
    let worldPos = pCenter + sideDir * (side * effHalfW);

    let pulseWave = mix(
      0.92,
      0.86 + 0.14 * sin((v * 5.0 - animTime * 0.24 * speedScale + phase01) * ST_TWO_PI),
      motionScale,
    );
    let ribbonCol = clamp(t.color0.rgb * (fadeAlpha * visGain * 0.72), vec3<f32>(0.0), vec3<f32>(64.0));
    out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
    out.uv = stvec2(stf16(side), stf16(v));
    out.color = stvec3(stf16(ribbonCol.x), stf16(ribbonCol.y), stf16(ribbonCol.z));
    out.aux = vec4<f32>(0.0, isAxisHub, phase01, pulseWave);
    return out;
  }

  if (partId < 1.5) {
    // Part 1: Highland anchor station beacon sitting at baseH + 16 m.
    let pAnchor = cylinderCamRelPos(ds, du, baseH + 16.0, camH, R);
    let centerClip = frame.viewProj * vec4<f32>(pAnchor, 1.0);
    if (centerClip.w <= 0.25) {
      out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
      return out;
    }
    let projNdcY = (24.0 * focalY) / centerClip.w;
    let minNdcY = 7.0 * invVp.y;
    let ndcHalfY = clamp(max(projNdcY, minNdcY), minNdcY, 0.14);
    let ndcHalfX = ndcHalfY / aspect;
    let clipXY = centerClip.xy + vec2<f32>(local0.x * ndcHalfX, local0.y * ndcHalfY) * centerClip.w;

    let beaconPulse = mix(1.0, 0.88 + 0.12 * sin((animTime * 0.26 + phase01) * ST_TWO_PI), motionScale);
    let anchorCol = clamp(
      vec3<f32>(1.0, 0.72, 0.34) * (fadeAlpha * visGain * 1.05 * beaconPulse),
      vec3<f32>(0.0),
      vec3<f32>(64.0),
    );
    out.clipPos = vec4<f32>(clipXY, centerClip.z, centerClip.w);
    out.uv = stvec2(stf16(local0.x), stf16(local0.y));
    out.color = stvec3(stf16(anchorCol.x), stf16(anchorCol.y), stf16(anchorCol.z));
    out.aux = vec4<f32>(1.0, isAxisHub, phase01, beaconPulse);
    return out;
  }

  // Part 2: 4 ascending/descending cargo climber light-pods gliding smoothly along the tether.
  let podIdx = local0.w;
  let ascending = podIdx < 1.5;
  let dirSign = select(-1.0, 1.0, ascending);
  let baseSlot = fract(phase01 + podIdx * 0.25 + select(0.13, 0.0, ascending));
  let vPod = 0.05 + 0.90 * fract(baseSlot + dirSign * animTime * motionScale * 0.018 * speedScale);
  let pPod = cylinderCamRelPos(ds, du, baseH + vPod * spanH, camH, R);
  let centerClip = frame.viewProj * vec4<f32>(pPod, 1.0);
  if (centerClip.w <= 0.25) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let projNdcY = (18.0 * focalY) / centerClip.w;
  let minNdcY = 7.6 * invVp.y;
  let ndcHalfY = clamp(max(projNdcY, minNdcY), minNdcY, 0.12);
  let ndcHalfX = ndcHalfY / aspect;
  let clipXY = centerClip.xy + vec2<f32>(local0.x * ndcHalfX, local0.y * ndcHalfY) * centerClip.w;

  let podPulse = mix(1.0, 0.85 + 0.15 * sin((animTime * 0.28 + baseSlot) * ST_TWO_PI), motionScale);
  let podTint = select(vec3<f32>(1.0, 0.64, 0.28), vec3<f32>(0.58, 0.94, 1.0), ascending);
  let podCol = clamp(podTint * (fadeAlpha * podBright * podPulse), vec3<f32>(0.0), vec3<f32>(64.0));
  out.clipPos = vec4<f32>(clipXY, centerClip.z, centerClip.w);
  out.uv = stvec2(stf16(local0.x), stf16(local0.y));
  out.color = stvec3(stf16(podCol.x), stf16(podCol.y), stf16(podCol.z));
  out.aux = vec4<f32>(2.0, isAxisHub, vPod, podPulse);
  return out;
}

@fragment
fn fsSpaceTether(in: VOut) -> @location(0) vec4<f32> {
  let partId = in.aux.x;
  let maxHdr = st.config1.z;
  var rgb = vec3<f32>(0.0);

  if (partId < 0.5) {
    // Luminous twin-rail carbon-nanotube orbital elevator ribbon.
    let side = abs(f32(in.uv.x));
    let v = f32(in.uv.y);
    let isAxisHub = in.aux.y;
    let pulseWave = in.aux.w;

    let spineCore = exp(-side * side * 14.0);
    let edgeSoft = max(0.0, 1.0 - side);
    let halo = edgeSoft * edgeSoft * 0.34;
    let baseFade = smoothstep(0.0, 0.014, v);
    let topEnv = select(1.0 - smoothstep(0.72, 1.0, v), 1.0, isAxisHub > 0.5);
    let hubFlare = select(0.0, smoothstep(0.90, 1.0, v) * 0.85, isAxisHub > 0.5);
    let lum = (spineCore * 0.95 + halo + hubFlare * edgeSoft) * baseFade * topEnv * pulseWave;

    let coreTint = mix(in.color, stvec3(stf16(0.95), stf16(0.98), stf16(1.0)), stf16(spineCore * 0.45));
    rgb = vec3<f32>(coreTint) * lum;
  } else {
    let qx = f32(in.uv.x);
    let qy = f32(in.uv.y);
    let r2 = qx * qx + qy * qy;
    if (r2 < 1.0) {
      let edge = 1.0 - r2;
      if (partId < 1.5) {
        // Warm highland anchor docking station flare + horizontal landing bar.
        let core = exp(-r2 * 11.5);
        let halo = edge * edge * edge * 0.40;
        let bar = exp(-qy * qy * 28.0 - qx * qx * 3.2) * 0.42;
        rgb = vec3<f32>(in.color) * (core + halo + bar);
      } else {
        // Climbing cargo light-pod incandescent core + subtle vertical thruster plume.
        let core = exp(-r2 * 14.0);
        let halo = edge * edge * 0.36;
        let plume = exp(-qx * qx * 24.0 - qy * qy * 3.8) * 0.35;
        rgb = vec3<f32>(in.color) * (core + halo + plume);
      }
    }
  }

  return vec4<f32>(clampSpaceTetherHdr(rgb, maxHdr), 0.0);
}
