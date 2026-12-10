// High-altitude summit snow-spindrift banners & windblown ice-crystal plumes shader
// (`?flags=alpine-spindrift`, order 307). Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL,
// and f16/f32 aliases in pass.ts. Single instanced draw call (10-vert curved leeward banner strip),
// algebraic Henyey-Greenstein forward Mie backlit alpenglow, zero derivatives, reversed-Z depth test.

const AS_TWO_PI: f32 = 6.283185307179586;
const AS_INV_TAU: f32 = 0.15915494309189535;

// Quintic minimax sine helper over turns (1.0 turn = 2*pi rad), max err 1.08e-4.
fn asSin2TurnsH(x: asvec2) -> asvec2 {
  let u = asvec2(asf16(1.0)) - asf16(4.0) * abs(fract(x + asf16(0.25)) - asf16(0.5));
  let u2 = u * u;
  return u * (asvec2(asf16(1.5705)) + u2 * (asvec2(asf16(-0.6425)) + u2 * asf16(0.072)));
}

struct AlpineSpindriftUniforms {
  // x: bannerCount, y: timeS (0 when reducedMotion), z: reducedMotion (0 or 1), w: airDensity
  info: vec4<f32>,
  // xyz: unit sun direction, w: sunVisible [0, 1]
  sunDirAndVis: vec4<f32>,
  // xyz: sun/star tint RGB, w: skyLight [0, 1]
  sunTintAndSky: vec4<f32>,
  // x: alpenglowWarmth [0, 1], y: maxHdrCap, zw: reserved
  optics: vec4<f32>,
};

struct AlpineBannerInstance {
  // xy: camera-relative peak (ds, du), z: world peak height (m), w: banner length (m)
  posAndLen: vec4<f32>,
  // xy: leeward unit wind dir, z: plume thickness (m), w: phaseSeed [0, 1)
  windAndThick: vec4<f32>,
  // x: leeward curl drop (m, negative), y: intensity, z: distFade, w: prominence01
  curlAndFade: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sd: AlpineSpindriftUniforms;
@group(0) @binding(2) var<storage, read> banners: array<AlpineBannerInstance>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: asvec2,       // x: downstream t in [0, 1], y: cross-ribbon [-1, 1]
  @location(1) litColor: asvec3,
  @location(2) @interpolate(flat) params: asvec4, // x: phase, y: alphaScale, z: prominence, w: spare
  @location(3) @interpolate(flat) wavePhi: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = asvec2(asf16(0.0), asf16(0.0));
  out.litColor = asvec3(asf16(0.0), asf16(0.0), asf16(0.0));
  out.params = asvec4(asf16(0.0), asf16(0.0), asf16(0.0), asf16(0.0));
  out.wavePhi = vec2<f32>(0.0, 0.0);

  let activeCount = u32(max(sd.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  let b = banners[iid];
  let ds0 = b.posAndLen.x;
  let du0 = b.posAndLen.y;
  let peakH = b.posAndLen.z;
  let bannerLen = max(b.posAndLen.w, 30.0);
  let windDir = b.windAndThick.xy;
  let thickM = max(b.windAndThick.z, 6.0);
  let phaseSeed = b.windAndThick.w;
  let curlDrop = b.curlAndFade.x;
  let intensity = clamp(b.curlAndFade.y, 0.2, 1.4);
  let distFade = clamp(b.curlAndFade.z, 0.0, 1.0);
  let prominence = clamp(b.curlAndFade.w, 0.0, 1.0);
  if (distFade <= 0.005) {
    return out;
  }

  let reducedMotion = sd.info.z > 0.5;
  let timeS = select(sd.info.y, 0.0, reducedMotion);

  // 4-segment leeward banner spline: vid 0..9 -> t in {0, 0.25, 0.5, 0.75, 1.0}, side in {-1, +1}.
  let segIdx = min(vid >> 1u, 4u);
  let t = f32(segIdx) * 0.25;
  let sideCoord = select(-1.0, 1.0, (vid & 1u) != 0u);

  // Gentle wind-flutter sway along the downwind banner (frozen cleanly when reducedMotion is on).
  let sway = select(
    sin(timeS * 1.15 + phaseSeed * AS_TWO_PI + t * 3.8) * (t * t) * 4.5,
    0.0,
    reducedMotion,
  );
  let perpWind = vec2<f32>(-windDir.y, windDir.x);

  // Centerline position in ring (ds, du, worldH): lifts briefly over crest then curls into leeward eddy.
  let centerXY = vec2<f32>(ds0, du0) + windDir * (t * bannerLen) + perpWind * sway;
  let liftCrest = sin(t * 3.14159265) * (thickM * 0.26);
  let centerH = peakH + liftCrest + curlDrop * (t * t);

  // Compute local curved position and tangent for camera-facing ribbon extrusion.
  let centerCurved = cylinderCamRelPos(centerXY.x, centerXY.y, centerH, frame.cameraRing.z, frame.ring.x);
  let tNext = min(t + 0.1, 1.05);
  let nextXY = vec2<f32>(ds0, du0) + windDir * (tNext * bannerLen) + perpWind * sway;
  let nextH = peakH + sin(min(tNext, 1.0) * 3.14159265) * (thickM * 0.26) + curlDrop * (tNext * tNext);
  let nextCurved = cylinderCamRelPos(nextXY.x, nextXY.y, nextH, frame.cameraRing.z, frame.ring.x);

  let segVec = nextCurved - centerCurved;
  let segLen = length(segVec);
  let tangent = select(vec3<f32>(windDir.x, windDir.y, 0.0), segVec / max(segLen, 1e-4), segLen > 1e-4);

  let dist2 = dot(centerCurved, centerCurved);
  if (dist2 <= 1e-4) {
    return out;
  }
  let toCam = -centerCurved * inverseSqrt(dist2);
  var ribbonUp = cross(tangent, toCam);
  let upLen = length(ribbonUp);
  if (upLen > 1e-4) {
    ribbonUp = ribbonUp / upLen;
  } else {
    ribbonUp = vec3<f32>(0.0, 0.0, 1.0);
  }

  // Banner widens smoothly downwind as snow crystals fan out.
  let halfW = thickM * (0.28 + 0.78 * t);
  let finalPos = centerCurved + ribbonUp * (sideCoord * halfW);
  let clip = frame.viewProj * vec4<f32>(finalPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  // Physical backlit snow-crystal scatter: algebraic Henyey-Greenstein forward Mie (g = 0.62).
  let sunDir = sd.sunDirAndVis.xyz;
  let sunVis = clamp(sd.sunDirAndVis.w, 0.0, 1.0);
  let skyLight = clamp(sd.sunTintAndSky.w, 0.08, 1.0);
  let alpenglow = clamp(sd.optics.x, 0.0, 1.0);

  let cosTheta = clamp(dot(-toCam, sunDir), -1.0, 1.0);
  let mieDen = max(1.3844 - 1.24 * cosTheta, 0.08);
  let miePhase = clamp(0.6156 / (mieDen * sqrt(mieDen)), 0.35, 3.0);

  // Silver-blue shade vs diamond-white daylight vs warm rose-gold dawn/dusk alpenglow.
  let shadeRgb = vec3<f32>(0.42, 0.56, 0.78) * (0.30 + 0.55 * skyLight);
  let alpenglowTint = mix(vec3<f32>(1.0, 0.99, 0.98), vec3<f32>(1.18, 0.72, 0.56), alpenglow);
  let directRgb = sd.sunTintAndSky.rgb * alpenglowTint * (sunVis * (0.58 + 0.36 * miePhase));
  let lit = min(shadeRgb + directRgb, vec3<f32>(sd.optics.y));

  let alphaScale = distFade * intensity * 0.58;

  out.pos = clip;
  let driftTurnA = fract(select(timeS * 0.85, 0.0, reducedMotion) * AS_INV_TAU - phaseSeed);
  let driftTurnB = fract(
    select(timeS * 1.2325, 0.0, reducedMotion) * AS_INV_TAU - phaseSeed * (5.7 * AS_INV_TAU) - 0.25,
  );
  out.uv = asvec2(asf16(t), asf16(sideCoord));
  out.litColor = asvec3(asf16(lit.x), asf16(lit.y), asf16(lit.z));
  out.params = asvec4(asf16(phaseSeed), asf16(alphaScale), asf16(prominence), asf16(0.0));
  out.wavePhi = vec2<f32>(driftTurnA * AS_TWO_PI, driftTurnB * AS_TWO_PI);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = f32(in.uv.x);
  let s = f32(in.uv.y);
  let s2 = s * s;
  if (t <= 0.0 || t >= 1.0 || s2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  // Streaming powder-snow filaments racing downwind along t (phase pre-wrapped in VS; 0 when reducedMotion).
  let turns = asvec2(
    asf16((t * 14.0 + s * 3.4 - in.wavePhi.x) * AS_INV_TAU),
    asf16((t * 23.0 - s * 5.8 - in.wavePhi.y) * AS_INV_TAU),
  );
  let wisps = asvec2(asf16(0.5)) + asf16(0.5) * asSin2TurnsH(turns);
  let streak = asf16(0.38) + asf16(0.42) * wisps.x + asf16(0.20) * wisps.y;

  // Dense wind-whipped core right off the ridge crest, tapering into gossamer ice-crystal wisps downwind.
  let crossEnv = (1.0 - s2) * (1.0 - s2 * 0.5);
  let longEnv = smoothstep(0.0, 0.14, t) * (1.0 - smoothstep(0.28, 1.0, t));
  let alpha = crossEnv * longEnv * f32(streak) * f32(in.params.y);
  if (alpha <= 0.004) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(vec3<f32>(in.litColor), clamp(alpha, 0.0, 0.82));
}
