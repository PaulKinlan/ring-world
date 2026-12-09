// Procedural 3D Mach vapor condensation cone + glowing afterburner shock-diamond rings
// (`?flags=craft-sonic-cone`, order 347, Refs #736).
// Prepended with `scf16`/`scvec*` aliases + `FRAME_UNIFORMS_WGSL` + `CYLINDER_MATH_WGSL` in pass.ts.
// Pure algebraic shading, strictly ascending smoothstep bounds, additive premultiplied HDR output
// matching pipeline blend state (one / one).

const SC_TWO_PI: f32 = 6.283185307179586;
const SC_PULSE_HZ: f32 = 0.22; // <= 0.25 Hz WCAG-safe gentle plasma modulation

struct SonicConeUniforms {
  // x: ds, y: du, z: h, w: craftScaleM
  anchor: vec4<f32>,
  // xyz: unit forward heading, w: coneLengthM
  fwd: vec4<f32>,
  // xyz: unit lateral right, w: tanAlpha
  right: vec4<f32>,
  // xyz: unit local up, w: sinAlpha
  up: vec4<f32>,
  // x: cosAlpha, y: vaporIntensity, z: diamondIntensity, w: boostIntensity
  mach: vec4<f32>,
  // x: animTime (0 when reducedMotion), y: motionScale (0 or 1), z: tierId (2=flycycle, 3=ship), w: airDensity
  anim: vec4<f32>,
  // rgb: star tint, w: nozzleRadiusM
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sc: SonicConeUniforms;

struct VIn {
  // x: axialPos (0 apex .. -1 aft), y: cosTheta, z: sinTheta, w: radialProfile
  @location(0) geom: vec4<f32>,
  // x: phiRad, y: vAxial (0..1), z: partId (0=outer cone, 1=inner core, 2=shock diamond), w: subIdx
  @location(1) attrs: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) viewDotN: scf16,
  @location(1) uvPhi: vec2<f32>,
  @location(2) @interpolate(flat) partMeta: scvec2,
};

@vertex
fn vsSonicCone(v: VIn) -> VOut {
  var out: VOut;
  let partId = v.attrs.z;
  let subIdx = v.attrs.w;
  let isDiamond = partId > 1.5;

  // Clip inactive geometry sub-parts (e.g., vapor-only or diamond-only frames) prior to rasterization.
  if ((isDiamond && sc.mach.z <= 0.005) || (!isDiamond && sc.mach.y <= 0.005)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let axialPos = v.geom.x;
  let cosT = v.geom.y;
  let sinT = v.geom.z;
  let radialProfile = v.geom.w;
  let coneLen = max(sc.fwd.w, 1.0);
  let tanAlpha = clamp(sc.right.w, 0.15, 2.0);
  let sinAlpha = clamp(sc.up.w, 0.20, 0.85);
  let cosAlpha = clamp(sc.mach.x, 0.50, 0.98);
  let nozzleR = max(sc.tint.w, 0.25);

  // Keep cone skirt radius physically tied to tan(alpha) * coneLengthM; shock diamonds sit on exhaust axis.
  var radiusM: f32 = radialProfile * coneLen * tanAlpha * 0.72;
  var axialM: f32 = axialPos * coneLen;
  if (isDiamond) {
    let pulseScale = 1.0 + 0.08 * sc.anim.y * sin(sc.anim.x * (SC_TWO_PI * SC_PULSE_HZ) - subIdx * 1.4);
    radiusM = radialProfile * nozzleR * pulseScale;
    axialM = axialPos * (coneLen * 0.68);
  }

  let radialDir = sc.right.xyz * cosT + sc.up.xyz * sinT;
  let localOffset = sc.fwd.xyz * axialM + radialDir * radiusM;

  // Analytically compute outward surface normal in craft-local tangent frame.
  var localN: vec3<f32>;
  if (isDiamond) {
    let bevel = (0.5 - v.attrs.y) * 1.35;
    let rawN = sc.fwd.xyz * bevel + radialDir;
    localN = rawN * inverseSqrt(max(dot(rawN, rawN), 1e-8));
  } else {
    localN = sc.fwd.xyz * sinAlpha + radialDir * cosAlpha;
  }

  // Place craft anchor via cancellation-free cylinder math, then rotate local offset & normal by arc ds / R.
  let ds = sc.anchor.x;
  let du = sc.anchor.y;
  let h = sc.anchor.z;
  let radiusRing = max(frame.ring.x, 1000.0);
  let camH = frame.cameraRing.z;
  let anchorCamRel = cylinderCamRelPos(ds, du, h, camH, radiusRing);
  let worldOffset = cylinderRotateNormal(localOffset, ds, radiusRing);
  let worldPos = anchorCamRel + worldOffset;
  let worldN = cylinderRotateNormal(localN, ds, radiusRing);

  let viewLenSq = max(dot(worldPos, worldPos), 1e-6);
  let toCam = -worldPos * inverseSqrt(viewLenSq);
  let absDot = clamp(abs(dot(worldN, toCam)), 0.0, 1.0);

  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.viewDotN = scf16(absDot);
  out.uvPhi = vec2<f32>(v.attrs.x, v.attrs.y);
  out.partMeta = scvec2(scf16(partId), scf16(subIdx));
  return out;
}

@fragment
fn fsSonicCone(in: VOut) -> @location(0) vec4<f32> {
  let phi = in.uvPhi.x;
  let vAxial = clamp(in.uvPhi.y, 0.0, 1.0);
  let partId = f32(in.partMeta.x);
  let subIdx = f32(in.partMeta.y);

  let animTime = sc.anim.x;
  let motion = sc.anim.y;
  let isShip = sc.anim.z > 2.5;
  let boost = sc.mach.w;
  let viewDot = clamp(f32(in.viewDotN), 0.0, 1.0);
  let fresnelBase = scf16(1.0 - viewDot);
  let fresnelSq = fresnelBase * fresnelBase;

  if (partId > 1.5) {
    // Glowing afterburner shock-diamond rings along engine exhaust.
    let dIntensity = sc.mach.z;
    if (dIntensity <= 0.005) {
      return vec4<f32>(0.0);
    }
    // Sharp axial diamond core centered at v = 0.50.
    let axialCore = smoothstep(0.0, 0.45, vAxial) * (1.0 - smoothstep(0.55, 1.0, vAxial));
    let ridge = scf16(axialCore * axialCore);
    let rimBoost = scf16(0.55) + scf16(0.45) * (scf16(1.0) - fresnelSq * scf16(0.45));
    let pulse = scf16(1.0 + 0.14 * motion * sin(animTime * (SC_TWO_PI * SC_PULSE_HZ) - subIdx * 1.65));
    let ringFalloff = scf16(max(1.0 - subIdx * 0.24, 0.35));

    // Flycycle: cyan-gold plasma diamonds; Ship: hot blue-white to amber-violet Mach afterburner.
    let coreCol = select(
      scvec3(0.46, 0.96, 1.00),
      scvec3(0.84, 0.94, 1.00),
      isShip,
    );
    let edgeCol = select(
      scvec3(1.00, 0.80, 0.34),
      scvec3(1.00, 0.62, 0.26),
      isShip,
    );
    let diamondCol = mix(edgeCol, coreCol, ridge);
    let energy = scf16(dIntensity) * ridge * rimBoost * pulse * ringFalloff * scf16(1.65);
    return vec4<f32>(vec3<f32>(diamondCol * energy), 0.0);
  }

  // Outer (partId == 0) & inner (partId == 1) Prandtl-Glauert Mach vapor condensation cones.
  let vIntensity = sc.mach.y;
  if (vIntensity <= 0.005) {
    return vec4<f32>(0.0);
  }

  let isInner = partId > 0.5;
  let vAxF16 = scf16(vAxial);
  // Crisp leading condensation collar softening cleanly to zero at nose apex and trailing edge.
  let leadIn = smoothstep(scf16(0.0), scf16(0.14), vAxF16);
  let trailOut = scf16(1.0) - smoothstep(scf16(0.32), scf16(1.0), vAxF16);
  let collarPeak =
    smoothstep(scf16(0.02), scf16(0.18), vAxF16) * (scf16(1.0) - smoothstep(scf16(0.18), scf16(0.56), vAxF16));

  // Subtle Prandtl-Glauert helical vapor swirl (frozen bit-exact when motion == 0).
  let swirlPhase1 = phi * 5.0 - vAxial * 8.5 - animTime * 4.2 * motion;
  let swirlPhase2 = phi * 3.0 + vAxial * 5.5 - animTime * 2.8 * motion;
  let swirlRaw = scf16(0.5) + scf16(0.32) * scf16(sin(swirlPhase1)) + scf16(0.18) * scf16(cos(swirlPhase2));
  let swirl = scf16(0.68) + scf16(0.32) * clamp(swirlRaw, scf16(0.0), scf16(1.0));

  // Grazing Fresnel rim glow makes the shock cone silhouette pop while keeping center translucent.
  let rimWeight = select(scf16(0.18) + scf16(0.92) * fresnelSq, scf16(0.28) + scf16(0.72) * fresnelBase, isInner);
  let envelope = leadIn * trailOut * (scf16(0.62) + scf16(0.78) * collarPeak);
  let layerGain = select(scf16(0.68), scf16(0.46), isInner);

  let starTint = scvec3(sc.tint.rgb);
  let vaporBase = scvec3(0.84, 0.94, 1.00) * mix(scvec3(1.0), starTint, scf16(0.32));
  let ionCol = select(
    scvec3(0.36, 0.92, 1.00),
    scvec3(0.54, 0.76, 1.00),
    isShip,
  );
  let hotLip = scvec3(1.00, 0.86, 0.52);
  let boostMix = scf16(clamp(boost * 0.55, 0.0, 0.75));
  let lipMix = clamp(collarPeak * scf16(boost) * scf16(0.50), scf16(0.0), scf16(0.65));
  let rgb = mix(mix(vaporBase, ionCol, boostMix), hotLip, lipMix);

  let energy = scf16(vIntensity) * envelope * rimWeight * swirl * layerGain;
  return vec4<f32>(vec3<f32>(rgb * energy), 0.0);
}
