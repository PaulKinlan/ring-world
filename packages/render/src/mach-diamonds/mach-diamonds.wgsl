// No Man's Sky Supersonic Shock-Diamond Afterburner Plumes (`?flags=mach-diamonds`,
// order 395 = PASS_ORDER.clouds + 85).
// Composed with conditional `f16`/`f32` aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL.
// Single instanced draw (`draw(12, visible)`: full Prandtl-Meyer shock train + hot nozzle
// Mach collar), premultiplied alpha (`one`, `one-minus-src-alpha`), `depthWriteEnabled: false`,
// reversed-Z `depthCompare: 'greater-equal'`, NaN-safe cylindrical vector normalization, zero
// power calls, zero fragment derivatives, strict `smoothstep(lo < hi)`, WCAG HDR cap (<= 0.68),
// WCAG flicker <= 0.26 Hz, and exact 0-px `reducedMotion` freeze.

struct MachDiamondsUniforms {
  // x: animTimeS, y: hdrCap (<= 0.68), z: densityScale, w: skyLight
  params: vec4<f32>,
  // rgb: luminous hot shock-diamond focal core
  coreColor: vec4<f32>,
  // rgb: cerulean supersonic ion sheath
  outerCyan: vec4<f32>,
  // rgb: violet-plasma afterburner outer sheath
  outerViolet: vec4<f32>,
};

struct MachDiamondPlume {
  // x: ds0, y: du0, z: baseH, w: plumeLenM
  anchorAndLen: vec4<f32>,
  // x: dirS, y: dirU, z: dirH, w: nozzleRadiusM
  dirAndShape: vec4<f32>,
  // x: diamondNodes * 0.125, y: craftHue, z: phase01, w: distFade
  phaseAndFade: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (0 = thruster nozzle -> 1 = plume tail), y: v (-1..1 across cone),
  // z: isCollar (0 = plume cone, 1 = nozzle bloom collar), w: distFade
  @location(0) uvCollarFade: mdvec4,
  // x: diamondNodes * 0.125, y: craftHue, z: phase01, w: reserved
  @location(1) @interpolate(flat) diamondMeta: mdvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> mdU: MachDiamondsUniforms;
@group(0) @binding(2) var<storage, read> plumes: array<MachDiamondPlume>;

const MD_TAU: f32 = 6.28318530718;

fn mdSafeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 <= 1e-8) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let pl = plumes[iid];
  let subQuad = vid / 6u;
  let qid = vid % 6u;

  var u01 = 0.0;
  var vSign = -1.0;
  if (qid == 1u) {
    u01 = 0.0;
    vSign = 1.0;
  } else if (qid == 2u) {
    u01 = 1.0;
    vSign = -1.0;
  } else if (qid == 3u) {
    u01 = 1.0;
    vSign = -1.0;
  } else if (qid == 4u) {
    u01 = 0.0;
    vSign = 1.0;
  } else if (qid == 5u) {
    u01 = 1.0;
    vSign = 1.0;
  }

  let isCollar = subQuad >= 1u;
  let u = select(u01, u01 * 0.38, isCollar);

  let ds0 = pl.anchorAndLen.x;
  let du0 = pl.anchorAndLen.y;
  let baseH = pl.anchorAndLen.z;
  let plumeLenM = pl.anchorAndLen.w;

  let dirS = pl.dirAndShape.x;
  let dirU = pl.dirAndShape.y;
  let dirH = pl.dirAndShape.z;
  let nozzleRadiusM = pl.dirAndShape.w;

  let diamondNodes = pl.phaseAndFade.x * 8.0;

  let dsTail = ds0 - dirS * plumeLenM;
  let duTail = du0 - dirU * plumeLenM;
  let altTail = baseH - dirH * plumeLenM;

  let tailRel = cylinderCamRelPos(ds0, du0, baseH, frame.cameraRing.z, frame.ring.x);
  let endRel = cylinderCamRelPos(dsTail, duTail, altTail, frame.cameraRing.z, frame.ring.x);
  let plumeAxis = mdSafeNorm(endRel - tailRel, vec3<f32>(-1.0, 0.0, 0.0));

  let centerRel = mix(tailRel, endRel, u);
  let viewDir = mdSafeNorm(centerRel, vec3<f32>(1.0, 0.0, 0.0));

  var sideRaw = cross(plumeAxis, viewDir);
  if (dot(sideRaw, sideRaw) <= 1e-6) {
    sideRaw = cross(plumeAxis, vec3<f32>(0.0, 0.0, 1.0));
  }
  if (dot(sideRaw, sideRaw) <= 1e-6) {
    sideRaw = cross(plumeAxis, vec3<f32>(1.0, 0.0, 0.0));
  }
  let sideVec = mdSafeNorm(sideRaw, vec3<f32>(0.0, 1.0, 0.0));

  // Prandtl-Meyer expansion/compression cone breathing along the shock-diamond wavelength.
  let taper = mix(1.0, 0.34, u);
  let waveBreath = 1.0 + 0.16 * sin(u * diamondNodes * MD_TAU);
  let collarScale = select(1.0, 1.5 * (1.0 - smoothstep(0.16, 0.38, u)), isCollar);
  let halfWidthM = nozzleRadiusM * taper * waveBreath * collarScale;

  let worldRel = centerRel + sideVec * (vSign * halfWidthM);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRel, 1.0);
  out.uvCollarFade = mdvec4(
    mdf16(u),
    mdf16(vSign),
    mdf16(select(0.0, 1.0, isCollar)),
    mdf16(pl.phaseAndFade.w),
  );
  out.diamondMeta = mdvec4(
    mdf16(pl.phaseAndFade.x),
    mdf16(pl.phaseAndFade.y),
    mdf16(pl.phaseAndFade.z),
    mdf16(1.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvCollarFade.x);
  let v = f32(in.uvCollarFade.y);
  let isCollar = f32(in.uvCollarFade.z) > 0.5;
  let distFade = f32(in.uvCollarFade.w);

  if (distFade <= 0.004) {
    discard;
  }

  let diamondNodes = f32(in.diamondMeta.x) * 8.0;
  let craftHue = f32(in.diamondMeta.y);
  let phase01 = f32(in.diamondMeta.z);

  let r = abs(v);
  if (r >= 0.995) {
    discard;
  }

  let uRise = smoothstep(0.0, 0.04, u);
  let uEnd = select(0.98, 0.38, isCollar);
  let uFall = 1.0 - smoothstep(0.22, uEnd, u);
  let uEnv = uRise * uFall;
  if (uEnv <= 0.004) {
    discard;
  }

  let rInv = 1.0 - smoothstep(0.0, 1.0, r);
  let sheath = rInv * rInv;
  let needle = sheath * sheath;

  // Standing Prandtl-Meyer crossed X-shock lattice & glowing Mach focal diamonds.
  let cellTri = abs(fract(u * diamondNodes) * 2.0 - 1.0);
  let waveX = 1.0 - smoothstep(0.0, 0.28, abs(r - cellTri * 0.68));
  let diamondCore = (1.0 - smoothstep(0.0, 0.44, cellTri)) * (1.0 - smoothstep(0.0, 0.52, r));
  let nodeDecay = 1.0 - smoothstep(0.08, 0.95, u);

  // Subtle WCAG-safe engine pulse (<= 0.26 Hz; static when animTimeS frozen).
  let animTimeS = mdU.params.x;
  let pulse = 0.88 + 0.12 * sin((u * 1.6 - animTimeS * 0.26 + phase01) * MD_TAU);

  let nozzleBloom = (1.0 - smoothstep(0.0, 0.20, u)) * sheath;
  let diamondSignal = (diamondCore * 1.2 + waveX * 0.58) * nodeDecay;
  let rawSignal = select(
    sheath * 0.48 + needle * 0.45 + diamondSignal + nozzleBloom * 0.45,
    nozzleBloom * 0.92 + diamondCore * 0.85,
    isCollar,
  );

  let densityScale = mdU.params.z;
  let skyLight = mdU.params.w;
  let alphaRaw = distFade * uEnv * rawSignal * pulse * densityScale * mix(0.92, 0.72, skyLight);
  let hdrCap = mdU.params.y;
  let alpha = min(alphaRaw, hdrCap);
  if (alpha <= 0.004) {
    discard;
  }

  // Palette mix across cerulean ion, violet plasma, and amber-fusion exhausts.
  let amberTint = vec3<f32>(1.0, 0.54, 0.20);
  let ionMix = mix(mdU.outerCyan.rgb, mdU.outerViolet.rgb, smoothstep(0.0, 0.65, craftHue));
  let sheathRgb = mix(ionMix, amberTint, smoothstep(0.65, 1.0, craftHue));
  let coreMix = clamp(diamondCore * 0.9 + needle * 0.55 + nozzleBloom * 0.45, 0.0, 1.0);
  let rgb = mix(sheathRgb, mdU.coreColor.rgb, coreMix) * (0.9 + 0.5 * pulse);

  let premul = min(rgb * alpha, vec3<f32>(hdrCap));
  return vec4<f32>(premul, alpha);
}
