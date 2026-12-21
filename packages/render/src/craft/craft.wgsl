// First-person personal craft framing, boost plumes, Mach shimmer, and skim trails (#331).
// Composed with FRAME_UNIFORMS_WGSL so anodized cowls and canopy struts share live view-space
// ring star lighting, metallic specular bevels, and seamless perimeter atmospheric/pulse glow.
// Draws strictly within perimeter strips (<= 14% bottom occlusion, 0% center sightline) and
// coalesces directly into sharedColorPass.

override C_USE_SPEC: bool = false;
override C_TIER: u32 = 0u;
override C_HAS_ROLL: bool = true;
override C_HAS_MACH: bool = true;
override C_HAS_PULSE: bool = true;
override C_HAS_WAKE: bool = true;
override C_HAS_WASH: bool = true;
override C_REDUCED_MOTION: bool = false;
override C_TRAIL_KIND: u32 = 0u;

struct CraftParams {
  // x: tierId (0=none, 1=suit, 2=flycycle, 3=ship), y: mountedBlend, z: boostRamp, w: rollRad
  tierAndMotion: vec4<f32>,
  // x: speedNorm, y: airDensity, z: machGlow, w: skimIntensity
  aero: vec4<f32>,
  // x: overWaterBlend, y: energy, z: reducedMotion (0/1), w: phaseS
  state: vec4<f32>,
  // x: aspect, y: isHero, z: trailCount, w: occlusionCap (0.14)
  viewMeta: vec4<f32>,
  // xyz: skimTintRGB, w: skimIntensity
  skimTint: vec4<f32>,
  // xyz: tierAccentRGB, w: boostGlowGain
  accent: vec4<f32>,
  // x: groundWashIntensity, y: slipstreamIntensity, z: orbitalWakeIntensity, w: altNorm
  washAndSlip: vec4<f32>,
  // xyz: groundWashTintRGB, w: washAlphaScale (attenuated under reducedMotion)
  washTint: vec4<f32>,
};

struct CraftTrailInstance {
  // xy: center NDC, zw: (halfLength, halfThickness) in NDC units
  posScale: vec4<f32>,
  // xyz: linear HDR RGB, w: peak alpha
  colorAlpha: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> craft: CraftParams;
@group(0) @binding(2) var<storage, read> trails: array<CraftTrailInstance>;

struct FrameVOut {
  @builtin(position) pos: vec4<f32>,
  // uv in [0, 1]^2 across full viewport (x: left->right, y: bottom->top)
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat, either) sunLAa: vec4<f32>,
  @location(2) @interpolate(flat, either) sunKeyVis: vec4<f32>,
  @location(3) @interpolate(flat, either) skyFillPulse: vec4<f32>,
  @location(4) @interpolate(flat, either) groundBounceCr: vec4<f32>,
  @location(5) @interpolate(flat, either) rollSrWash: vec4<f32>,
  @location(6) @interpolate(flat, either) sunHWrap: vec4<f32>,
};

// 4 perimeter strip rects in full-screen UV (x0, y0, x1, y1), y=0 bottom, y=1 top:
// 0: bottom 14% cowl / nose / boost glow band (used by suit, flycycle, ship)
// 1: top 7% canopy header strip (ship only)
// 2: left 8% canopy corner strut strip (ship only)
// 3: right 8% canopy corner strut strip (ship only)
const PERIMETER_RECTS = array<vec4<f32>, 4>(
  vec4<f32>(0.0, 0.0, 1.0, 0.14),
  vec4<f32>(0.0, 0.93, 1.0, 1.0),
  vec4<f32>(0.0, 0.14, 0.08, 0.93),
  vec4<f32>(0.92, 0.14, 1.0, 0.93),
);

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(0.0, 0.0),
  vec2<f32>(1.0, 0.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(0.0, 0.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(0.0, 1.0),
);

fn safeNormalizeCraft(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

// Projects world-space sun direction into cockpit view space (+x right, +y up, +z toward pilot)
// using the camera basis embedded in FrameUniforms.viewProj rows 0, 1, and 3.
fn viewSpaceSunDir() -> vec3<f32> {
  let rRaw = vec3<f32>(frame.viewProj[0].x, frame.viewProj[1].x, frame.viewProj[2].x);
  let uRaw = vec3<f32>(frame.viewProj[0].y, frame.viewProj[1].y, frame.viewProj[2].y);
  let fRaw = vec3<f32>(frame.viewProj[0].w, frame.viewProj[1].w, frame.viewProj[2].w);
  let rLen = length(rRaw);
  let uLen = length(uRaw);
  let fLen = length(fRaw);
  let sWorld = frame.sunDir.xyz;
  let sLen = length(sWorld);
  let fallback = vec3<f32>(0.36000001, 0.77999997, 0.50999999);
  if (rLen > 1e-4 && uLen > 1e-4 && fLen > 1e-4 && sLen > 1e-4) {
    let sn = sWorld / sLen;
    let camR = rRaw / rLen;
    let camU = uRaw / uLen;
    let camF = fRaw / fLen;
    return safeNormalizeCraft(vec3<f32>(dot(sn, camR), dot(sn, camU), -dot(sn, camF)), fallback);
  }
  return safeNormalizeCraft(fallback, vec3<f32>(0.0, 1.0, 0.0));
}

@vertex
fn vsFrame(@builtin(vertex_index) vid: u32) -> FrameVOut {
  let rectIdx = min(vid / 6u, 3u);
  let corner = QUAD_CORNERS[vid % 6u];
  let r = PERIMETER_RECTS[rectIdx];
  let uv = vec2<f32>(mix(r.x, r.z, corner.x), mix(r.y, r.w, corner.y));

  let invH = select(frame.viewport.w, frame.internalSize.w, frame.internalSize.y > 0.5);
  let aa = clamp(max(invH * 1.45, 0.0014), 0.0014, 0.012);
  let tierId = select(i32(round(craft.tierAndMotion.x)), i32(C_TIER), C_USE_SPEC && C_TIER > 0u);
  let airDensity = clamp(craft.aero.y, 0.0, 1.0);
  let pulseGlow = select(0.0, craft.tierAndMotion.z * (1.0 - airDensity), tierId == 3);
  let altNorm = 1.0 - airDensity;
  let sunVisRaw = select(0.0, frame.sunDir.w, frame.sunDir.w == frame.sunDir.w);
  let sunVis = clamp(sunVisRaw, 0.0, 1.0);
  let sunL = viewSpaceSunDir();
  let sunColRaw = vec3<f32>(
    select(0.0, frame.sunColor.r, frame.sunColor.r == frame.sunColor.r),
    select(0.0, frame.sunColor.g, frame.sunColor.g == frame.sunColor.g),
    select(0.0, frame.sunColor.b, frame.sunColor.b == frame.sunColor.b),
  );
  let sunCol = clamp(sunColRaw, vec3<f32>(0.0), vec3<f32>(1e20));
  let sunKey = sunCol * (0.22 + 0.88 * sunVis);
  let skyAtmo = mix(vec3<f32>(0.16, 0.24, 0.36), vec3<f32>(0.05, 0.08, 0.15), altNorm);
  let skyFill = skyAtmo * (0.30 + 0.70 * sunVis);
  let groundBounce = mix(
    vec3<f32>(0.08, 0.07, 0.055),
    vec3<f32>(0.04, 0.11, 0.15),
    craft.state.x,
  ) * (0.28 + 0.65 * sunVis) * (1.0 - 0.65 * altNorm);
  let roll = craft.tierAndMotion.w;
  let cr = select(cos(roll), 1.0, C_USE_SPEC && !C_HAS_ROLL);
  let sr = select(sin(roll), 0.0, C_USE_SPEC && !C_HAS_ROLL);
  let sunlitWash = select(
    craft.washTint.rgb * (0.45 + 0.55 * sunKey),
    vec3<f32>(0.0),
    C_USE_SPEC && !C_HAS_WASH,
  );
  let sunH = safeNormalizeCraft(sunL + vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 0.0, 1.0));
  let backRimWrap = 0.45 + 0.55 * max(-sunL.z, 0.0);

  var out: FrameVOut;
  out.pos = vec4<f32>(uv.x * 2.0 - 1.0, uv.y * 2.0 - 1.0, 0.0, 1.0);
  out.uv = uv;
  out.sunLAa = vec4<f32>(sunL, aa);
  out.sunKeyVis = vec4<f32>(sunKey, sunVis);
  out.skyFillPulse = vec4<f32>(skyFill, pulseGlow);
  out.groundBounceCr = vec4<f32>(groundBounce, cr);
  out.rollSrWash = vec4<f32>(sr, sunlitWash);
  out.sunHWrap = vec4<f32>(sunH, backRimWrap);
  return out;
}

// Hue-preserving NaN/+Inf-safe HDR headroom clamp (`CRAFT_HDR_CAP = 2.6`) so intense boost/Mach/star glints stay crisp.
const CRAFT_HDR_CAP: f32 = 2.6;

fn hdrClampCraft(rgb: vec3<f32>) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, rgb.r, rgb.r == rgb.r),
    select(0.0, rgb.g, rgb.g == rgb.g),
    select(0.0, rgb.b, rgb.b == rgb.b),
  );
  let clean = clamp(safe, vec3<f32>(0.0), vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > CRAFT_HDR_CAP) {
    return clean * (CRAFT_HDR_CAP / peak);
  }
  return clean;
}

// Physically-inspired brushed anodized metal / aerospace composite shading in cockpit view space.
// Power-free native f16/f32 multi-lobe Blinn-Phong catchlights (derivative-free).
fn shadeCraftMetal(
  baseAlbedo: vec3<f32>,
  normal: vec3<f32>,
  roughness: f32,
  metallic: f32,
  sunL: vec3<f32>,
  sunH: vec3<f32>,
  backRimWrap: f32,
  sunKey: vec3<f32>,
  skyFill: vec3<f32>,
  groundBounce: vec3<f32>,
  rimBoost: f32,
) -> vec3<f32> {
  let n = safeNormalizeCraft(normal, vec3<f32>(0.0, 0.0, 1.0));
  let ndotv = max(n.z, 0.001);
  let ndotl = max(dot(n, sunL), 0.0);
  let baseH = cvec3(clamp(baseAlbedo, vec3<f32>(0.0), vec3<f32>(4.0)));
  let roughH = cf16(clamp(roughness, 0.05, 1.0));
  let metalH = cf16(clamp(metallic, 0.0, 1.0));
  let sunKeyH = cvec3(clamp(sunKey, vec3<f32>(0.0), vec3<f32>(64.0)));
  let skyFillH = cvec3(clamp(skyFill, vec3<f32>(0.0), vec3<f32>(64.0)));
  let groundH = cvec3(clamp(groundBounce, vec3<f32>(0.0), vec3<f32>(64.0)));

  // Power-free forward-sun wrap rim so cowls keep crisp sculptural edges even when flying toward the star.
  let omv = cf16(clamp(1.0 - ndotv, 0.0, 1.0));
  let omv2 = omv * omv;
  let backRim = omv2 * mix(omv, cf16(1.0), cf16(0.2)) * cf16(backRimWrap);

  let f0 = mix(cvec3(cf16(0.04)), baseH * cf16(2.4) + cvec3(cf16(0.16)), metalH);
  let fresnel = f0 + (cvec3(cf16(1.0)) - f0) * (omv2 * omv2);
  var spec = cvec3(cf16(0.0));
  if (ndotl > 0.0) {
    let ndoth = max(dot(n, sunH), 0.0);
    if (ndoth > 1e-6) {
      let h1 = cf16(ndoth);
      let s2 = h1 * h1;
      let s4 = s2 * s2;
      let s8 = s4 * s4;
      let s16 = s8 * s8;
      let s32 = s16 * s16;
      let s64 = s32 * s32;
      let lobe = mix(s64 * cf16(4.2), s16 * cf16(1.15), roughH);
      spec = fresnel * sunKeyH * lobe;
    }
  }

  let hemi = cf16(clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  let envDiffuse = mix(groundH, skyFillH, hemi);
  let envSpec = fresnel * mix(groundH * cf16(0.7), skyFillH * cf16(1.6), hemi) * (cf16(1.0) - roughH * cf16(0.55));

  let diffAlbedo = baseH * (cf16(1.0) - metalH * cf16(0.65));
  let direct = diffAlbedo * sunKeyH * cf16(ndotl * 0.92 + 0.08);
  let bevelRim = (sunKeyH * cf16(0.45) + skyFillH * cf16(0.65)) * cf16(rimBoost) * (cf16(0.35) + cf16(0.65) * backRim);
  return vec3<f32>(direct + diffAlbedo * envDiffuse + spec + envSpec + bevelRim);
}

// Evaluates a recessed segmented diegetic capacitor bar (10 micro-cells) with cyan->amber low-energy shift.
fn evalEnergyBar(
  ax: f32,
  dy: f32,
  halfSpan: f32,
  halfThick: f32,
  energy: f32,
  boost: f32,
  accentRgb: vec3<f32>,
  aa: f32,
) -> vec4<f32> {
  if (ax >= halfSpan + aa || abs(dy) >= halfThick + aa * 0.7) {
    return vec4<f32>(0.0);
  }
  let outerX = 1.0 - smoothstep(halfSpan - aa, halfSpan + aa, ax);
  let outerY = 1.0 - smoothstep(halfThick - aa * 0.7, halfThick + aa * 0.7, abs(dy));
  let housing = outerX * outerY;
  if (housing <= 0.002) {
    return vec4<f32>(0.0);
  }
  let fillSpan = halfSpan * clamp(energy, 0.04, 1.0);
  let litX = 1.0 - smoothstep(fillSpan - aa, fillSpan + aa, ax);
  // Crisp micro-segments across the symmetric bar without high-frequency shimmer.
  let segPhase = fract((ax / max(halfSpan, 0.001)) * 5.0);
  let segGap = smoothstep(0.08, 0.16, segPhase) * (1.0 - smoothstep(0.88, 0.96, segPhase));
  let coreY = 1.0 - smoothstep(halfThick * 0.48, halfThick * 0.85 + aa * 0.4, abs(dy));
  let lit = litX * (0.28 + 0.72 * segGap) * coreY;
  let lowWarn = 1.0 - smoothstep(0.18, 0.42, energy);
  let barRgb = mix(accentRgb, vec3<f32>(1.25, 0.52, 0.14), lowWarn);
  let unlitCol = vec3<f32>(0.014, 0.020, 0.028);
  let finalCol = mix(unlitCol, barRgb * (1.18 + boost * 0.95), lit);
  return vec4<f32>(finalCol, housing);
}

struct FlycycleShape {
  cowlHeight: f32,
  cowlMask: f32,
  vaneMask: f32,
  bodyMask: f32,
  visorH: f32,
  visorBand: f32,
};

fn evalFlycycleShape(
  uvY: f32,
  rx: f32,
  ry: f32,
  ax: f32,
  mounted: f32,
  aa: f32,
) -> FlycycleShape {
  var s: FlycycleShape;
  if (ax < 0.445 + aa && mounted > 0.0) {
    let bandCap = 1.0 - smoothstep(0.128, 0.138, uvY);
    let dorsalCrest = 0.0085 * exp(-ax * ax * 95.0);
    s.cowlHeight = 0.084 + dorsalCrest - ax * ax * 0.245;
    let cowlSpan = 1.0 - smoothstep(0.415 - aa, 0.445 + aa, ax);
    s.cowlMask = (1.0 - smoothstep(s.cowlHeight - aa, s.cowlHeight + aa, ry)) * cowlSpan;

    if (ax > 0.255 && ax < 0.415) {
      let vaneProgress = clamp((ax - 0.265) / 0.145, 0.0, 1.0);
      let vaneTop = 0.068 + vaneProgress * 0.030 - vaneProgress * vaneProgress * 0.012;
      let vaneBot = 0.046 + vaneProgress * 0.036;
      let vaneHoriz = smoothstep(0.255, 0.282, ax) * (1.0 - smoothstep(0.395, 0.415, ax));
      s.vaneMask =
        (1.0 - smoothstep(vaneTop - aa, vaneTop + aa, ry)) *
        smoothstep(vaneBot - aa, vaneBot + aa, ry) *
        vaneHoriz;
    }

    s.bodyMask = clamp(max(s.cowlMask, s.vaneMask), 0.0, 1.0) * bandCap * mounted;

    if (ax < 0.235) {
      s.visorH = s.cowlHeight + 0.017 * (1.0 - smoothstep(0.08, 0.23, ax));
      s.visorBand =
        smoothstep(s.cowlHeight - aa, s.cowlHeight + aa * 1.5, ry) *
        (1.0 - smoothstep(s.visorH - aa, s.visorH + aa, ry)) *
        (1.0 - smoothstep(0.19, 0.235, ax)) *
        bandCap *
        mounted;
    }
  }
  return s;
}

struct ShipShape {
  noseH: f32,
  pillarInner: f32,
  dNose: f32,
  dHeader: f32,
  dPillar: f32,
  openDist: f32,
  frameMask: f32,
  sideDist: f32,
};

fn evalShipShape(
  uv: vec2<f32>,
  ry: f32,
  ax: f32,
  mounted: f32,
  aa: f32,
) -> ShipShape {
  var s: ShipShape;
  s.sideDist = min(uv.x, 1.0 - uv.x);
  s.noseH = 0.080 - ax * ax * 0.105;
  if (uv.y < 0.17) {
    s.noseH += 0.007 * exp(-ax * ax * 65.0);
  }
  let headerY = 0.972 - (uv.x - 0.5) * (uv.x - 0.5) * 0.055;
  let yNorm = clamp(uv.y, 0.0, 1.0);
  let pillarBotT = 1.0 - min(yNorm / 0.24, 1.0);
  let pillarTopT = max((yNorm - 0.80) / 0.20, 0.0);
  s.pillarInner = mix(0.036, 0.015, smoothstep(0.08, 0.96, yNorm)) +
    0.016 * (pillarBotT * pillarBotT) +
    0.014 * (pillarTopT * pillarTopT);
  s.dNose = ry - s.noseH;
  s.dHeader = headerY - uv.y;
  s.dPillar = s.sideDist - s.pillarInner;
  s.openDist = min(min(s.dNose, s.dHeader), s.dPillar);
  s.frameMask = (1.0 - smoothstep(-aa, aa, s.openDist)) * mounted;
  return s;
}

@fragment
fn fsFrame(in: FrameVOut) -> @location(0) vec4<f32> {
  let tierId = select(i32(round(craft.tierAndMotion.x)), i32(C_TIER), C_USE_SPEC && C_TIER > 0u);
  let boost = craft.tierAndMotion.z;
  let sunVis = in.sunKeyVis.w;
  let cx = in.uv.x - 0.5;
  let cy = in.uv.y;

  if (tierId == 1) {
    if (boost <= 0.002 || cy >= 0.115 || abs(cx) <= 0.24) {
      discard;
    }
    // 'suit': zero foreground frame; smooth peripheral bottom-corner thermal bloom strictly while boosting.
    let edgeX = smoothstep(0.24, 0.50, abs(cx));
    let edgeY = 1.0 - smoothstep(0.0, 0.115, cy);
    let glow = edgeX * edgeY * edgeY * boost;
    let a = clamp(glow * 0.44, 0.0, 0.46);
    if (a <= 0.002) {
      discard;
    }
    return vec4<f32>(hdrClampCraft(craft.accent.rgb * (1.2 + 0.35 * sunVis)), a);
  }

  let mounted = craft.tierAndMotion.y;
  let machGlow = select(craft.aero.z, 0.0, C_USE_SPEC && !C_HAS_MACH);
  let skim = select(craft.aero.w, 0.0, C_USE_SPEC && !C_HAS_WASH);
  let energy = craft.state.y;
  let reducedMotion = select(craft.state.z > 0.5, C_REDUCED_MOTION, C_USE_SPEC);
  let aspect = max(0.35, craft.viewMeta.x);
  let groundWash = select(craft.washAndSlip.x, 0.0, C_USE_SPEC && !C_HAS_WASH);
  let slipstream = select(craft.washAndSlip.y, 0.0, C_USE_SPEC && !C_HAS_WASH);
  let orbitalWake = select(craft.washAndSlip.z, 0.0, C_USE_SPEC && !C_HAS_WAKE);
  let washScale = craft.washTint.w;
  let aa = in.sunLAa.w;
  let sunL = in.sunLAa.xyz;
  let sunKey = in.sunKeyVis.xyz;
  let skyFill = in.skyFillPulse.xyz;
  let pulseGlow = select(in.skyFillPulse.w, 0.0, C_USE_SPEC && !C_HAS_PULSE);
  let groundBounce = in.groundBounceCr.xyz;
  let cr = in.groundBounceCr.w;
  let sr = in.rollSrWash.x;
  let sunlitWash = in.rollSrWash.yzw;
  let sunH = in.sunHWrap.xyz;
  let backRimWrap = in.sunHWrap.w;

  // Smoothly bounded roll coordinates so cowls & nose bows tilt with C-infinity curvature
  // and never clip or kink at the perimeter strip boundaries even at full comfort bank.
  let hasRoll = (!C_USE_SPEC || C_HAS_ROLL) && abs(sr) > 1e-4;
  let rollShift = select(0.0, 0.026 * tanh((cx * sr * 0.62) / 0.026), hasRoll);
  let rx = select(cx, cx * cr - (cy - 0.045) * sr * 0.48, hasRoll);
  let ry = cy + rollShift;
  let ax = abs(rx);

  var col = vec3<f32>(0.0);
  var alpha: f32 = 0.0;

  if (tierId == 2) {
    if (in.uv.y >= 0.138) {
      discard;
    }
    if (
      C_USE_SPEC &&
      !C_HAS_WASH &&
      !C_HAS_ROLL &&
      (in.uv.y >= 0.112 + aa || abs(cx) >= 0.445 + aa)
    ) {
      discard;
    }
    if (C_USE_SPEC && !C_HAS_ROLL && in.uv.y >= 0.122 && in.uv.y >= 0.112 + aa) {
      discard;
    }
    // 'flycycle': Arcward sculpted anodized fairing cowl, anchored swept stabilizer winglets,
    // subtle Fresnel windscreen rim, and recessed segmented capacitor/horizon gauge (<= 14% bottom).
    let fs2 = evalFlycycleShape(in.uv.y, rx, ry, ax, mounted, aa);
    let cowlHeight = fs2.cowlHeight;
    let cowlMask = fs2.cowlMask;
    let vaneMask = fs2.vaneMask;
    let bodyMask = fs2.bodyMask;
    let visorH = fs2.visorH;
    let visorBand = fs2.visorBand;
    if (visorBand > 0.002) {
      let visorLip = 1.0 - smoothstep(0.0, aa * 2.2, abs(ry - visorH));
      let starLipGlint = sunKey * (0.28 + 0.52 * backRimWrap);
      let glassCol = mix(
        skyFill * 1.85 + vec3<f32>(0.06, 0.14, 0.18),
        sunKey * 0.95 + starLipGlint + vec3<f32>(0.22, 0.42, 0.52),
        visorLip,
      );
      let glassAlpha = visorBand * (0.075 + visorLip * 0.22);
      col = glassCol;
      alpha = glassAlpha;
    }

    if (bodyMask > 0.002) {
      let edgeDist = max(cowlHeight - ry, 0.0);
      let isVane = vaneMask * (1.0 - cowlMask);
      // Curved view-space normal across cowl + angled chamfer bevel along top lip & shoulder ridge.
      let bevelBand = 1.0 - smoothstep(0.0, 0.013, edgeDist);
      let slopeX = sign(rx) * (0.28 * clamp(ax / 0.35, 0.0, 1.0) + isVane * 0.22);
      let slopeY = mix(0.24, 0.88, bevelBand);
      let slopeZ = mix(0.92, 0.46, bevelBand);
      let metalN = vec3<f32>(slopeX, slopeY, slopeZ);

      // Subtle contour-aligned brushed-metal sheen & structural seam lines.
      let grain = 0.982 + 0.018 * sin(ry * 480.0 + ax * 42.0);
      let dorsalSeam = 1.0 - smoothstep(0.0012, 0.0032, abs(ax - 0.122));
      let intakeRecess =
        smoothstep(0.215, 0.225, ax) *
        (1.0 - smoothstep(0.285, 0.295, ax)) *
        smoothstep(cowlHeight - 0.038, cowlHeight - 0.032, ry) *
        (1.0 - smoothstep(cowlHeight - 0.014, cowlHeight - 0.009, ry));

      var albedo = mix(
        vec3<f32>(0.044, 0.054, 0.070),
        vec3<f32>(0.062, 0.074, 0.092),
        isVane * 0.7 + bevelBand * 0.3,
      ) * grain;
      // Warm anodized champagne trim accent along dorsal seam; darkened recessed air-intake louver.
      albedo = mix(albedo, vec3<f32>(0.11, 0.09, 0.062), dorsalSeam * 0.65);
      albedo = mix(albedo, vec3<f32>(0.012, 0.016, 0.022), intakeRecess * 0.78);

      let roughness = mix(0.34, 0.18, bevelBand);
      var metalLit = shadeCraftMetal(
        albedo,
        metalN,
        roughness,
        0.78,
        sunL,
        sunH,
        backRimWrap,
        sunKey,
        skyFill,
        groundBounce,
        bevelBand * 0.52,
      );

      // Recessed segmented capacitor bar + crisp center horizon/roll alignment pip.
      let gaugeDy = ry - (cowlHeight - 0.022);
      let bar = evalEnergyBar(ax, gaugeDy, 0.088, 0.0046, energy, boost, craft.accent.rgb, aa);
      metalLit = mix(metalLit, bar.rgb, bar.a);

      if (ax < 0.0032) {
        let centerPip =
          (1.0 - smoothstep(0.0016, 0.0032, ax)) *
          (1.0 - smoothstep(0.0045, 0.0075, abs(ry - (cowlHeight - 0.0095))));
        metalLit = mix(metalLit, craft.accent.rgb * 0.95 + vec3<f32>(0.2), centerPip * 0.72);
      }

      // Subtle skim-mist / ground-wash bounce tint on lower cowl flanks.
      let skimBounce = clamp(
        max(skim, groundWash) * (1.0 - smoothstep(0.0, 0.055, ry)) * smoothstep(0.14, 0.40, ax),
        0.0,
        1.0,
      );
      metalLit += craft.washTint.rgb * (skimBounce * 0.08);

      let hullAlpha = clamp(bodyMask * 0.985, 0.0, 0.985);
      col = mix(col, metalLit, hullAlpha);
      alpha = clamp(hullAlpha + alpha * (1.0 - hullAlpha), 0.0, 0.985);
    }

    // Soft peripheral skim mist, ground-wash dust veil, & slipstream underglow smoothly feathered inside bottom band.
    if ((!C_USE_SPEC || C_HAS_WASH) && cy < 0.122 && abs(cx) > 0.16) {
      let washMix = max(skim, groundWash) * washScale;
      if (washMix > 0.0 || slipstream > 0.0) {
        let underY = 1.0 - smoothstep(0.0, 0.122, cy);
        let underX = smoothstep(0.16, 0.48, abs(cx));
        let mistAlpha = underY * underY * underX * clamp(washMix * 0.26 + slipstream * 0.22, 0.0, 0.36);
        if (mistAlpha > 0.002) {
          let mistCol = mix(craft.accent.rgb, sunlitWash, clamp(washMix, 0.0, 1.0));
          let underComposite = mistAlpha * (1.0 - alpha);
          col = mix(col, mistCol, underComposite / max(0.001, alpha + underComposite));
          alpha = clamp(alpha + underComposite, 0.0, 0.985);
        }
      }
    }
  } else if (tierId == 3) {
    // 'ship': sleek dark titanium aerospace cockpit framing with seamless corner struts,
    // view-space sun specular bevels, and C2-smooth exterior Mach/pulse glow strictly BEHIND struts.
    if (C_USE_SPEC) {
      let sideC = min(in.uv.x, 1.0 - in.uv.x);
      let hasRimSpec = C_HAS_MACH || C_HAS_PULSE || C_HAS_WAKE;
      let safeSide = max(0.066, 0.052 + aa * 3.8);
      let rollPad = select(0.0, 0.026, C_HAS_ROLL);
      let safeBot = select(
        0.087 + rollPad + aa * 3.8,
        max(0.120, 0.087 + rollPad + aa * 3.8),
        C_HAS_WASH || hasRimSpec,
      );
      let safeTop = select(0.95825 - aa * 3.8, min(0.940, 0.95825 - aa * 3.8), hasRimSpec);
      let clearX = select(sideC >= 0.052 + aa * 3.8, sideC >= safeSide, hasRimSpec);
      if (clearX && in.uv.y >= safeBot && in.uv.y <= safeTop) {
        discard;
      }
    }

    // 1. Exterior atmospheric Mach compression plasma & vacuum pulse-drive rim glow (drawn behind hull).
    //    Normalized inward distances hit 1.0 strictly BEFORE the inner quad boundaries (x=0.08, y=0.14, y=0.93),
    //    guaranteeing zero visible box seams or corner creases.
    if ((!C_USE_SPEC || C_HAS_MACH || C_HAS_PULSE || C_HAS_WAKE) && (machGlow > 0.002 || pulseGlow > 0.002 || orbitalWake > 0.002)) {
      let dX = min(in.uv.x, 1.0 - in.uv.x) / 0.066;
      let dBot = in.uv.y / 0.112;
      let dTop = (1.0 - in.uv.y) / 0.060;
      let dY = min(dBot, dTop);
      let fx = 1.0 - smoothstep(0.0, 1.0, dX);
      let fy = 1.0 - smoothstep(0.0, 1.0, dY);
      let smoothEdge = 1.0 - (1.0 - fx * fx) * (1.0 - fy * fy);

      if (smoothEdge > 0.001) {
        if ((!C_USE_SPEC || C_HAS_MACH) && machGlow > 0.002) {
          var shimmerWave: f32 = 1.0;
          if (!reducedMotion) {
            shimmerWave = 0.92 + 0.08 * sin(in.uv.x * aspect * 13.0 + in.uv.y * 8.0 + craft.state.w * 2.2);
          }
          let machCore = smoothEdge * machGlow * shimmerWave;
          // Outer superheated plasma amber-gold cooling smoothly toward crimson-orange inward.
          let machCol = mix(
            vec3<f32>(1.18, 0.36, 0.10),
            vec3<f32>(1.55, 0.86, 0.38),
            smoothstep(0.25, 0.92, smoothEdge),
          ) * (0.85 + 0.42 * boost);
          col = machCol;
          alpha = clamp(machCore * 0.34, 0.0, 0.40);
        }

        if ((!C_USE_SPEC || C_HAS_PULSE) && pulseGlow > 0.002) {
          // Subtle cool sapphire-cyan exospheric pulse-drive edge harmonic strictly during vacuum boost.
          var harmonic: f32 = 1.0;
          if (!reducedMotion) {
            harmonic = 0.94 + 0.06 * cos(in.uv.y * 16.0 - craft.state.w * 2.0);
          }
          let pulseCol = mix(vec3<f32>(0.24, 0.52, 1.25), vec3<f32>(0.68, 0.92, 1.45), smoothEdge);
          let pulseA = clamp(smoothEdge * pulseGlow * harmonic * 0.24, 0.0, 0.28);
          col = mix(col, pulseCol, pulseA / max(0.001, alpha + pulseA));
          alpha = clamp(alpha + pulseA * (1.0 - alpha), 0.0, 0.44);
        }

        // Exterior orbital wake shimmer (#1104), feathered smoothly
        // inside perimeter bounds and composited strictly BEHIND the opaque metallic canopy frame.
        if ((!C_USE_SPEC || C_HAS_WAKE) && orbitalWake > 0.002) {
          var wakeWave: f32 = 1.0;
          if (!reducedMotion) {
            wakeWave = 0.86 + 0.14 * sin((in.uv.y * 10.0 + in.uv.x * aspect * 6.0) - craft.state.w * 1.8);
          }
          let wakeCol = mix(
            vec3<f32>(0.42, 0.86, 1.32),
            vec3<f32>(0.78, 0.58, 1.38),
            0.5 + 0.5 * sin(in.uv.y * 6.28318),
          );
          let wakeAlpha = clamp(smoothEdge * orbitalWake * wakeWave * 0.24, 0.0, 0.30);
          if (wakeAlpha > 0.002) {
            col = mix(col, wakeCol, wakeAlpha / max(0.001, alpha + wakeAlpha));
            alpha = clamp(alpha + wakeAlpha * (1.0 - alpha), 0.0, 0.48);
          }
        }
      }
    }

    if ((!C_USE_SPEC || C_HAS_WASH) && groundWash > 0.002 && in.uv.y < 0.12) {
      let lowY = 1.0 - smoothstep(0.0, 0.118, cy);
      let lowX = smoothstep(0.14, 0.48, abs(cx));
      let washAlpha = clamp(lowY * lowY * lowX * groundWash * washScale * 0.28, 0.0, 0.34);
      if (washAlpha > 0.002) {
        col = mix(col, sunlitWash, washAlpha / max(0.001, alpha + washAlpha));
        alpha = clamp(alpha + washAlpha * (1.0 - alpha), 0.0, 0.52);
      }
    }

    // 2. Cohesive chamfered cockpit canopy framing: nose bow + mitered A-pillar struts + slim header.
    let ss = evalShipShape(in.uv, ry, ax, mounted, aa);
    let sideDist = ss.sideDist;
    let noseH = ss.noseH;
    let pillarInner = ss.pillarInner;
    let dNose = ss.dNose;
    let dHeader = ss.dHeader;
    let dPillar = ss.dPillar;
    let openDist = ss.openDist;
    let frameMask = ss.frameMask;

    // Ultra-subtle inner canopy glass bevel catchlight hugging the inside of the mitered window opening.
    if (openDist > 0.0 && openDist < aa * 3.8 && mounted > 0.0) {
      let glassRim =
        smoothstep(0.0, aa * 1.4, openDist) *
        (1.0 - smoothstep(aa * 1.4, aa * 3.8, openDist)) *
        mounted;
      if (glassRim > 0.002) {
        let starCanopyGlint = sunKey * (0.30 + 0.55 * backRimWrap);
        let rimTint = mix(
          skyFill * 1.4 + starCanopyGlint + vec3<f32>(0.08, 0.14, 0.20),
          vec3<f32>(1.3, 0.62, 0.22),
          machGlow * 0.65,
        );
        let rimA = glassRim * (0.14 + 0.14 * sunVis + 0.18 * machGlow);
        col = mix(col, rimTint, rimA / max(0.001, alpha + rimA));
        alpha = clamp(alpha + rimA * (1.0 - alpha), 0.0, 0.985);
      }
    }

    if (frameMask > 0.002) {
      let bandCap = select(0.0, 1.0 - smoothstep(0.128, 0.138, in.uv.y), in.uv.y < 0.14);
      let noseMask = select(0.0, (1.0 - smoothstep(noseH - aa, noseH + aa, ry)) * bandCap, in.uv.y < 0.14);
      let pillarMask = 1.0 - smoothstep(pillarInner - aa, pillarInner + aa, sideDist);
      // Unified mitered chamfer bevel along the entire window perimeter.
      let frameDepth = max(-openDist, 0.0);
      let bevel = 1.0 - smoothstep(0.0, 0.011, frameDepth);
      let isPillarDominant = select(0.0, 1.0, dPillar <= min(dNose, dHeader));
      let isHeaderDominant = select(0.0, 1.0, dHeader < dNose && dHeader < dPillar);
      let isNoseDominant = 1.0 - max(isPillarDominant, isHeaderDominant);

      let sideSign = select(1.0, -1.0, in.uv.x < 0.5);
      let nX = sideSign * (bevel * isPillarDominant * 0.65 + isNoseDominant * clamp(ax * 0.45, 0.0, 0.22));
      let nY = bevel * (isNoseDominant * 0.78 - isHeaderDominant * 0.76) + (1.0 - bevel) * 0.12;
      let nZ = mix(0.95, 0.55, bevel);
      let hullN = vec3<f32>(nX, nY, nZ);

      // Dark matte-satin aerospace titanium with crisp machined panel grooves on the nose bow.
      var panelGroove: f32 = 0.0;
      if (noseMask > 0.002) {
        panelGroove = noseMask * (1.0 - smoothstep(0.0012, 0.0030, abs(ax - 0.165))) * smoothstep(0.0, 0.055, ry);
      }
      var strutRib: f32 = 0.0;
      if (pillarMask > 0.002) {
        strutRib = pillarMask * (1.0 - smoothstep(0.002, 0.0045, abs(fract(in.uv.y * 5.0) - 0.5)));
      }
      var albedo = mix(
        vec3<f32>(0.026, 0.032, 0.044),
        vec3<f32>(0.052, 0.062, 0.078),
        bevel * 0.75,
      );
      albedo *= (1.0 - panelGroove * 0.55 - strutRib * 0.30);

      var hullLit = shadeCraftMetal(
        albedo,
        hullN,
        mix(0.42, 0.20, bevel),
        0.72,
        sunL,
        sunH,
        backRimWrap,
        sunKey,
        skyFill,
        groundBounce,
        bevel * 0.42,
      );

      // Exterior Mach plasma / vacuum pulse-drive rim bounce onto outer canopy chamfer bevels.
      hullLit += vec3<f32>(1.45, 0.58, 0.18) * (bevel * machGlow * 0.28);
      hullLit += vec3<f32>(0.38, 0.76, 1.35) * (bevel * pulseGlow * 0.22);

      // Recessed dual-segment nose capacitor & boost trim bar + attitude center pip.
      if (noseMask > 0.002) {
        let barAccent = mix(craft.accent.rgb, vec3<f32>(0.55, 0.85, 1.45), pulseGlow * 0.65);
        let bar = evalEnergyBar(ax, ry - (noseH - 0.020), 0.112, 0.0044, energy, boost, barAccent, aa);
        hullLit = mix(hullLit, bar.rgb, bar.a * noseMask);

        if (ax < 0.0034) {
          let attPip =
            noseMask *
            (1.0 - smoothstep(0.0018, 0.0034, ax)) *
            (1.0 - smoothstep(0.0042, 0.0070, abs(ry - (noseH - 0.009))));
          hullLit = mix(hullLit, barAccent * 0.9 + vec3<f32>(0.22), attPip * 0.75);
        }
      }

      // Composite crisp opaque cockpit frame IN FRONT OF exterior Mach/orbital/pulse/wash layers.
      let hullAlpha = clamp(frameMask * 0.99, 0.0, 0.99);
      col = mix(col, hullLit, hullAlpha);
      alpha = clamp(hullAlpha + alpha * (1.0 - hullAlpha), 0.0, 0.99);
    }
  }

  if (alpha <= 0.002) {
    discard;
  }
  return vec4<f32>(hdrClampCraft(col), alpha);
}

fn evalCraftTrailAlphaAndCore(
  localUv: vec2<f32>,
  rawAlpha: f32,
  phaseS: f32,
  reducedMotion: bool,
  isSlip: bool,
) -> vec2<f32> {
  if (isSlip) {
    let peak = -rawAlpha;
    let v = localUv.y;
    let v2 = v * v;
    if (v2 >= 1.0) {
      return vec2<f32>(0.0);
    }
    let u = localUv.x;
    let longTaper = smoothstep(-1.0, -0.32, u) * (1.0 - smoothstep(0.12, 1.0, u));
    if (peak * longTaper <= 0.002) {
      return vec2<f32>(0.0);
    }
    let sheath = (1.0 - v2) * (1.0 - v2);
    let core = exp(-v2 * 11.0);
    let density = (sheath * 0.52 + core * 0.48) * longTaper;
    return vec2<f32>(clamp(peak * density, 0.0, 0.85), core * 0.55);
  }
  let d2 = dot(localUv, localUv);
  if (d2 >= 1.0) {
    return vec2<f32>(0.0);
  }
  var curl: f32 = 1.0;
  if (!reducedMotion) {
    curl = 0.86 + 0.14 * sin(localUv.x * 3.14159 + localUv.y * 2.0 + phaseS * 1.4);
  }
  let falloff = (1.0 - d2) * (1.0 - d2) * curl;
  return vec2<f32>(clamp(rawAlpha * falloff, 0.0, 0.85), 0.0);
}

struct TrailVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localUv: vec2<f32>,
  @location(1) @interpolate(flat, either) colorAlpha: vec4<f32>,
};

@vertex
fn vsTrail(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> TrailVOut {
  let inst = trails[iid];
  let corner = QUAD_CORNERS[vid % 6u];
  let local = corner * 2.0 - vec2<f32>(1.0);
  let aspect = max(0.35, craft.viewMeta.x);
  let tierId = select(i32(round(craft.tierAndMotion.x)), i32(C_TIER), C_USE_SPEC && C_TIER > 0u);
  let isSlipstream = select(
    inst.colorAlpha.a < 0.0,
    C_TRAIL_KIND == 1u,
    C_USE_SPEC && C_TRAIL_KIND != 0u,
  );

  var offset = local * inst.posScale.zw;
  if (isSlipstream && (tierId == 3 || tierId == 2)) {
    // Ship & flycycle boost slipstream ribbons: rotate along true perspective radial vector from center.
    let radialPx = vec2<f32>(inst.posScale.x * aspect, inst.posScale.y);
    let rLen = max(length(radialPx), 1e-4);
    let dirPx = radialPx / rLen;
    let perpPx = vec2<f32>(-dirPx.y, dirPx.x);
    let lenPx = inst.posScale.z * aspect;
    let thickPx = inst.posScale.w;
    let pPx = dirPx * (local.x * lenPx) + perpPx * (local.y * thickPx);
    offset = vec2<f32>(pPx.x / aspect, pPx.y);
  } else if (!isSlipstream && tierId == 2) {
    // Flycycle skim spray / dust wake: sweep outward from beneath the cowl flanks.
    let side = select(-1.0, 1.0, inst.posScale.x >= 0.0);
    let dirPx = normalize(vec2<f32>(side * 0.94, 0.34));
    let perpPx = vec2<f32>(-dirPx.y, dirPx.x);
    let lenPx = inst.posScale.z * aspect;
    let thickPx = inst.posScale.w;
    let pPx = dirPx * (local.x * lenPx) + perpPx * (local.y * thickPx);
    offset = vec2<f32>(pPx.x / aspect, pPx.y);
  }

  let p = inst.posScale.xy + offset;
  var out: TrailVOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.localUv = local;
  out.colorAlpha = inst.colorAlpha;
  return out;
}

@fragment
fn fsFrameMotion(in: FrameVOut) -> @location(0) vec2<f32> {
  let tierId = i32(round(craft.tierAndMotion.x));
  let mounted = craft.tierAndMotion.y;
  if (mounted <= 0.0 || (tierId != 2 && tierId != 3)) {
    discard;
  }
  let cx = in.uv.x - 0.5;
  let sr = in.rollSrWash.x;
  let cr = in.groundBounceCr.w;
  let hasRoll = abs(sr) > 1e-4;
  let rollShift = select(0.0, 0.026 * tanh((cx * sr * 0.62) / 0.026), hasRoll);
  let rx = select(cx, cx * cr - (in.uv.y - 0.045) * sr * 0.48, hasRoll);
  let ry = in.uv.y + rollShift;
  let ax = abs(rx);
  let aa = in.sunLAa.w;
  var hullMask: f32 = 0.0;
  if (tierId == 2) {
    if (in.uv.y >= 0.138) {
      discard;
    }
    hullMask = evalFlycycleShape(in.uv.y, rx, ry, ax, mounted, aa).bodyMask;
  } else {
    hullMask = evalShipShape(in.uv, ry, ax, mounted, aa).frameMask;
  }
  if (hullMask < 0.5) {
    discard;
  }
  return vec2<f32>(0.0, 0.0);
}

@fragment
fn fsFrameReactive(in: FrameVOut) -> @location(0) f32 {
  let tierId = i32(round(craft.tierAndMotion.x));
  let boost = craft.tierAndMotion.z;
  let cx = in.uv.x - 0.5;
  let cy = in.uv.y;
  if (tierId == 1) {
    if (boost <= 0.002 || cy >= 0.115 || abs(cx) <= 0.24) {
      discard;
    }
    let edgeX = smoothstep(0.24, 0.50, abs(cx));
    let edgeY = 1.0 - smoothstep(0.0, 0.115, cy);
    let a = clamp(edgeX * edgeY * edgeY * boost * 0.44, 0.0, 0.46);
    if (a <= 0.002) {
      discard;
    }
    return clamp(a * 1.6, 0.0, 0.9);
  }
  let mounted = craft.tierAndMotion.y;
  let aa = in.sunLAa.w;
  let sr = in.rollSrWash.x;
  let cr = in.groundBounceCr.w;
  let hasRoll = abs(sr) > 1e-4;
  let rollShift = select(0.0, 0.026 * tanh((cx * sr * 0.62) / 0.026), hasRoll);
  let rx = select(cx, cx * cr - (cy - 0.045) * sr * 0.48, hasRoll);
  let ry = cy + rollShift;
  let ax = abs(rx);
  var react: f32 = 0.0;
  if (tierId == 2) {
    if (in.uv.y >= 0.138) {
      discard;
    }
    let fs2 = evalFlycycleShape(in.uv.y, rx, ry, ax, mounted, aa);
    let edgeReact = select(0.0, 0.85, fs2.bodyMask > 0.02 && fs2.bodyMask < 0.98);
    let hullReact = select(edgeReact, 0.25, fs2.bodyMask >= 0.98);
    let visorReact = clamp(fs2.visorBand * 0.45, 0.0, 0.85);
    let washMix = max(craft.aero.w, craft.washAndSlip.x) * craft.washTint.w;
    let slip = craft.washAndSlip.y;
    var mistReact: f32 = 0.0;
    if (cy < 0.122 && abs(cx) > 0.16 && (washMix > 0.0 || slip > 0.0)) {
      let underY = 1.0 - smoothstep(0.0, 0.122, cy);
      let underX = smoothstep(0.16, 0.48, abs(cx));
      mistReact = clamp(underY * underY * underX * clamp(washMix * 0.26 + slip * 0.22, 0.0, 0.36) * 1.6, 0.0, 0.85);
    }
    react = max(hullReact, max(visorReact, mistReact));
  } else if (tierId == 3) {
    let ss = evalShipShape(in.uv, ry, ax, mounted, aa);
    let edgeReact = select(0.0, 0.85, ss.frameMask > 0.02 && ss.frameMask < 0.98);
    let rimReact = select(0.0, 0.80, ss.openDist > 0.0 && ss.openDist < aa * 3.8 && mounted > 0.0);
    let hullReact = select(max(edgeReact, rimReact), 0.25, ss.frameMask >= 0.98);
    let rimDrive = max(craft.aero.z, max(craft.washAndSlip.z, boost * (1.0 - clamp(craft.aero.y, 0.0, 1.0))));
    var glowReact: f32 = 0.0;
    if (rimDrive > 0.002) {
      let fx = 1.0 - smoothstep(0.0, 1.0, min(in.uv.x, 1.0 - in.uv.x) / 0.066);
      let fy = 1.0 - smoothstep(0.0, 1.0, min(in.uv.y / 0.112, (1.0 - in.uv.y) / 0.060));
      glowReact = clamp((1.0 - (1.0 - fx * fx) * (1.0 - fy * fy)) * rimDrive * 0.65, 0.0, 0.95);
    }
    if (craft.washAndSlip.x > 0.002 && in.uv.y < 0.12) {
      let lowY = 1.0 - smoothstep(0.0, 0.118, cy);
      let lowX = smoothstep(0.14, 0.48, abs(cx));
      glowReact = max(glowReact, clamp(lowY * lowY * lowX * craft.washAndSlip.x * craft.washTint.w * 0.45, 0.0, 0.85));
    }
    react = max(hullReact, glowReact);
  }
  if (react <= 0.002) {
    discard;
  }
  return react;
}

@fragment
fn fsTrail(in: TrailVOut) -> @location(0) vec4<f32> {
  let rawAlpha = in.colorAlpha.a;
  let reducedMotion = select(craft.state.z > 0.5, C_REDUCED_MOTION, C_USE_SPEC);
  let isSlip = select(rawAlpha < 0.0, C_TRAIL_KIND == 1u, C_USE_SPEC && C_TRAIL_KIND != 0u);
  if (isSlip) {
    let v2 = in.localUv.y * in.localUv.y;
    if (v2 >= 1.0) {
      discard;
    }
  }
  let res = evalCraftTrailAlphaAndCore(in.localUv, rawAlpha, craft.state.w, reducedMotion, isSlip);
  let a = res.x;
  if (a <= 0.002) {
    discard;
  }
  if (isSlip) {
    let coreMix = res.y;
    let ribbonCol = in.colorAlpha.rgb * (1.0 + 0.4 * coreMix) + vec3<f32>(0.12 * coreMix);
    return vec4<f32>(hdrClampCraft(ribbonCol), a);
  }
  return vec4<f32>(hdrClampCraft(in.colorAlpha.rgb), a);
}

@fragment
fn fsTrailReactive(in: TrailVOut) -> @location(0) f32 {
  let rawAlpha = in.colorAlpha.a;
  let a = evalCraftTrailAlphaAndCore(in.localUv, rawAlpha, craft.state.w, craft.state.z > 0.5, rawAlpha < 0.0).x;
  if (a <= 0.002) {
    discard;
  }
  return clamp(a * 1.6, 0.0, 0.95);
}
