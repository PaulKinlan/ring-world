// Wind-swept forest blossom petals & golden leaf drift (`?flags=blossom-drift`, order 319).
// Single instanced draw call (`draw(6, visible)`) of 3D-tumbling camera-facing petal/leaf quads
// spiralling along the Coriolis/spinward breeze at 1..26 m AGL using exact `CYLINDER_MATH_WGSL`
// (`cylinderCamRelPos`). Premultiplied alpha blending, reversed-Z `depthCompare: 'greater-equal'`
// (`depthWriteEnabled: false`), `shader-f16` + `f32`, zero exponential power calls, zero fragment
// derivatives, all `smoothstep(lo < hi)`, exact `0`-px `reducedMotion` freeze.

struct BlossomParams {
  // x: animTimeS (frozen when reducedMotion), y: motionScale (0 or 1), z: daylight [0, 1], w: unused
  timing: vec4<f32>,
  // xyz: sunlit radiance tint (linear), w: unused
  lighting: vec4<f32>,
}

struct BlossomInstance {
  // x: relS_m, y: relU_m, z: groundH_m, w: baseAgl_m
  posAgl: vec4<f32>,
  // x: fallSpeedMps, y: driftSpeedMps, z: tumbleHz, w: phaseRad
  motion: vec4<f32>,
  // x: kind (0=sakura petal, 1=golden leaf), y: hueSeed, z: sizeM, w: aspect
  style: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> bdParams: BlossomParams;
@group(0) @binding(2) var<storage, read> bdInstances: array<BlossomInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: bdvec2,
  // x: kind, y: hueSeed, z: sunGlint, w: visFade
  @location(1) traits: bdvec4,
}

@vertex
fn vsBlossomDrift(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = bdInstances[iid];
  let kind = inst.style.x;
  let hueSeed = inst.style.y;
  let baseSize = inst.style.z;
  let aspect = inst.style.w;

  // Frozen cleanly at `BLOSSOM_DRIFT_FROZEN_TIME_S` when `reducedMotion` is active.
  let t = select(19.75, bdParams.timing.x, bdParams.timing.y > 0.5);
  let fallSpeed = inst.motion.x;
  let driftSpeed = inst.motion.y;
  let tumbleHz = inst.motion.z;
  let phase = inst.motion.w;

  // Seamless cyclic descent through [1.0 m, 26.0 m] AGL with smooth top/bottom fade.
  let spanM = 25.0;
  let uFall = fract((26.0 - inst.posAgl.w + t * fallSpeed) / spanM);
  let agl = 26.0 - uFall * spanM;
  let lifeFade = smoothstep(0.0, 0.12, uFall) * (1.0 - smoothstep(0.88, 1.0, uFall));

  // Spinward Coriolis breeze drift bounded smoothly inside local woodland corridor with flutter swirl.
  let breezePhase = t * (0.22 + 0.06 * driftSpeed) + phase;
  let ds = inst.posAgl.x + (uFall - 0.5) * driftSpeed * 3.8 + sin(breezePhase * 1.9) * 1.6;
  let du = inst.posAgl.y + cos(breezePhase * 1.4 + phase) * 2.1 + sin(t * 2.2 + phase) * 0.45;
  let worldH = inst.posAgl.z + agl;

  let centerCamRel = cylinderCamRelPos(ds, du, worldH, frame.cameraRing.z, frame.ring.x);
  let dist = length(centerCamRel);
  let nearFade = smoothstep(0.7, 2.4, dist);
  let farFade = 1.0 - smoothstep(64.0, 90.0, dist);
  let vis = lifeFade * nearFade * farFade;

  // Camera right & up extracted directly from rows 0 & 1 of `frame.viewProj`.
  let vp = frame.viewProj;
  let rawRight = vec3<f32>(vp[0][0], vp[1][0], vp[2][0]);
  let rawUp = vec3<f32>(vp[0][1], vp[1][1], vp[2][1]);
  let camRight = rawRight / max(1e-5, length(rawRight));
  let camUp = rawUp / max(1e-5, length(rawUp));

  // 3D tumbling roll + foreshortening + sunlit glint when face aligns toward sky/sun.
  let tumbleAngle = t * tumbleHz * 6.2831853 + phase;
  let flipCos = cos(tumbleAngle);
  let tiltScale = 0.30 + 0.70 * abs(flipCos);
  let spinAngle = t * tumbleHz * 2.4 + phase * 1.7;
  let cs = cos(spinAngle);
  let ss = sin(spinAngle);
  let axisR = camRight * cs + camUp * ss;
  let axisU = -camRight * ss + camUp * cs;
  let sunGlint = smoothstep(0.62, 0.98, abs(flipCos));

  let minAngularRadius = dist * 0.0044;
  let sizeM = max(baseSize, min(baseSize * 2.5, minAngularRadius));

  var quadUv = vec2<f32>(0.0, 0.0);
  if (vid == 0u) {
    quadUv = vec2<f32>(-1.0, -1.0);
  } else if (vid == 1u) {
    quadUv = vec2<f32>(1.0, -1.0);
  } else if (vid == 2u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else if (vid == 3u) {
    quadUv = vec2<f32>(-1.0, -1.0);
  } else if (vid == 4u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else {
    quadUv = vec2<f32>(-1.0, 1.0);
  }

  let worldPos = centerCamRel +
    (axisR * (quadUv.x * aspect) + axisU * (quadUv.y * tiltScale)) * sizeM;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = bdvec2(quadUv);
  out.traits = bdvec4(vec4<f32>(kind, hueSeed, sunGlint, vis));
  return out;
}

@fragment
fn fsBlossomDrift(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let traits = vec4<f32>(in.traits);
  let kind = traits.x;
  let hueSeed = traits.y;
  let sunGlint = traits.z;
  let vis = traits.w;

  if (vis <= 0.005) {
    discard;
  }

  let daylight = bdParams.timing.z;
  let sunTint = bdParams.lighting.xyz;
  let lightLevel = 0.24 + 0.76 * daylight;

  if (kind < 0.5) {
    // Delicate notched sakura blossom petal: soft heart-oval silhouette with subtle apical notch.
    let ax = abs(uv.x);
    let y = uv.y;
    let notch = smoothstep(0.0, 0.35, y - 0.58) * (1.0 - smoothstep(0.0, 0.28, ax)) * 0.42;
    let px = ax * 1.12;
    let py = (y + notch) * 1.04;
    let r2 = px * px + py * py;
    if (r2 >= 1.0) {
      discard;
    }

    let edge = 1.0 - smoothstep(0.58, 0.98, r2);
    // Pearlescent blush-white base -> soft sakura rose-pink heart (R > B, warm delicate palette).
    let blushWhite = vec3<f32>(1.0, 0.90, 0.92);
    let sakuraPink = vec3<f32>(0.98, 0.66, 0.74);
    let rosePetal = vec3<f32>(0.94, 0.54, 0.64);
    let baseCol = mix(mix(blushWhite, sakuraPink, hueSeed), rosePetal, smoothstep(-0.6, 0.6, -y) * 0.38);
    let litCol = baseCol * sunTint * lightLevel * (1.0 + 0.28 * sunGlint * daylight);
    let alpha = clamp(edge * vis * 0.90, 0.0, 0.92);
    return vec4<f32>(litCol * alpha, alpha);
  }

  // Sunlit golden woodland leaf flake: pointed oval silhouette with delicate central midrib vein.
  let ax = abs(uv.x);
  let y = uv.y;
  let taper = 1.0 - 0.62 * abs(y);
  let lx = ax / max(0.18, taper);
  let r2 = lx * lx + y * y;
  if (r2 >= 1.0) {
    discard;
  }

  let edge = 1.0 - smoothstep(0.55, 0.98, r2);
  let vein = 1.0 - smoothstep(0.03, 0.14, ax);
  let honeyGold = vec3<f32>(0.98, 0.78, 0.24);
  let amberLeaf = vec3<f32>(0.92, 0.58, 0.18);
  let copperLeaf = vec3<f32>(0.82, 0.40, 0.14);
  let baseLeaf = select(
    mix(amberLeaf, copperLeaf, clamp((hueSeed - 0.55) * 2.2, 0.0, 1.0)),
    mix(honeyGold, amberLeaf, clamp(hueSeed * 1.8, 0.0, 1.0)),
    hueSeed < 0.55,
  );
  let veinHighlight = mix(baseLeaf, vec3<f32>(1.0, 0.90, 0.50), vein * 0.28);
  let litLeaf = veinHighlight * sunTint * lightLevel * (1.0 + 0.32 * sunGlint * daylight);
  let alpha = clamp(edge * vis * 0.92, 0.0, 0.94);
  return vec4<f32>(litLeaf * alpha, alpha);
}
