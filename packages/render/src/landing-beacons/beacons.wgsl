// Landing-zone ground pad chevron rings and sky-visible approach light pillars
// (`?flags=landing-beacons`, Refs #331, #1115). Prepended with FRAME_UNIFORMS_WGSL + `lb_f`/`lb_vec3` aliases in pass.ts.

override LB_HW_DEPTH: bool = false;
const BEACON_TWO_PI: f32 = 6.283185307179586;
const LANDING_BEACON_HDR_CAP: f32 = 2.0;

struct BeaconInstance {
  // xyz: camera-relative pad center (m), w: stateCode (0=clear, 1=steep, 2=locked)
  posState: vec4<f32>,
  // x: radiusM, y: slopeDeg, z: distM, w: reserved
  geom: vec4<f32>,
};

struct BeaconsUniforms {
  // xyz: camera right, w: timeS
  camRight: vec4<f32>,
  // xyz: camera up, w: reducedMotion (0 or 1)
  camUp: vec4<f32>,
  // x: pulseHz (<= 0.4), y: maxDistM, z: count, w: reserved
  cfg: vec4<f32>,
  spare: vec4<f32>,
  items: array<BeaconInstance, 16>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> beacons: BeaconsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct BeaconVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: lb_vec2,
  @location(1) @interpolate(flat, either) tintHdr: lb_vec3,
  @location(2) @interpolate(flat, either) isPillar: lb_f,
  @location(3) @interpolate(flat, either) alphaScale: lb_f,
  @location(4) @interpolate(flat, either) phase: lb_f,
};

fn safeBeaconNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 <= 1e-10) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn clampBeaconHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let clean = select(finite, vec3<f32>(LANDING_BEACON_HDR_CAP), rgb > vec3<f32>(1e20));
  let peak = max(clean.x, max(clean.y, clean.z));
  if (peak > LANDING_BEACON_HDR_CAP) {
    return clean * (LANDING_BEACON_HDR_CAP / peak);
  }
  return clean;
}

fn beaconQuadUv(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> BeaconVOut {
  var vres: BeaconVOut;
  vres.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  vres.uv = lb_vec2(lb_f(0.0));
  vres.tintHdr = lb_vec3(lb_f(0.0));
  vres.isPillar = lb_f(0.0);
  vres.alphaScale = lb_f(0.0);
  vres.phase = lb_f(0.0);

  let beaconIdx = iid >> 1u;
  if (beaconIdx >= 16u) {
    return vres;
  }
  let isPillar = (iid & 1u) != 0u;

  let inst = beacons.items[beaconIdx];
  let center = inst.posState.xyz;
  let stateCode = inst.posState.w;
  let padRadiusM = clamp(inst.geom.x, 4.0, 48.0);
  let distM = max(inst.geom.z, 0.5);
  let maxDistM = max(beacons.cfg.y, 1000.0);

  let distFade = 1.0 - smoothstep(maxDistM * 0.72, maxDistM, distM);
  if (distFade <= 0.002) {
    return vres;
  }

  let q = beaconQuadUv(vid);
  var worldPos: vec3<f32>;

  if (isPillar) {
    // Sky-visible vertical approach light column rising from pad center.
    let toCam = safeBeaconNorm3(-center, vec3<f32>(-1.0, 0.0, 0.0));
    let right = safeBeaconNorm3(vec3<f32>(-toCam.y, toCam.x, 0.0), beacons.camRight.xyz);
    let halfW = max(1.8, distM * 0.0025);
    let pillarH = clamp(padRadiusM * 5.0 + distM * 0.03, 35.0, 260.0);
    let yOff = (q.y * 0.5 + 0.5) * pillarH;
    worldPos = center + right * (q.x * halfW) + vec3<f32>(0.0, 0.0, yOff);
  } else {
    // Horizontal terrain-hugging landing ring slightly above ground (+0.35 m).
    let halfSize = max(padRadiusM, distM * 0.003);
    worldPos = center + vec3<f32>(q.x * halfSize, q.y * halfSize, 0.35);
  }

  let reduced = beacons.camUp.w > 0.5;
  let pulseHz = clamp(beacons.cfg.x, 0.0, 0.45);
  let rawPhase = select(beacons.camRight.w * pulseHz * BEACON_TWO_PI, 0.0, reduced);
  let phase = fract(rawPhase * (1.0 / BEACON_TWO_PI)) * BEACON_TWO_PI;

  var clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (LB_HW_DEPTH) {
    // Query depthTex dims in VS so Metal 3 schedules read-only Early-Z without stalling; match FS +0.00015 bias.
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      clip.z = -1.0;
    } else if (clip.w > 0.0) {
      clip.z = min(clip.z + 0.00015 * clip.w, clip.w);
    }
  }

  let isSteep = stateCode > 0.5 && stateCode < 1.5;
  let isLocked = stateCode >= 1.5;
  let clearRgb = vec3<f32>(0.20, 0.96, 0.65);
  let steepRgb = vec3<f32>(1.05, 0.65, 0.16);
  let lockedRgb = vec3<f32>(0.28, 0.95, 1.25);
  let tint = select(select(clearRgb, steepRgb, isSteep), lockedRgb, isLocked);
  let hdrScale = select(
    select(1.25, 1.65, isLocked),
    select(1.15, 1.55, isLocked),
    isPillar,
  );
  let baseAlpha = select(
    select(1.0, 0.82 + 0.18 * cos(phase), isLocked) * distFade,
    select(0.28, 0.52, isLocked) * distFade,
    isPillar,
  );

  let cappedTint = clamp(clampBeaconHdr(tint * hdrScale), vec3<f32>(0.0), vec3<f32>(64.0));
  let safeAlpha = clamp(select(0.0, baseAlpha, baseAlpha >= 0.0), 0.0, 64.0);

  vres.pos = clip;
  vres.uv = lb_vec2(q);
  vres.tintHdr = lb_vec3(cappedTint);
  vres.isPillar = select(lb_f(0.0), lb_f(1.0), isPillar);
  vres.alphaScale = lb_f(safeAlpha);
  vres.phase = lb_f(phase);
  return vres;
}

@fragment
fn fs(frag: BeaconVOut) -> @location(0) vec4<f32> {
  let alphaScaleH = frag.alphaScale;
  if (!(alphaScaleH > lb_f(0.002))) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z occlusion check against terrain depth buffer when hardware Early-Z is inactive.
  if (!LB_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x > 0 && dims.y > 0) {
      let px = clamp(vec2<i32>(frag.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (frag.pos.z + 0.00015 < sceneDepth) {
        return vec4<f32>(0.0);
      }
    }
  }

  var alphaH: lb_f = lb_f(0.0);
  if (frag.isPillar > lb_f(0.5)) {
    let y01 = frag.uv.y * lb_f(0.5) + lb_f(0.5);
    let coreX = lb_f(1.0) - smoothstep(lb_f(0.08), lb_f(0.72), abs(frag.uv.x));
    let vertFade = smoothstep(lb_f(0.0), lb_f(0.12), y01) * (lb_f(1.0) - smoothstep(lb_f(0.45), lb_f(1.0), y01));
    let chevronWave = lb_f(0.65) + lb_f(0.35) * cos(y01 * lb_f(18.0) + frag.phase);
    alphaH = clamp(coreX * vertFade * chevronWave * alphaScaleH, lb_f(0.0), lb_f(0.78));
  } else {
    let r = length(frag.uv);
    if (!(r <= lb_f(1.0))) {
      return vec4<f32>(0.0);
    }
    let outerRing =
      (lb_f(1.0) - smoothstep(lb_f(0.90), lb_f(0.97), r)) * smoothstep(lb_f(0.74), lb_f(0.80), r);
    let ax = abs(frag.uv.x);
    let ay = abs(frag.uv.y);
    let innerCross =
      (lb_f(1.0) - smoothstep(lb_f(0.05), lb_f(0.10), ax)) *
        (lb_f(1.0) - smoothstep(lb_f(0.32), lb_f(0.42), ay)) +
      (lb_f(1.0) - smoothstep(lb_f(0.05), lb_f(0.10), ay)) *
        (lb_f(1.0) - smoothstep(lb_f(0.32), lb_f(0.42), ax));
    alphaH = clamp(
      (outerRing * lb_f(0.88) + min(innerCross, lb_f(1.0)) * lb_f(0.48)) * alphaScaleH,
      lb_f(0.0),
      lb_f(0.92),
    );
  }

  if (!(alphaH > lb_f(0.002))) {
    return vec4<f32>(0.0);
  }
  let outRgb = clampBeaconHdr(vec3<f32>(frag.tintHdr * alphaH));
  return vec4<f32>(outRgb, f32(alphaH));
}
