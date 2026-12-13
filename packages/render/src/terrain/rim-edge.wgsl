// 3D extruded megastructure outer rim-edge fascia, chamfered parapet coping, stepped service shelf,
// and solid ribbed underside keel (issue #5487).
// Prepended with: FRAME_UNIFORMS_WGSL.
//
// Sits strictly outside |u| = widthM/2 (+2 m clearance) so it never z-fights with TerrainPass's
// watertight vertical rim skirt at u = +-widthM/2, and wraps underneath h = -rimSlabDepthM to
// close the underside of the ring cleanly from every viewing angle (inside, above, outside, below).

struct RimEdgeUniforms {
  // x: rimU_rel (camera-relative u of this rim boundary: +W/2 - camU or -W/2 - camU, m)
  // y: rimSign (+1.0 for North +W/2 rim, -1.0 for South -W/2 rim)
  // z: periodic s-phase anchor in [0, 4096) m (matches terrain.wgsl 4096 m detail lattice)
  // w: sReachM (half-length along s, m)
  geom: vec4<f32>,
  // x: rimSlabDepthM (foundation thickness below h = 0, m)
  // y: flangeM (outward horizontal thickness of parapet/fascia, m)
  // z: undersideSpanM (inward span of solid underside hull deck, m)
  // w: copingTopH (elevation of parapet coping top above h = 0, m)
  dims: vec4<f32>,
  // x: Option B O'Neill window bandPairs (0 on open rings & Option A)
  // y: bandPairs / circumferenceM (0 on open rings & Option A)
  // z: isCapped (1.0 when ends === 'caps', 0.0 on open rings)
  // w: atmosphere density (> 0 when air exists)
  habitat: vec4<f32>,
  // xyz: linear atmosphere tintRGB, w: unused
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rim: RimEdgeUniforms;

struct RimVIn {
  // x: signed exponential s-coord in [-1, 1], y: profile index (0..8), z: profile normal uOut, w: profile normal h
  @location(0) posInfo: vec4<f32>,
  // x: normalized uOut factor (in multiples of flangeM; negative = underside return in undersideSpanM)
  // y: normalized h factor (positive = copingTopH, negative = -rimSlabDepthM fraction)
  // z: profile V coordinate (for horizontal banding / seams), w: flags (1 = underside return)
  @location(1) profInfo: vec4<f32>,
};

struct RimVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  // x: world periodic s (m), y: elevation h (m), z: uOut (m), w: profile V
  @location(1) rimCoord: vec4<f32>,
  // xyz: geometric outward normal in local ring tangent frame (s, u, h), w: cylinder cosTheta
  @location(2) localNAndCos: vec4<f32>,
  // x: cylinder sinTheta, y: sBandCoord (Option B window cutout), z: underside mask, w: coping top mask
  @location(3) aux: vec4<f32>,
};

struct RimPrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) prevClip: vec4<f32>,
  @location(1) worldN: vec3<f32>,
  @location(2) sBandCoord: f32,
};

struct RimPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

const RIM_HDR_CAP: f32 = 32.0;

fn rimSincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

fn rimHash2(a: f32, b: f32) -> f32 {
  var h = bitcast<u32>(i32(floor(a))) * 0x9e3779b1u;
  h = (h ^ (bitcast<u32>(i32(floor(b))) * 0x85ebca77u)) * 0xc2b2ae3du;
  h = h ^ (h >> 15u);
  h = h * 0x2c1b3c6du;
  h = h ^ (h >> 12u);
  return f32(h >> 8u) * (1.0 / 16777216.0);
}

// Anti-aliased periodic band centered at multiples of `period` with total width `bandW`.
fn rimBandAA(coord: f32, period: f32, bandW: f32, fw: f32) -> f32 {
  let halfP = 0.5 * period;
  let rel = abs(coord - period * floor(coord / period + 0.5));
  let halfW = 0.5 * bandW;
  let edge = max(fw * 1.15, 0.08);
  let cov = 1.0 - smoothstep(halfW - edge, halfW + edge, rel);
  let fade = 1.0 - smoothstep(period * 0.25, period * 0.70, fw);
  return mix(bandW / period, cov, fade);
}

// Signed beveled rib slope (-1 on -coord flank, +1 on +coord flank, 0 on flat top/valley).
fn rimBevelSlope(coord: f32, period: f32, topHalfW: f32, bevelW: f32, fw: f32) -> vec2<f32> {
  let rel = coord - period * floor(coord / period + 0.5);
  let a = abs(rel);
  let fade = 1.0 - smoothstep(period * 0.22, period * 0.62, fw);
  let outer = topHalfW + bevelW;
  let fwSafe = max(fw * 0.9, 0.08);
  let mask = (1.0 - smoothstep(outer - fwSafe, outer + fwSafe, a)) * fade;
  let onBevel = smoothstep(topHalfW - fwSafe, topHalfW + fwSafe, a) * mask;
  let slope = select(-1.0, 1.0, rel >= 0.0) * onBevel;
  return vec2<f32>(mask, slope);
}

fn rimOctEncode(n: vec3<f32>) -> vec2<f32> {
  let invL1 = 1.0 / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6);
  var p = n.xy * invL1;
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sy = select(-1.0, 1.0, p.y >= 0.0);
    p = (vec2<f32>(1.0) - abs(p.yx)) * vec2<f32>(sx, sy);
  }
  return clamp(p * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
}

fn computeRimVert(in: RimVIn) -> RimVOut {
  let sNorm = in.posInfo.x;
  let sAbs = abs(sNorm);
  // Exponential stretch along s: fine ~25 m density near the camera, smooth reach to +-sReachM.
  let sReach = rim.geom.w;
  let ds = sign(sNorm) * sReach * ((exp(sAbs * 5.2) - 1.0) / (exp(5.2) - 1.0));

  let rimSign = rim.geom.y;
  let slabDepth = rim.dims.x;
  let flange = rim.dims.y;
  let underSpan = rim.dims.z;
  let copingTopH = rim.dims.w;

  let isUnderside = in.profInfo.w > 0.5;
  let uOut = select(in.profInfo.x * flange, -in.profInfo.x * underSpan, isUnderside);
  let elevM = select(in.profInfo.y * slabDepth, in.profInfo.y * copingTopH, in.profInfo.y >= 0.0);
  // Point 0 sits horizontally at uOut = 0 (meeting TerrainPass's vertical rim skirt at 90 deg
  // with zero coplanar overlap), while outer walls (Points 2..5) stand >= 0.8 * flange outside.
  let du = rim.geom.x + rimSign * uOut;
  let finalH = elevM;

  let R = max(1000.0, frame.ring.x);
  let camH = frame.cameraRing.z;
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = rimSincSafe(theta);
  let s2 = rimSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    ds * s1 - finalH * sinTheta,
    du,
    (finalH - camH) + ds * (s2 * sinHalf) - 2.0 * finalH * (sinHalf * sinHalf),
  );

  // Local tangent-frame outward normal (0, rimSign * nOut, nH).
  let localN = normalize(vec3<f32>(0.0, rimSign * in.posInfo.z, in.posInfo.w));
  let sBandCoord = select(
    0.0,
    frame.cameraRing.w * rim.habitat.x + ds * rim.habitat.y,
    rim.habitat.x > 0.0,
  );
  let copingMask = select(0.0, 1.0, in.posInfo.y <= 1.5);

  var out: RimVOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.rimCoord = vec4<f32>(rim.geom.z + ds, finalH, uOut, in.profInfo.z);
  out.localNAndCos = vec4<f32>(localN, cosTheta);
  out.aux = vec4<f32>(sinTheta, sBandCoord, select(0.0, 1.0, isUnderside), copingMask);
  return out;
}

@vertex
fn vsRim(in: RimVIn) -> RimVOut {
  return computeRimVert(in);
}

@vertex
fn vsRimPrepass(in: RimVIn) -> RimPrepassVOut {
  let base = computeRimVert(in);
  let ln = base.localNAndCos.xyz;
  let c = base.localNAndCos.w;
  let s = base.aux.x;
  var out: RimPrepassVOut;
  out.pos = base.pos;
  out.prevClip = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  out.worldN = normalize(vec3<f32>(ln.x * c - ln.z * s, ln.y, ln.x * s + ln.z * c));
  out.sBandCoord = base.aux.y;
  return out;
}

@fragment
fn fsRimPrepass(in: RimPrepassVOut) -> RimPrepassOut {
  if (rim.habitat.x > 0.0) {
    let wPhase = fract(in.sBandCoord);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevClip.w > 1e-6) {
    let prevNdc = in.prevClip.xy / in.prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }
  var out: RimPrepassOut;
  out.normalRoughness = vec4<f32>(rimOctEncode(normalize(in.worldN)), 0.52, 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fsRim(in: RimVOut) -> @location(0) vec4<f32> {
  // Derivatives in uniform control flow before any conditional discard.
  let sWorld = in.rimCoord.x;
  let elevM = in.rimCoord.y;
  let uOut = in.rimCoord.z;
  let fwS = max(fwidth(sWorld), 0.12);
  let fwH = max(fwidth(elevM), 0.12);
  let fwU = max(fwidth(uOut), 0.12);

  if (rim.habitat.x > 0.0) {
    let wPhase = fract(in.aux.y);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }

  let slabDepth = max(rim.dims.x, 120.0);
  let depthFrac = clamp(-elevM / slabDepth, 0.0, 1.0);
  let geomN = normalize(in.localNAndCos.xyz);
  let isWall = abs(geomN.y) > 0.35;
  let isUnderside = geomN.z < -0.55 || in.aux.z > 0.5;
  let isCopingTop = geomN.z > 0.55;

  // Repeating structural megastructure architecture (aligned to terrain.wgsl 4096 m lattice):
  // - Primary vertical buttresses every 256 m (44 m wide, 9 m beveled flanks)
  // - Secondary stiffener ribs every 64 m (9 m wide, 2 m beveled flanks)
  // - Horizontal girder courses & recessed service galleries every 96 m vertically
  // - Modular composite/alloy hull plating (32 m x 24 m staggered plates)
  let pier = rimBevelSlope(sWorld, 256.0, 13.0, 9.0, fwS);
  let rib = rimBevelSlope(sWorld, 64.0, 2.6, 2.0, fwS);
  let vSeam = rimBandAA(sWorld, 32.0, 0.70, fwS);
  let hGallery = rimBevelSlope(elevM + 24.0, 96.0, 7.0, 5.5, fwH);
  let hSeam = rimBandAA(elevM, 24.0, 0.55, fwH);
  let uRib = rimBandAA(uOut, 48.0, 3.0, fwU);
  let uSeam = rimBandAA(uOut, 16.0, 0.45, fwU);

  // Staggered per-panel alloy tonal & roughness variation (fades out cleanly once sub-pixel).
  let rowIdx = floor(elevM / 24.0);
  let colIdx = floor((sWorld + (rowIdx - 2.0 * floor(rowIdx * 0.5)) * 16.0) / 32.0);
  let cellFade = 1.0 - smoothstep(12.0, 48.0, max(fwS, fwH));
  let pHash = rimHash2(colIdx, rowIdx);
  let panelTone = mix(1.0, 0.78 + 0.44 * pHash, cellFade);
  let weatheredPatch = select(0.0, 1.0, pHash > 0.82) * cellFade;

  // Base weathered titanium-basalt composite alloy palette (linear PBR, harmonized with terrain.wgsl rim face).
  var albedo = vec3<f32>(0.135, 0.148, 0.168) * panelTone;
  albedo = mix(albedo, vec3<f32>(0.195, 0.182, 0.165), weatheredPatch * 0.65);
  var roughness: f32 = mix(0.46, 0.64, pHash * cellFade);
  var localN = geomN;
  var ao: f32 = 1.0;
  var emit = vec3<f32>(0.0);

  if (isWall) {
    // Primary buttress piers & secondary vertical ribs perturb normal along +-s.
    let pierMask = pier.x;
    let ribMask = rib.x * (1.0 - pierMask * 0.8);
    albedo = mix(albedo, vec3<f32>(0.195, 0.208, 0.230), pierMask * 0.78);
    albedo = mix(albedo, vec3<f32>(0.165, 0.178, 0.198), ribMask * 0.55);
    roughness = mix(roughness, 0.34, max(pierMask * 0.75, ribMask * 0.45));

    let sTilt = pier.y * 0.65 + rib.y * 0.36 * (1.0 - pierMask);
    let hTilt = hGallery.y * 0.50 * (1.0 - pierMask * 0.55);
    localN = normalize(vec3<f32>(localN.x + sTilt, localN.y, localN.z + hTilt));

    // Recessed expansion seams & deeply shadowed service gallery troughs.
    let galleryTrough = hGallery.x * (1.0 - pierMask * 0.75);
    let seamDark = max(vSeam * 0.48, hSeam * 0.50);
    ao *= (1.0 - seamDark) * (1.0 - galleryTrough * 0.68);

    // Subtle shadowed recess flank right next to primary buttresses.
    let pierEdgeCrevice = rimBandAA(sWorld - 24.0, 256.0, 5.0, fwS) + rimBandAA(sWorld + 24.0, 256.0, 5.0, fwS);
    ao *= 1.0 - clamp(pierEdgeCrevice, 0.0, 1.0) * 0.42;

    // Sparse recessed maintenance gallery light slits between primary piers (subtle scale cue).
    let bayMask = (1.0 - pierMask) * smoothstep(0.30, 0.82, galleryTrough);
    let slit = rimBandAA(sWorld + 128.0, 256.0, 18.0, fwS) * rimBandAA(elevM + 24.0, 96.0, 2.8, fwH);
    let bayHash = rimHash2(floor((sWorld + 128.0) / 256.0), floor((elevM + 24.0) / 96.0));
    let litBay = select(0.0, 1.0, bayHash > 0.54);
    let slitFade = 1.0 - smoothstep(24.0, 120.0, max(fwS, fwH));
    emit += vec3<f32>(1.05, 0.60, 0.24) * (bayMask * slit * litBay * slitFade * 0.38);
  }

  if (isCopingTop) {
    // Chamfered rim parapet coping deck: weathered titanium-slate deck plates with transverse ribs.
    albedo = mix(vec3<f32>(0.21, 0.222, 0.244), vec3<f32>(0.13, 0.142, 0.160), max(pier.x * 0.5, uRib * 0.45)) * panelTone;
    let deckSeams = max(vSeam * 0.48, uSeam * 0.42);
    ao *= 1.0 - deckSeams;
    roughness = mix(0.36, 0.54, deckSeams);
    localN = normalize(vec3<f32>(localN.x + pier.y * 0.28 + rib.y * 0.14, localN.y, localN.z));
  }

  if (isUnderside) {
    // Solid shadowed underside hull deck matching HullPass structural girder language (512 m / 64 m).
    let girderS = rimBandAA(sWorld, 512.0, 12.0, fwS);
    let girderU = rimBandAA(uOut, 512.0, 12.0, fwU);
    let ribS = rimBandAA(sWorld, 64.0, 2.6, fwS);
    let girder = max(girderS, girderU);
    albedo = mix(vec3<f32>(0.10, 0.11, 0.128), vec3<f32>(0.065, 0.072, 0.088), max(girder, ribS * 0.65));
    albedo *= 1.0 - max(vSeam, uSeam) * 0.42;
    roughness = mix(0.56, 0.36, girder);
    ao *= 0.38;
  } else {
    // Progressive keel shadowing toward the bottom of the foundation slab.
    let keelShade = 1.0 - smoothstep(0.58, 1.0, depthFrac) * 0.60;
    ao *= keelShade;
  }

  // Rotate local normal onto the curved ring cylinder.
  let cosTheta = in.localNAndCos.w;
  let sinTheta = in.aux.x;
  let N = normalize(vec3<f32>(
    localN.x * cosTheta - localN.z * sinTheta,
    localN.y,
    localN.x * sinTheta + localN.z * cosTheta,
  ));

  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = max(frame.sunColor.rgb, vec3<f32>(0.0));
  let ndotl = max(dot(N, L), 0.0);

  let dist2 = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(dist2, 1e-6));
  let V = -in.camRelPos * invDist;
  let H = normalize(L + V);
  let ndoth = max(dot(N, H), 0.0);

  // Metallic-alloy Blinn-Phong specular highlight on chamfered coping & structural ribs.
  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4 && ndoth > 1e-4) {
    let r2 = roughness * roughness;
    let shininess = mix(96.0, 8.0, r2);
    let specWeight = mix(0.42, 0.05, roughness);
    spec = sunCol * (pow(ndoth, shininess) * specWeight * sunVis);
  }

  // Warm sun + cool arch/sky ambient hemisphere + subtle underside starlight floor.
  let hasAir = select(0.0, 1.0, rim.habitat.w > 0.0);
  let skyTint = mix(vec3<f32>(0.24, 0.33, 0.48), max(rim.tint.xyz * 0.9, vec3<f32>(0.12, 0.18, 0.28)), 0.35 * hasAir);
  let skyFill = skyTint * (0.18 + 0.82 * sunVis) * (0.58 + 0.42 * ndotl);
  let archBounce = vec3<f32>(0.12, 0.15, 0.21) * (0.20 + 0.80 * sunVis);
  let voidFloor = vec3<f32>(0.022, 0.028, 0.040);
  let hemi = mix(voidFloor, mix(archBounce, skyFill, 0.5 + 0.5 * N.z), 0.5 + 0.5 * clamp(N.z + 0.45, -1.0, 1.0));

  let diffuse = albedo * sunCol * (ndotl * sunVis * 2.15);
  let rawRgb = albedo * hemi * ao + (diffuse + spec) * (0.55 + 0.45 * ao) + emit;

  // Finite HDR cap matching TerrainPass (`TERRAIN_HDR_CAP = 32.0`).
  let okRgb = (rawRgb >= vec3<f32>(0.0)) & (rawRgb <= vec3<f32>(1e20));
  let clampedRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(RIM_HDR_CAP), rawRgb > vec3<f32>(1e20)),
    rawRgb,
    okRgb,
  );
  let peak = max(clampedRgb.r, max(clampedRgb.g, clampedRgb.b));
  let safeOut = clampedRgb * (min(peak, RIM_HDR_CAP) / max(peak, 1e-6));
  return vec4<f32>(safeOut, 1.0);
}
