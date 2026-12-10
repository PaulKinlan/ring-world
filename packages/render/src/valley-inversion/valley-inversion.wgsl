// Dawn & dusk mountain-valley radiation fog sea shader
// (`?flags=valley-inversion`, unused order 378 = PASS_ORDER.clouds + 68).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending,
// depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal' (letting surrounding
// mountain peaks & karst spires rise cleanly above the mist sea), exact cylinderCamRelPos,
// algebraic drifting horizontal radiation fog strata + backlit golden Henyey-Greenstein Mie glow,
// zero power calls, zero fragment derivatives, strict smoothstep(lo < hi), WCAG-calm HDR cap
// (<= 0.32), and exact 0-px reducedMotion freeze.

struct ValleyInversionUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunIntensity (0..1), z: skyLight (0..1), w: hdrCap (0.32)
  params: vec4<f32>,
  // rgb: golden-hour sunlit radiation fog glow, w: reserved
  goldColor: vec4<f32>,
  // rgb: cool silver-blue twilight valley mist base, w: reserved
  silverColor: vec4<f32>,
  // xyz: unit local sunDir, w: twilightStrength (0..1)
  sunDirAndStrength: vec4<f32>,
};

struct ValleyBasinInstance {
  // x: ds, y: du, z: fogZ, w: intensity
  posAndIntensity: vec4<f32>,
  // x: halfSpanS, y: halfSpanU, z: cosYaw, w: sinYaw
  spanAndRot: vec4<f32>,
  // x: phase01, y: maxDistM, zw: reserved
  phaseAndFade: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: local u (-1..+1), y: local v (-1..+1), z: intensity * distFade, w: phase01
  @location(0) uvFadePhase: vivec4,
  // x: backlitMieGain (0..1), y: sunVis, zw: reserved
  @location(1) scatterInfo: vivec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> vi: ValleyInversionUniforms;
@group(0) @binding(2) var<storage, read> basins: array<ValleyBasinInstance>;

const VI_TAU: f32 = 6.28318530718;
const VI_HDR_CAP: f32 = 0.32;

fn clampValleyInversionHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> safeCap,
  // and scales high luminance uniformly to preserve valley mist hue.
  let safeCap = select(VI_HDR_CAP, clamp(cap, 0.0, VI_HDR_CAP), (cap >= 0.0) & (cap <= 1e20));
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
  let inst = basins[iid];
  let ds0 = inst.posAndIntensity.x;
  let du0 = inst.posAndIntensity.y;
  let fogZ = inst.posAndIntensity.z;
  let intensity = inst.posAndIntensity.w;

  let halfSpanS = inst.spanAndRot.x;
  let halfSpanU = inst.spanAndRot.y;
  let cosYaw = inst.spanAndRot.z;
  let sinYaw = inst.spanAndRot.w;

  let phase01 = inst.phaseAndFade.x;
  let maxDistM = max(200.0, inst.phaseAndFade.y);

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

  let rel = cylinderCamRelPos(ds, du, fogZ, frame.cameraRing.z, frame.ring.x);
  let distM = length(rel);
  // Softly fade near camera so flying through the inversion deck stays comfortable, and at far edge.
  let distFade = (1.0 - smoothstep(maxDistM * 0.65, maxDistM, distM)) *
    smoothstep(14.0, 48.0, distM);
  let intensityFade = intensity * distFade;

  var out: VOut;
  // Per-instance cull only (identical across all 6 quad vertices so no triangle is ever sheared).
  if (!(intensity > 0.01) || !(intensity <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvFadePhase = vivec4(vif16(0.0), vif16(0.0), vif16(0.0), vif16(0.0));
    out.scatterInfo = vivec4(vif16(0.0), vif16(0.0), vif16(0.0), vif16(0.0));
    return out;
  }

  // Algebraic Henyey-Greenstein forward Mie scatter (g = 0.56, zero power calls).
  let viewDir = rel / max(1.0, distM);
  let cosTheta = clamp(dot(viewDir, vi.sunDirAndStrength.xyz), -1.0, 1.0);
  let g = 0.56;
  let denom = max(0.19, 1.0 + g * g - 2.0 * g * cosTheta);
  let hg = (1.0 - g * g) / (denom * sqrt(denom));
  let sunIntensity = clamp(vi.params.y, 0.0, 1.0);
  let mieGain = clamp(hg * 0.13, 0.0, 1.0) * sunIntensity;

  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.uvFadePhase = vivec4(
    vif16(u),
    vif16(v),
    vif16(clamp(intensityFade, 0.0, 64.0)),
    vif16(clamp(phase01, 0.0, 1.0)),
  );
  out.scatterInfo = vivec4(
    vif16(clamp(mieGain, 0.0, 1.0)),
    vif16(sunIntensity),
    vif16(0.0),
    vif16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvFadePhase.x);
  let v = f32(in.uvFadePhase.y);
  let fade = f32(in.uvFadePhase.z);
  let phase01 = f32(in.uvFadePhase.w);
  let mieGain = f32(in.scatterInfo.x);
  let sunVis = f32(in.scatterInfo.y);

  // Smooth radial valley-pool boundary (zero square quad edges).
  let r2 = u * u + v * v;
  let radialEnv = 1.0 - smoothstep(0.22, 0.96, r2);
  let env = radialEnv * fade;
  if (env <= 0.01) {
    return vec4<f32>(0.0);
  }

  let phase = phase01 * VI_TAU;
  let t = vi.params.x;
  // Gentle katabatic valley-fog drift (strictly 0 when animTimeS == 0 under reducedMotion).
  let driftU = t * 0.045;
  let driftV = t * 0.028;

  // Layered algebraic horizontal radiation fog strata (silky slow-rolling cloud sea).
  let warp = sin(u * 2.6 + driftU + phase) * 0.45 + cos(v * 2.9 - driftV + phase * 1.3) * 0.40;
  let strataA = 0.5 + 0.5 * sin(u * 4.2 + v * 2.8 + warp * 1.5 - driftU * 1.4 + phase);
  let strataB = 0.5 + 0.5 * cos(v * 5.4 - u * 3.1 - warp * 1.2 + driftV * 1.2 - phase * 0.8);
  let wisp = smoothstep(0.18, 0.92, strataA * 0.58 + strataB * 0.42);
  let density = clamp((0.36 + 0.64 * wisp) * env, 0.0, 1.0);
  if (density <= 0.015) {
    return vec4<f32>(0.0);
  }

  let alpha = clamp(density * 0.72, 0.0, 0.78);
  let skyLight = clamp(vi.params.z, 0.0, 1.0);
  let ambientFloor = vif16(0.26 + 0.74 * skyLight);
  let silverOk = (vi.silverColor.xyz >= vec3<f32>(0.0)) & (vi.silverColor.xyz <= vec3<f32>(1e20));
  let goldOk = (vi.goldColor.xyz >= vec3<f32>(0.0)) & (vi.goldColor.xyz <= vec3<f32>(1e20));
  let safeSilver = select(
    vec3<f32>(0.24, 0.31, 0.42),
    clamp(vi.silverColor.xyz, vec3<f32>(0.0), vec3<f32>(16.0)),
    silverOk,
  );
  let safeGold = select(
    vec3<f32>(0.54, 0.43, 0.30),
    clamp(vi.goldColor.xyz, vec3<f32>(0.0), vec3<f32>(16.0)),
    goldOk,
  );
  let silverBase = vivec3(safeSilver) * ambientFloor;
  let goldGlow = vivec3(safeGold);

  // Backlit golden Mie scatter turns sunward fog basins warm amber-gold; shaded valleys remain cool silver-blue.
  let warmMix = vif16(clamp(sunVis * 0.30 + mieGain * 0.70, 0.0, 1.0));
  let rgb = mix(silverBase, goldGlow, warmMix) +
    vivec3(vif16(0.96), vif16(0.84), vif16(0.64)) * vif16(mieGain * 0.28);

  // Premultiplied alpha with WCAG-calm hue-preserving HDR clamp (<= 0.32).
  let premul = clampValleyInversionHdr(vec3<f32>(rgb) * alpha, vi.params.w);
  return vec4<f32>(premul, alpha);
}
