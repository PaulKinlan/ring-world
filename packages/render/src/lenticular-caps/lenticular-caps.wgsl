// Layered Orographic Mountain-Peak Lenticular Cap Clouds (`?flags=lenticular-caps`, order 317).
// Prepended by `pass.ts` with f16/f32 type aliases (`lcf16`, `lcvec2..lcvec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call (`draw(240, tierCount)` = 16-spoke 3-ring sculpted saucer shell)
//   coalesced into depth-attached `ctx.sharedColorPass` with premultiplied alpha (`one`,
//   `one-minus-src-alpha`), `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`.
// - Silky sunlit pearl-white by day & backlit apricot-crimson dawn/dusk alpenglow via algebraic
//   Henyey-Greenstein Mie forward scatter (zero power calls, zero derivatives).
// - WCAG-calm alpha cap (<= 0.42) and exact 0-byte `reducedMotion` freeze.

struct LenticularCapsUniforms {
  // x: animTimeS (0 when reducedMotion), y: motionScale (0 or 1), z: maxAlpha (0.42), w: alpenglow [0, 1]
  params: vec4<f32>,
  // xyz: unit sunDirLocal, w: sunVisible [0, 1]
  sunDir: vec4<f32>,
  // xyz: star/sun tint RGB, w: skyLight [0.08, 1]
  sunTintSky: vec4<f32>,
  // x: camera worldH, yzw: reserved
  camMeta: vec4<f32>,
};

struct LenticularTierInstance {
  // x: cam-rel ds, y: cam-rel du, z: worldTierH (m), w: thicknessM
  posThick: vec4<f32>,
  // x: radiusS (m), y: radiusU (m), z: cosYaw, w: sinYaw
  radiiYaw: vec4<f32>,
  // x: tierAlpha (<= 0.42), y: phaseSeed, z: tierNorm [0, 1], w: reserved
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> lc: LenticularCapsUniforms;
@group(0) @binding(2) var<storage, read> lcTiers: array<LenticularTierInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) normalAndRadius: lcvec4,
  @location(2) uvAlphaPhase: lcvec4,
};

const LC_TAU: f32 = 6.283185307179586;
const LC_SPOKES: u32 = 16u;
const LC_HDR_CAP: f32 = 1.45;

fn safeLenticularUnit(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  if (!(len2 > 1e-8 && len2 <= 1e20)) {
    return fallback;
  }
  return v * inverseSqrt(max(len2, 1e-8));
}

fn clampLenticularHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let clean = max(rgb, vec3<f32>(0.0));
  let peak = max(clean.r, max(clean.g, clean.b));
  let cap = select(LC_HDR_CAP, maxHdr, maxHdr > 0.0 && maxHdr <= 16.0);
  if (!(peak >= 0.0 && peak <= 1e6)) {
    return vec3<f32>(0.0);
  }
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return clean * scale;
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  var out: VOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.camRelPos = vec3<f32>(0.0);
  out.normalAndRadius = lcvec4(lcf16(0.0));
  out.uvAlphaPhase = lcvec4(lcf16(0.0));

  let inst = lcTiers[iid];
  if (
    !(inst.style.x > 0.003 && inst.style.x <= 2.0) ||
    !(inst.radiiYaw.x > 0.0 && inst.radiiYaw.x <= 1e5) ||
    !(inst.radiiYaw.y > 0.0 && inst.radiiYaw.y <= 1e5)
  ) {
    return out;
  }

  let spoke = vid / 15u;
  let local = vid % 15u;
  let stepA = LC_TAU / f32(LC_SPOKES);
  let a0 = f32(spoke) * stepA;
  let a1 = f32(spoke + 1u) * stepA;

  var r: f32 = 0.0;
  var ang: f32 = a0;

  // Band 0: center (0.0) -> mid-crown (0.45)
  if (local == 0u) {
    r = 0.0;
    ang = a0;
  } else if (local == 1u) {
    r = 0.45;
    ang = a0;
  } else if (local == 2u) {
    r = 0.45;
    ang = a1;
  } else if (local == 3u || local == 6u) {
    // Band 1: mid-crown (0.45) -> shoulder (0.78)
    r = 0.45;
    ang = a0;
  } else if (local == 4u) {
    r = 0.78;
    ang = a0;
  } else if (local == 5u || local == 7u) {
    r = 0.78;
    ang = a1;
  } else if (local == 8u) {
    r = 0.45;
    ang = a1;
  } else if (local == 9u || local == 12u) {
    // Band 2: shoulder (0.78) -> feathered saucer lip (1.0)
    r = 0.78;
    ang = a0;
  } else if (local == 10u) {
    r = 1.0;
    ang = a0;
  } else if (local == 11u || local == 13u) {
    r = 1.0;
    ang = a1;
  } else {
    r = 0.78;
    ang = a1;
  }

  let cx = cos(ang) * r;
  let cy = sin(ang) * r;

  // Sculpted biconvex saucer profile with gently curled outer lip.
  let domeNorm = (1.0 - r * r) - 0.16 * smoothstep(0.55, 1.0, r);
  let localS = cx * inst.radiiYaw.x;
  let localU = cy * inst.radiiYaw.y;
  let cosY = inst.radiiYaw.z;
  let sinY = inst.radiiYaw.w;

  let ds = inst.posThick.x + localS * cosY - localU * sinY;
  let du = inst.posThick.y + localS * sinY + localU * cosY;
  let worldH = inst.posThick.z + domeNorm * inst.posThick.w;

  let camRel = cylinderCamRelPos(ds, du, worldH, frame.cameraRing.z, frame.ring.x);

  // Smooth analytical outward dome normal in local tangent coordinates.
  let rawNs = cx * 0.72;
  let rawNu = cy * 0.72;
  let nS = rawNs * cosY - rawNu * sinY;
  let nU = rawNs * sinY + rawNu * cosY;
  let nZ = sqrt(max(0.12, 1.0 - r * r * 0.52));
  let nLen = inverseSqrt(max(1e-6, nS * nS + nU * nU + nZ * nZ));

  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.camRelPos = camRel;
  out.normalAndRadius = lcvec4(
    lcf16(clamp(nS * nLen, -1.0, 1.0)),
    lcf16(clamp(nU * nLen, -1.0, 1.0)),
    lcf16(clamp(nZ * nLen, -1.0, 1.0)),
    lcf16(clamp(r, 0.0, 1.0)),
  );
  out.uvAlphaPhase = lcvec4(
    lcf16(clamp(cx, -1.0, 1.0)),
    lcf16(clamp(cy, -1.0, 1.0)),
    lcf16(clamp(inst.style.x, 0.0, 1.0)),
    lcf16(fract(inst.style.y / LC_TAU) * LC_TAU),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let r = f32(in.normalAndRadius.w);
  let edgeFade = 1.0 - smoothstep(0.62, 1.0, r);
  if (edgeFade <= 0.004) {
    return vec4<f32>(0.0);
  }

  let luv = vec2<f32>(in.uvAlphaPhase.xy);
  let baseAlpha = f32(in.uvAlphaPhase.z);
  let phaseSeed = f32(in.uvAlphaPhase.w);

  // Silky laminar wave-band density (strictly 0 drift under reducedMotion for 0-byte freeze).
  let drift = lc.params.x * lc.params.y * 0.28;
  let ripple = 0.86
    + 0.09 * sin(luv.x * 5.2 + phaseSeed - drift)
    + 0.05 * cos(luv.y * 6.4 - luv.x * 2.1 + drift * 0.7);
  let coreDensity = (0.62 + 0.38 * (1.0 - smoothstep(0.0, 0.72, r))) * edgeFade * ripple;
  let alpha = min(baseAlpha * coreDensity, lc.params.z);
  if (alpha <= 0.003) {
    return vec4<f32>(0.0);
  }

  let normal = safeLenticularUnit(vec3<f32>(in.normalAndRadius.xyz), vec3<f32>(0.0, 0.0, 1.0));
  let sunDir = safeLenticularUnit(lc.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let sunVis = clamp(lc.sunDir.w, 0.0, 1.0);
  let skyLight = clamp(lc.sunTintSky.w, 0.0, 2.0);
  let alpenglow = clamp(lc.params.w, 0.0, 1.0);

  // Algebraic Henyey-Greenstein forward Mie scatter (g = 0.62, zero power calls).
  let viewDir = safeLenticularUnit(in.camRelPos, vec3<f32>(1.0, 0.0, 0.0));
  let cosSun = clamp(dot(viewDir, sunDir), -1.0, 1.0);
  let hgDenom = max(0.08, 1.3844 - 1.24 * cosSun);
  let hg = 0.6156 / (hgDenom * sqrt(hgDenom));
  let forwardScatter = clamp(hg * 0.26, 0.0, 1.35) * sunVis;

  // Sunlit pearl-white upper crown vs cool lavender-slate shadowed underside.
  let ndotl = clamp(dot(normal, sunDir) * 0.55 + 0.45, 0.0, 1.0);
  let dayLit = lcvec3(lcf16(0.95), lcf16(0.97), lcf16(1.0));
  let dayShade = lcvec3(lcf16(0.46), lcf16(0.55), lcf16(0.70));
  let alpenLit = lcvec3(lcf16(1.24), lcf16(0.62), lcf16(0.42));
  let alpenShade = lcvec3(lcf16(0.56), lcf16(0.36), lcf16(0.46));

  let aMix = lcf16(alpenglow);
  let litCol = mix(dayLit, alpenLit, aMix);
  let shadeCol = mix(dayShade, alpenShade, aMix);
  let baseCol = mix(shadeCol, litCol, lcf16(ndotl * sunVis));

  // Silky rim forward-scattering glow (warmer apricot-rose during dawn/dusk alpenglow).
  let rimWeight = smoothstep(0.25, 0.92, r);
  let scatterCol = mix(
    lcvec3(lcf16(1.0), lcf16(0.98), lcf16(0.94)),
    lcvec3(lcf16(1.30), lcf16(0.64), lcf16(0.40)),
    aMix,
  );
  let scatterAdd = scatterCol * lcf16(clamp(forwardScatter * (0.35 + 0.55 * rimWeight), 0.0, 4.0));

  let safeTint = clamp(lc.sunTintSky.rgb, vec3<f32>(0.0), vec3<f32>(4.0));
  let tint = lcvec3(lcf16(safeTint.r), lcf16(safeTint.g), lcf16(safeTint.b));
  let litScale = lcf16(clamp(0.22 + 0.78 * skyLight, 0.0, 4.0));
  let rawRgb = vec3<f32>((baseCol + scatterAdd) * tint * litScale);
  let rgb = clampLenticularHdr(rawRgb, LC_HDR_CAP);

  // Premultiplied alpha output.
  return vec4<f32>(rgb * alpha, alpha);
}
