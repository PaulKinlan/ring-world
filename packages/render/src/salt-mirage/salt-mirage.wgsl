// Sunlit salar & desert inferior heat-mirage sky-reflection pools shader
// (`?flags=salt-mirage`, unused order 381 = PASS_ORDER.clouds + 71).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending,
// depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal', exact cylinderCamRelPos,
// algebraic shimmering convective refraction ripples + authentic receding-distance evaporation
// (< 45 m -> 0), zero power calls, zero fragment derivatives, strict smoothstep(lo < hi),
// WCAG-calm HDR cap (<= 0.30), and exact 0-px reducedMotion freeze.

struct SaltMirageUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunHeatGain (0..1), z: skyLight (0..1), w: hdrCap (0.30)
  params: vec4<f32>,
  // rgb: silvery-white horizon sky reflection highlight, w: reserved
  silverSkyColor: vec4<f32>,
  // rgb: azure-cyan inferior sky mirror reflection tint, w: reserved
  azureSkyColor: vec4<f32>,
  // xyz: unit local sunDir, w: reserved
  sunDir: vec4<f32>,
};

struct SaltMirageInstance {
  // x: ds, y: du, z: mirageZ, w: intensity
  posAndIntensity: vec4<f32>,
  // x: halfSpanS, y: halfSpanU, z: cosYaw, w: sinYaw
  spanAndRot: vec4<f32>,
  // x: phase01, y: nearEvapM (45), z: farFadeM (680), w: reserved
  phaseAndRange: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: local u (-1..+1), y: local v (-1..+1), z: intensity * recedingEnv * grazingGain, w: phase01
  @location(0) uvFadePhase: smvec4,
  // x: sunGlintGain, y: distM * 0.002, zw: reserved
  @location(1) glintInfo: smvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sm: SaltMirageUniforms;
@group(0) @binding(2) var<storage, read> pools: array<SaltMirageInstance>;

const SM_TAU: f32 = 6.28318530718;
const SM_HDR_CAP: f32 = 0.30;

fn clampSaltMirageHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> safeCap,
  // and scales high luminance uniformly to preserve silvery-azure mirage hue.
  let safeCap = select(SM_HDR_CAP, clamp(cap, 0.0, SM_HDR_CAP), (cap >= 0.0) & (cap <= 1e20));
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let safeRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(safeCap), rgb > vec3<f32>(1e20)),
    rgb,
    ok,
  );
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= safeCap) {
    return safeRgb;
  }
  return safeRgb * (safeCap / max(peak, 1e-5));
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let inst = pools[iid];
  let ds0 = inst.posAndIntensity.x;
  let du0 = inst.posAndIntensity.y;
  let mirageZ = inst.posAndIntensity.z;
  let intensity = inst.posAndIntensity.w;

  let halfSpanS = inst.spanAndRot.x;
  let halfSpanU = inst.spanAndRot.y;
  let cosYaw = inst.spanAndRot.z;
  let sinYaw = inst.spanAndRot.w;

  let phase01 = inst.phaseAndRange.x;
  let nearEvapM = inst.phaseAndRange.y;
  let farFadeM = inst.phaseAndRange.z;

  var u = -1.0;
  var v = -1.0;
  if (vid == 1u) {
    u = 1.0;
    v = -1.0;
  } else if (vid == 2u) {
    u = 1.0;
    v = 1.0;
  } else if (vid == 3u) {
    u = -1.0;
    v = -1.0;
  } else if (vid == 4u) {
    u = 1.0;
    v = 1.0;
  } else if (vid == 5u) {
    u = -1.0;
    v = 1.0;
  }

  let lx = u * halfSpanS;
  let ly = v * halfSpanU;
  let ds = ds0 + lx * cosYaw - ly * sinYaw;
  let du = du0 + lx * sinYaw + ly * cosYaw;

  let rel = cylinderCamRelPos(ds, du, mirageZ, frame.cameraRing.z, frame.ring.x);
  let distM = length(rel);

  // Authentic receding inferior mirage envelope: strictly evaporates < 45 m, peaks 95..520 m, fades out by 680 m.
  let nearRecede = smoothstep(nearEvapM, nearEvapM + 50.0, distM);
  let farFade = 1.0 - smoothstep(farFadeM - 160.0, farFadeM, distM);
  let viewDir = rel / max(1.0, distM);
  // Inferior refraction is strongest at grazing angles across the superheated ground (small |viewDir.z|).
  let grazing = 1.0 - smoothstep(0.18, 0.72, abs(viewDir.z));
  let envGain = intensity * nearRecede * farFade * (0.35 + 0.65 * grazing);

  var out: VOut;
  // Per-instance cull only (identical across all 6 quad vertices so no triangle is ever sheared).
  if (!(intensity > 0.01) || !(intensity <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvFadePhase = smvec4(smf16(0.0), smf16(0.0), smf16(0.0), smf16(0.0));
    out.glintInfo = smvec4(smf16(0.0), smf16(0.0), smf16(0.0), smf16(0.0));
    return out;
  }

  let sunDot = max(0.0, dot(viewDir, sm.sunDir.xyz));
  let heatGain = clamp(sm.params.y, 0.0, 1.0);
  let sunGlint = heatGain * (0.25 + 0.75 * sunDot * sunDot);

  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.uvFadePhase = smvec4(
    smf16(u),
    smf16(v),
    smf16(clamp(envGain, 0.0, 64.0)),
    smf16(clamp(phase01, 0.0, 1.0)),
  );
  out.glintInfo = smvec4(
    smf16(clamp(sunGlint, 0.0, 2.0)),
    smf16(clamp(distM * 0.002, 0.0, 64.0)),
    smf16(0.0),
    smf16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvFadePhase.x);
  let v = f32(in.uvFadePhase.y);
  let envGain = f32(in.uvFadePhase.z);
  let phase01 = f32(in.uvFadePhase.w);
  let sunGlint = f32(in.glintInfo.x);

  // Soft elliptical mirage pool silhouette (zero sharp quad corners).
  let r2 = u * u + v * v;
  let poolMask = 1.0 - smoothstep(0.24, 0.96, r2);
  let env = poolMask * envGain;
  if (env <= 0.01) {
    return vec4<f32>(0.0);
  }

  let phase = phase01 * SM_TAU;
  let t = sm.params.x;
  // Convective heat-haze shimmer waves (strictly frozen when animTimeS == 0 under reducedMotion).
  let shimmerT = t * 1.85;
  let rippleA = 0.5 + 0.5 * sin(u * 6.5 + v * 11.0 - shimmerT + phase);
  let rippleB = 0.5 + 0.5 * cos(v * 8.2 - u * 5.4 + shimmerT * 0.78 - phase * 1.3);
  let heatWave = smoothstep(0.18, 0.92, rippleA * 0.55 + rippleB * 0.45);
  let mirrorSheen = clamp((0.46 + 0.54 * heatWave) * env, 0.0, 1.0);
  if (mirrorSheen <= 0.015) {
    return vec4<f32>(0.0);
  }

  let alpha = clamp(mirrorSheen * 0.76, 0.0, 0.80);
  let skyLight = clamp(sm.params.z, 0.0, 1.0);
  let skyGain = smf16(0.32 + 0.68 * skyLight);
  let azureOk = (sm.azureSkyColor.xyz >= vec3<f32>(0.0)) & (sm.azureSkyColor.xyz <= vec3<f32>(1e20));
  let silverOk =
    (sm.silverSkyColor.xyz >= vec3<f32>(0.0)) & (sm.silverSkyColor.xyz <= vec3<f32>(1e20));
  let safeAzure = select(
    vec3<f32>(0.16, 0.32, 0.46),
    clamp(sm.azureSkyColor.xyz, vec3<f32>(0.0), vec3<f32>(16.0)),
    azureOk,
  );
  let safeSilver = select(
    vec3<f32>(0.36, 0.42, 0.48),
    clamp(sm.silverSkyColor.xyz, vec3<f32>(0.0), vec3<f32>(16.0)),
    silverOk,
  );
  let azureBase = smvec3(safeAzure) * skyGain;
  let silverTop = smvec3(safeSilver) * skyGain;

  let sheenMix = smf16(clamp(heatWave * 0.55 + sunGlint * 0.45, 0.0, 1.0));
  let rgb = mix(azureBase, silverTop, sheenMix);

  // Premultiplied alpha with WCAG-calm hue-preserving HDR clamp (<= 0.30).
  let premul = clampSaltMirageHdr(vec3<f32>(rgb) * alpha, sm.params.w);
  return vec4<f32>(premul, alpha);
}
