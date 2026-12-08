// First-person personal craft framing, boost plumes, Mach shimmer, and skim trails (#331).
// Composed with FRAME_UNIFORMS_WGSL so anodized cowls and canopy struts share live ring sun lighting.
// Draws strictly within perimeter strips (<= 14% bottom occlusion) and coalesces into sharedColorPass.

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
  reserved0: vec4<f32>,
  reserved1: vec4<f32>,
};

struct CraftTrailInstance {
  // xy: center NDC, zw: half-size NDC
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

@vertex
fn vsFrame(@builtin(vertex_index) vid: u32) -> FrameVOut {
  let rectIdx = min(vid / 6u, 3u);
  let corner = QUAD_CORNERS[vid % 6u];
  let r = PERIMETER_RECTS[rectIdx];
  let uv = vec2<f32>(mix(r.x, r.z, corner.x), mix(r.y, r.w, corner.y));
  var out: FrameVOut;
  out.pos = vec4<f32>(uv.x * 2.0 - 1.0, uv.y * 2.0 - 1.0, 0.0, 1.0);
  out.uv = uv;
  return out;
}

@fragment
fn fsFrame(in: FrameVOut) -> @location(0) vec4<f32> {
  let tierId = i32(round(craft.tierAndMotion.x));
  let mounted = craft.tierAndMotion.y;
  let boost = craft.tierAndMotion.z;
  let roll = craft.tierAndMotion.w;
  let machGlow = craft.aero.z;
  let skim = craft.aero.w;
  let energy = craft.state.y;
  let reducedMotion = craft.state.z > 0.5;
  let aspect = max(0.35, craft.viewMeta.x);

  // Subtle sun-driven metallic rim tint shared from FrameUniforms (rule 11).
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunKey = frame.sunColor.rgb * (0.28 + 0.72 * sunVis);
  let skyFill = vec3<f32>(0.10, 0.14, 0.20) * (0.35 + 0.65 * sunVis);

  // Rotate coordinates gently about bottom-center pivot by visual roll angle.
  let cx = in.uv.x - 0.5;
  let cy = in.uv.y;
  let cr = cos(roll);
  let sr = sin(roll);
  let rx = cx * cr - cy * sr;
  let ry = cx * sr + cy * cr;
  let ax = abs(rx);

  var col = vec3<f32>(0.0);
  var alpha: f32 = 0.0;

  if (tierId == 1) {
    // 'suit': zero foreground frame; peripheral bottom-edge thrust warmth strictly while boosting.
    let edgeMask = smoothstep(0.18, 0.50, abs(cx));
    let bottomMask = 1.0 - smoothstep(0.0, 0.12, cy);
    let glow = edgeMask * bottomMask * boost;
    col = craft.accent.rgb * (1.15 + 0.35 * sunVis);
    alpha = clamp(glow * 0.42, 0.0, 0.45);
  } else if (tierId == 2) {
    // 'flycycle': sleek anodized twin-spar lower-rim cowl + energy trim LED notch (<= 14% bottom).
    let cowlHeight = 0.095 - ax * ax * 0.22;
    let cowlMask = (1.0 - smoothstep(cowlHeight - 0.008, cowlHeight + 0.005, ry)) *
      (1.0 - smoothstep(0.42, 0.49, ax));

    // Twin swept wind-vanes flanking the nose cowl, tapered smoothly inside the 14% bottom band.
    let vaneCenter = 0.27 + ry * 0.65;
    let vaneDist = abs(ax - vaneCenter);
    let bandFade = 1.0 - smoothstep(0.112, 0.136, in.uv.y);
    let vaneMask = (1.0 - smoothstep(0.012, 0.022, vaneDist)) *
      smoothstep(0.015, 0.04, ry) * (1.0 - smoothstep(0.095, 0.125, ry)) * bandFade;

    let bodyMask = clamp(max(cowlMask * bandFade, vaneMask * 0.92), 0.0, 1.0) * mounted;
    if (bodyMask > 0.002) {
      let rimLight = smoothstep(cowlHeight - 0.022, cowlHeight, ry) * 0.55;
      let panelGrad = 0.55 + 0.45 * clamp(ry / 0.10, 0.0, 1.0);
      let metalBase = vec3<f32>(0.032, 0.042, 0.056) * panelGrad;
      let metalLit = metalBase * (skyFill * 2.2 + sunKey * 0.9) + sunKey * (rimLight * 0.16);

      // Sleek energy trim LED notch centered along the cowl lip.
      let ledHalfW = 0.08 * clamp(energy, 0.05, 1.0);
      let ledMask = (1.0 - smoothstep(ledHalfW - 0.006, ledHalfW + 0.006, ax)) *
        (1.0 - smoothstep(0.003, 0.009, abs(ry - (cowlHeight - 0.014))));
      let ledCol = craft.accent.rgb * (1.2 + boost * 1.1);

      col = mix(metalLit, ledCol, clamp(ledMask, 0.0, 1.0));
      alpha = clamp(bodyMask * 0.96, 0.0, 0.96);
    }

    // Soft peripheral skim mist & boost underglow along the lower rim corners.
    let underGlow = (1.0 - smoothstep(0.0, 0.13, cy)) * smoothstep(0.16, 0.48, abs(cx));
    let mistAlpha = underGlow * clamp(skim * 0.24 + boost * 0.22, 0.0, 0.36);
    if (mistAlpha > 0.002) {
      let mistCol = mix(craft.accent.rgb, craft.skimTint.rgb, clamp(skim, 0.0, 1.0));
      col = mix(col, mistCol, mistAlpha / max(0.001, alpha + mistAlpha));
      alpha = clamp(alpha + mistAlpha * (1.0 - alpha), 0.0, 0.96);
    }
  } else if (tierId == 3) {
    // 'ship': minimal chamfered canopy corner struts + nose bow tint + atmospheric Mach glow.
    // 1. Nose bow lower lip (<= 10.5% bottom center, chamfered down toward corners).
    let noseH = 0.088 - ax * ax * 0.14;
    let noseMask = (1.0 - smoothstep(noseH - 0.007, noseH + 0.005, ry)) *
      (1.0 - smoothstep(0.122, 0.138, in.uv.y));

    // 2. Minimal dark chamfered upper canopy header & angled corner struts strictly inside perimeter.
    let topEdge = smoothstep(0.955, 0.972, in.uv.y);
    let sideDist = min(in.uv.x, 1.0 - in.uv.x);
    let cornerSlope = sideDist + (1.0 - in.uv.y) * 0.065;
    let upperStrut = (1.0 - smoothstep(0.022, 0.036, cornerSlope)) * smoothstep(0.55, 0.72, in.uv.y);
    let lowerStrut = (1.0 - smoothstep(0.016, 0.028, sideDist + in.uv.y * 0.08)) *
      (1.0 - smoothstep(0.28, 0.42, in.uv.y));
    let frameMask = clamp(max(max(noseMask, topEdge * 0.88), max(upperStrut, lowerStrut)), 0.0, 1.0) * mounted;

    if (frameMask > 0.002) {
      let bevel = smoothstep(noseH - 0.018, noseH, ry) * noseMask +
        smoothstep(0.945, 0.965, in.uv.y) * 0.4;
      let hull = vec3<f32>(0.024, 0.030, 0.042) * (skyFill * 2.0 + sunKey * 0.75) +
        sunKey * (bevel * 0.11);
      // Center nose energy bar (subtle cyan->amber trim).
      let barW = 0.11 * clamp(energy, 0.04, 1.0);
      let barMask = (1.0 - smoothstep(barW - 0.006, barW + 0.006, ax)) *
        (1.0 - smoothstep(0.0025, 0.007, abs(ry - (noseH - 0.015))));
      col = mix(hull, craft.accent.rgb * (1.05 + boost * 0.9), barMask);
      alpha = clamp(frameMask * 0.96, 0.0, 0.96);
    }

    // 3. Atmospheric Mach compression shimmer (exact 0 in vacuum as airDensity -> 0),
    //    feathered strictly inside the perimeter strip bounds so no inner seam ever appears.
    if (machGlow > 0.002) {
      let edgeX = smoothstep(0.425, 0.50, abs(cx));
      let edgeY = max(1.0 - smoothstep(0.0, 0.125, cy), smoothstep(0.935, 1.0, in.uv.y));
      let shimmerWave = select(
        0.92 + 0.08 * sin(in.uv.x * aspect * 14.0 + craft.state.w * 2.4),
        1.0,
        reducedMotion,
      );
      let machMask = max(edgeX, edgeY) * machGlow * shimmerWave;
      let machCol = vec3<f32>(1.35, 0.62, 0.24) * (0.85 + 0.45 * boost);
      let machAlpha = clamp(machMask * 0.30, 0.0, 0.36);
      col = mix(col, machCol, machAlpha / max(0.001, alpha + machAlpha));
      alpha = clamp(alpha + machAlpha * (1.0 - alpha), 0.0, 0.96);
    }
  }

  if (alpha <= 0.002) {
    discard;
  }
  return vec4<f32>(col, alpha);
}

struct TrailVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localUv: vec2<f32>,
  @location(1) colorAlpha: vec4<f32>,
};

@vertex
fn vsTrail(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> TrailVOut {
  let inst = trails[iid];
  let corner = QUAD_CORNERS[vid % 6u];
  let local = corner * 2.0 - vec2<f32>(1.0);
  let p = inst.posScale.xy + local * inst.posScale.zw;
  var out: TrailVOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.localUv = local;
  out.colorAlpha = inst.colorAlpha;
  return out;
}

@fragment
fn fsTrail(in: TrailVOut) -> @location(0) vec4<f32> {
  // Smooth Gaussian-like elongated ribbon falloff with zero harsh edges.
  let d2 = dot(in.localUv, in.localUv);
  if (d2 >= 1.0) {
    discard;
  }
  let falloff = (1.0 - d2) * (1.0 - d2);
  let a = clamp(in.colorAlpha.a * falloff, 0.0, 0.85);
  if (a <= 0.002) {
    discard;
  }
  return vec4<f32>(in.colorAlpha.rgb, a);
}
