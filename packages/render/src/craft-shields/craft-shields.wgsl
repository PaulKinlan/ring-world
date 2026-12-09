// No Man's Sky Starship Atmospheric Re-Entry Plasma & Hexagonal Deflector Shield Shimmer
// (`?flags=craft-shields`, order 413).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(576, visible)`: 12 axial stations x 8 azimuth facets x 6 verts),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// strict f32 trig evaluation in VS -> bounded scalars into FS, pure linear hex distance in FS with
// zero trig, zero power calls, zero derivatives, zero barriers, strict smoothstep(lo < hi).

struct CraftShieldsUniforms {
  // x: animTimeS (0 under reducedMotion, wrapped mod 4096), y: maxAlpha (<= 0.34),
  // z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: bow-shock incandescent plasma heat (amber-gold-orange), w: sunGain (0..1)
  plasmaColor: vec4<f32>,
  // rgb: shimmering hexagonal geodesic deflector shield cyan-cobalt, w: densityGain (0..1)
  shieldHexColor: vec4<f32>,
  // rgb: twilight/night ionized shock halo magenta-blue, w: archBrightnessDial
  ionColor: vec4<f32>,
};

struct CraftShieldInstance {
  // x: noseDs, y: noseDu, z: altM, w: shellLen
  noseAndLen: vec4<f32>,
  // x: tailDirS, y: tailDirU, z: tailDirH, w: shieldRadiusM
  dirAndRad: vec4<f32>,
  // x: plasmaHeat, y: density, z: phase01, w: pulseRate
  plasmaParams: vec4<f32>,
  // x: energy, y: isPlayerCanopy, z: planarDist, w: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: hexU (0..8 seamless circle), y: hexV (0..6 axial), z: axial t (0..1), w: rippleWave (0..1)
  @location(0) hexAndWave: cs_vec4,
  // x: plasmaHeat (0..1), y: density (0..1), z: pulseWave (0..1), w: energy (0..1)
  @location(1) @interpolate(flat) shieldMeta: cs_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cs: CraftShieldsUniforms;
@group(0) @binding(2) var<storage, read> shields: array<CraftShieldInstance>;

const CS_TAU: f32 = 6.28318530718;
const CS_AXIAL_SEGS: u32 = 12u;
const CS_AZ_SEGS: u32 = 8u;
const CS_INV_AXIAL: f32 = 1.0 / 12.0;
const CS_INV_AZ: f32 = 1.0 / 8.0;
const HEX_UNIT_N: vec2<f32> = vec2<f32>(0.5, 0.8660254);
const HEX_PERIOD: vec2<f32> = vec2<f32>(1.0, 1.7320508);

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let sh = shields[iid];
  let quadIdx = min(vid / 6u, CS_AXIAL_SEGS * CS_AZ_SEGS - 1u);
  let corner = vid - quadIdx * 6u;
  let axSeg = quadIdx / CS_AZ_SEGS;
  let azSeg = quadIdx - axSeg * CS_AZ_SEGS;

  var tStep = 0.0;
  var aStep = 0.0;
  if (corner == 1u) {
    tStep = 0.0;
    aStep = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    aStep = 0.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    aStep = 0.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    aStep = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    aStep = 1.0;
  }

  let t = (f32(axSeg) + tStep) * CS_INV_AXIAL;
  let phiNorm = (f32(azSeg) + aStep) * CS_INV_AZ;
  let phi = phiNorm * CS_TAU;

  // Compute all spherical shock shell basis vectors and wave phases strictly in f32 in @vertex.
  let tx = sh.dirAndRad.x;
  let ty = sh.dirAndRad.y;
  let tz = sh.dirAndRad.z;
  let horizLenSq = tx * tx + ty * ty;
  var right = vec3<f32>(0.0, 1.0, 0.0);
  if (horizLenSq > 1e-5) {
    let invHL = inverseSqrt(horizLenSq);
    right = vec3<f32>(-ty * invHL, tx * invHL, 0.0);
  }
  let up = normalize(cross(right, vec3<f32>(tx, ty, tz)));

  let shellLen = sh.noseAndLen.w;
  let shieldR = sh.dirAndRad.w;
  let plasmaHeat = sh.plasmaParams.x;
  let density = sh.plasmaParams.y;
  let phase01 = sh.plasmaParams.z;
  let pulseRate = sh.plasmaParams.w;
  let energy = sh.extra.x;
  let animTimeS = cs.params.x;

  // Paraboloid nose profile: closed bow apex at t = 0 -> swollen shock belly -> aft slip-wake skirt.
  let rProfile = sin(clamp(t, 0.0, 1.0) * 1.92) * (1.0 - 0.14 * t);
  let r = shieldR * rProfile;
  let cPhi = cos(phi);
  let sPhi = sin(phi);

  let axialDist = t * shellLen;
  let offsetS = tx * axialDist + (right.x * cPhi + up.x * sPhi) * r;
  let offsetU = ty * axialDist + (right.y * cPhi + up.y * sPhi) * r;
  let offsetH = tz * axialDist + (right.z * cPhi + up.z * sPhi) * r;

  let ds = sh.noseAndLen.x + offsetS;
  let du = sh.noseAndLen.y + offsetU;
  let h = sh.noseAndLen.z + offsetH;

  let worldRelPos = cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);

  // Seamless integer-multiple azimuth UV for exact hexagonal lattice tiling with zero seam.
  let scrollT = fract(animTimeS * 0.22 + phase01);
  let hexU = phiNorm * 8.0;
  let hexV = t * 6.9282032 - scrollT * 1.7320508;
  let rippleRaw = 0.5 + 0.5 * sin((t * 3.0 - phase01) * CS_TAU - animTimeS * pulseRate);
  let pulseRaw = 0.5 + 0.5 * cos(animTimeS * (pulseRate * 0.65) + phase01 * CS_TAU);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
  out.hexAndWave = cs_vec4(
    cs_f16(hexU),
    cs_f16(hexV),
    cs_f16(t),
    cs_f16(clamp(rippleRaw, 0.0, 1.0)),
  );
  out.shieldMeta = cs_vec4(
    cs_f16(clamp(plasmaHeat, 0.0, 1.0)),
    cs_f16(clamp(density, 0.0, 1.0)),
    cs_f16(clamp(pulseRaw, 0.0, 1.0)),
    cs_f16(clamp(energy, 0.0, 1.0)),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let hexUv = vec2<f32>(f32(in.hexAndWave.x), f32(in.hexAndWave.y));
  let t = clamp(f32(in.hexAndWave.z), 0.0, 1.0);
  let ripple = clamp(f32(in.hexAndWave.w), 0.0, 1.0);

  let plasmaHeat = clamp(f32(in.shieldMeta.x), 0.0, 1.0);
  let density = clamp(f32(in.shieldMeta.y), 0.0, 1.0);
  let pulse = clamp(f32(in.shieldMeta.z), 0.0, 1.0);
  let energy = clamp(f32(in.shieldMeta.w), 0.0, 1.0);

  // Pure-arithmetic two-lattice regular hexagon cell distance (zero trig, zero derivatives).
  let halfPeriod = HEX_PERIOD * 0.5;
  let a = (fract(hexUv / HEX_PERIOD) - vec2<f32>(0.5, 0.5)) * HEX_PERIOD;
  let b = (fract((hexUv - halfPeriod) / HEX_PERIOD) - vec2<f32>(0.5, 0.5)) * HEX_PERIOD;
  let gv = select(b, a, dot(a, a) < dot(b, b));
  let ag = abs(gv);
  let hexDist = max(dot(ag, HEX_UNIT_N), ag.x);

  // Crisp glowing honeycomb geodesic deflector lines + delicate ionized cell sheen.
  let hexLine = smoothstep(0.39, 0.48, hexDist);
  let cellCore = 1.0 - smoothstep(0.0, 0.42, hexDist);

  // Leading bow-shock compression zone (t near 0..0.38) blazes amber-orange plasma; flank transitions to hex shield.
  let bowMask = (1.0 - smoothstep(0.1, 0.56, t)) * (0.55 + 0.45 * plasmaHeat);
  let wakeFade = smoothstep(0.0, 0.08, t) * smoothstep(0.0, 0.28, 1.0 - t);

  let shieldSheen = hexLine * (0.65 + 0.35 * ripple) + cellCore * 0.16 * energy;
  let totalMask = clamp(bowMask * 0.85 + shieldSheen * (0.45 + 0.55 * pulse), 0.0, 1.0);

  let rawAlpha =
    totalMask * wakeFade * density * cs.shieldHexColor.w * cs.params.w * cs.params.y;
  let alpha = clamp(rawAlpha, 0.0, cs.params.y);
  if (alpha <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let shieldTint = mix(cs.ionColor.rgb, cs.shieldHexColor.rgb, 0.45 + 0.55 * energy);
  let baseTint = mix(shieldTint, cs.plasmaColor.rgb, clamp(bowMask * 1.15, 0.0, 1.0));
  let nightDim = mix(cs.ionColor.rgb, baseTint, 0.45 + 0.55 * cs.plasmaColor.w);
  let litRgb = mix(nightDim, cs.plasmaColor.rgb, clamp(cs.params.z * 0.45, 0.0, 0.65)) *
    (1.0 + 0.42 * hexLine * pulse) *
    clamp(cs.ionColor.w, 0.5, 1.8);
  return vec4<f32>(litRgb * alpha, alpha);
}
