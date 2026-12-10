// Instanced No Man's Sky-inspired coastal & highland starship landing pads with animated
// concentric holographic approach funnels (`?flags=starship-docks`, order 232).
// Prepended by `pass.ts` with f16/f32 type aliases (`sd_f16`, `sd_v2..sd_v4`), FRAME_UNIFORMS_WGSL,
// and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call coalesced into `sharedColorPass` when writable depth is attached
//   (reversed-Z `depthCompare: 'greater'`, `depthWriteEnabled: true`, outward CW winding
//   `frontFace: 'cw', cullMode: 'back'`).
// - Downward-cascading holographic approach pulses & beacon strobes scale strictly by
//   `motionScale` (`0.0` under `reducedMotion` -> exact 0-px freeze) and intensify cleanly
//   as an approaching craft nears within 320 m (`approachFactor`).
// - Zero scale shrinking across 2.6 km range (smooth IGN screen-door dither fade in outer 20%);
//   zero `pow()`, zero `dpdx`/`dpdy`/`fwidth`, zero barriers.

struct StarshipDocksParams {
  // x: animTimeS (wrapped [0, 1024)), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: drawDistanceM, w: reserved
  config: vec4<f32>,
};

struct StarshipDockInstance {
  // xyz: camera-relative tangent ds, du, deckGroundH (m); w: deck radiusM
  posScale: vec4<f32>,
  // x: yawRad, y: approachFactor [0..1], z: distFade [0..1], w: padPhase [0..1]
  orientApproach: vec4<f32>,
  // rgb: linear metallic deck/pedestal albedo, w: funnelHeightScale [0.35..1.0]
  hullFunnel: vec4<f32>,
  // rgb: luminous hologram & deck inlay accent color, w: beaconSlot [0..1]
  holoBeacon: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sdParams: StarshipDocksParams;
@group(0) @binding(2) var<storage, read> sdDocks: array<StarshipDockInstance>;

struct VIn {
  // xyz: local pad coordinates (unit radius deck, z up), w: zoneParam [0..1]
  @location(0) posZone: vec4<f32>,
  // xyz: outward CW unit normal, w: matBand [0..1]
  @location(1) normBand: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: distFade
  @location(0) normFade: sd_v4,
  // rgb: linear metallic/deck albedo, w: metallic factor [0..1]
  @location(1) albedoMetal: sd_v4,
  // rgb: self-lit hologram/beacon/inlay emissive, w: holoMask [0..1]
  @location(2) emissiveHolo: sd_v4,
  @location(3) camRelPos: vec3<f32>,
};

const STARSHIP_DOCKS_HDR_CAP: f32 = 8.0;

fn sdIgnDither(fragXY: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
}

// Hue-preserving NaN-safe HDR clamp at the single starship-dock fragment exit.
fn clampStarshipDockHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= STARSHIP_DOCKS_HDR_CAP) {
    return finite;
  }
  return finite * (STARSHIP_DOCKS_HDR_CAP / peak);
}

@vertex
fn vsStarshipDock(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let dock = sdDocks[instIdx];
  let distFade = clamp(dock.orientApproach.z, 0.0, 1.0);

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let radiusM = max(4.0, dock.posScale.w);
  let yaw = dock.orientApproach.x;
  let approach = clamp(dock.orientApproach.y, 0.0, 1.0);
  let padPhase = dock.orientApproach.w;
  let funnelScale = clamp(dock.hullFunnel.w, 0.35, 1.0);

  let animTime = sdParams.config.x;
  let motionScale = clamp(sdParams.config.y, 0.0, 1.0);
  let zone = clamp(in.posZone.w, 0.0, 1.0);
  let matBand = clamp(in.normBand.w, 0.0, 1.0);

  var lp = in.posZone.xyz;
  var holoPulse: f32 = 1.0;

  // Concentric holographic approach funnel guide rings (zone >= 0.50):
  // downward-cascading pulse wave beckons approaching craft cleanly into the landing deck.
  if (zone >= 0.5) {
    let ringLevel = clamp((zone - 0.5) * 2.0, 0.0, 1.0);
    let waveArg = (ringLevel * 5.2 + animTime * 4.4 * motionScale + padPhase * 6.2831853);
    let wave = 0.5 + 0.5 * sin(waveArg);
    let staticGlow = 0.88 - 0.16 * ringLevel;
    let activeGlow = (0.58 + 0.72 * wave) * (1.0 + 0.45 * approach);
    holoPulse = mix(staticGlow * (1.0 + 0.3 * approach), activeGlow, motionScale);

    // Subtle harmonic hover breathing along radial & vertical funnel axis (frozen when reducedMotion).
    let radialBreath = 1.0 + (0.045 * (wave - 0.5) + 0.03 * approach) * motionScale;
    lp.x *= radialBreath;
    lp.y *= radialBreath;
    lp.z = lp.z * funnelScale + (wave - 0.5) * 0.045 * motionScale;
  } else if (matBand > 0.48 && matBand < 0.7) {
    // Corner landing pylon beacon crown strobes (frozen at calm amber-cyan glow under reducedMotion).
    let strobe = 0.5 + 0.5 * sin((animTime * 5.6 + padPhase * 6.2831853) * motionScale);
    holoPulse = mix(1.0, 0.55 + 0.95 * strobe, motionScale) * (1.0 + 0.35 * approach);
  }

  // Uniform physical scale (ZERO scale shrinking with distance!).
  let sx = lp.x * radiusM;
  let sy = lp.y * radiusM;
  let sz = lp.z * radiusM;

  let cy = cos(yaw);
  let syaw = sin(yaw);
  let ls = sx * cy - sy * syaw;
  let lu = sx * syaw + sy * cy;

  let worldDs = dock.posScale.x + ls;
  let worldDu = dock.posScale.y + lu;
  let worldH = dock.posScale.z + sz;

  // Curved ringworld / O'Neill cylinder tangent transform (CYLINDER_MATH_WGSL).
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = worldDs * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  // Transform outward unit normal through yaw and ring curvature.
  let n0 = in.normBand.xyz;
  let nYaw = vec3<f32>(n0.x * cy - n0.y * syaw, n0.x * syaw + n0.y * cy, n0.z);
  let rotNorm = vec3<f32>(
    nYaw.x * cosTheta - nYaw.z * sinTheta,
    nYaw.y,
    nYaw.x * sinTheta + nYaw.z * cosTheta,
  );
  let nLenSq = dot(rotNorm, rotNorm);
  let worldNormal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotNorm * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );

  // Route surface albedo, metallic glint & self-lit hologram/beacon emissive cleanly by matBand.
  var albedo = dock.hullFunnel.rgb;
  var metallic: f32 = 0.62;
  var emissive = vec3<f32>(0.0);
  var holoMask: f32 = 0.0;

  if (matBand > 0.78) {
    // Stacked concentric holographic approach funnel guide rings.
    albedo = dock.holoBeacon.rgb * 0.25;
    metallic = 0.08;
    emissive = dock.holoBeacon.rgb * (holoPulse * 1.12);
    holoMask = 1.0;
  } else if (matBand > 0.48) {
    // Corner pylon beacon crown lanterns (warm amber/gold paired with pad hologram color).
    let beaconCol = mix(vec3<f32>(1.45, 0.88, 0.26), dock.holoBeacon.rgb, 0.38);
    albedo = beaconCol * 0.3;
    metallic = 0.15;
    emissive = beaconCol * (holoPulse * 1.25);
    holoMask = 0.9;
  } else if (matBand > 0.28) {
    // Illuminated inner deck touchdown circles & forward docking chevron inlays.
    albedo = dock.holoBeacon.rgb * 0.35;
    metallic = 0.25;
    emissive = dock.holoBeacon.rgb * (0.85 + 0.45 * approach);
    holoMask = 0.75;
  } else if (matBand < 0.08) {
    // Dark armored foundation skirt & corner pylon columns.
    albedo = dock.hullFunnel.rgb * 0.44;
    metallic = 0.48;
  }

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normFade = sd_v4(sd_v3(worldNormal), sd_f16(distFade));
  out.albedoMetal = sd_v4(
    sd_v3(clamp(albedo, vec3<f32>(0.0), vec3<f32>(64.0))),
    sd_f16(metallic),
  );
  out.emissiveHolo = sd_v4(
    sd_v3(clamp(emissive, vec3<f32>(0.0), vec3<f32>(64.0))),
    sd_f16(holoMask),
  );
  out.camRelPos = camRelPos;
  return out;
}

@fragment
fn fsStarshipDock(in: VOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.normFade.w);
  if (distFade < 0.995) {
    if (sdIgnDither(in.clipPos.xy) > distFade) {
      discard;
    }
  }

  let rawN = vec3<f32>(in.normFade.xyz);
  let nLenSq = dot(rawN, rawN);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawN * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );
  let albedo = vec3<f32>(in.albedoMetal.rgb);
  let metallic = clamp(f32(in.albedoMetal.w), 0.0, 1.0);
  let emissive = vec3<f32>(in.emissiveHolo.rgb);
  let holoMask = clamp(f32(in.emissiveHolo.w), 0.0, 1.0);

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = max(frame.sunColor.rgb, vec3<f32>(0.0));

  let vLenSq = dot(in.camRelPos, in.camRelPos);
  let V = select(
    vec3<f32>(0.0, 0.0, 1.0),
    -in.camRelPos * inverseSqrt(max(vLenSq, 1e-12)),
    vLenSq > 1e-12,
  );

  let ndotl = max(dot(N, L), 0.0);
  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4 && metallic > 0.05) {
    let hVec = L + V;
    let hLenSq = dot(hVec, hVec);
    if (hLenSq > 1e-10) {
      let H = hVec * inverseSqrt(hLenSq);
      let ndoth = max(dot(N, H), 0.0);
      let h2 = ndoth * ndoth;
      let h4 = h2 * h2;
      let h16 = h4 * h4 * h4 * h4;
      let specCol = mix(vec3<f32>(0.32), albedo * 1.35 + vec3<f32>(0.22), metallic);
      spec = specCol * sunCol * (h16 * 0.78 * metallic * sunVis);
    }
  }

  let direct = albedo * sunCol * (ndotl * 1.32 * sunVis) + spec;

  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.032, 0.05, 0.088));
  let groundBounce = vec3<f32>(0.08, 0.072, 0.058) * (0.28 + 0.72 * sunVis);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Subtle nocturnal beacon/hologram boost so landing funnels guide pilots vividly at night.
  let nightBoost = mix(1.42, 1.0, sunVis);
  let color = albedo * hemi * (1.0 - 0.55 * holoMask) + direct + emissive * nightBoost;
  return vec4<f32>(clampStarshipDockHdr(color), 1.0);
}
