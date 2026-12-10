// M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades shader
// (`?flags=rim-wall-plumes`, order 313 = PASS_ORDER.clouds + 3).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced rim-wall-clinging orographic vapor curtain (`draw(6, visible)`),
// exact cylinderCamRelPos, sunlit forward-scattered condensation sheen + warm sunset alpenglow,
// power-free math (zero power calls, zero derivatives), strictly ordered smoothstep(lo < hi),
// hue-preserving HDR cap (<= 0.75), reversed-Z depth test, and exact 0-byte reducedMotion freeze.

const RWP_TAU: f32 = 6.283185307179586;

fn rwpWrapPi(a: f32) -> f32 {
  return (fract(a / RWP_TAU + 0.5) - 0.5) * RWP_TAU;
}

struct RimWallPlumesUniforms {
  // (animTimeS, hdrCap, skyLight, sunVis)
  motion: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, reducedMotion)
  sunDir: vec4<f32>,
  // (starR, starG, starB, camH)
  starCam: vec4<f32>,
  // (ringRadiusM, airDensity, windS, pad)
  env: vec4<f32>,
  // (hazeR, hazeG, hazeB, pad)
  haze: vec4<f32>,
}

struct RimWallPlumeInstance {
  // (deltaS, deltaU, baseH, halfSpanSM)
  posSpan: vec4<f32>,
  // (heightM, rollDepthM, wallSign, opacity)
  shape: vec4<f32>,
  // (phase01, isEndCap, seed01, distFade)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: RimWallPlumesUniforms;
@group(0) @binding(2) var<storage, read> instances: array<RimWallPlumeInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (lx in [-1, 1], vy in [0, 1], viewDotSun, shoulderMul = shoulderBias * baseOpacity * distFade)
  @location(0) uvLight: vec4<f32>,
  // (w1Off, w2Off, w3Off, alpenElevFactor) wrapped mod 2*pi in VS
  @location(1) @interpolate(flat) wavesAlpen: vec4<f32>,
  // (baseAfterHazeRgb, sheenWeight) in rwpf16 / f32 fallback
  @location(2) @interpolate(flat) colCap: rwpvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = instances[iid];
  let distFade = inst.attrib.w;
  let baseOpacity = inst.shape.w;
  if (distFade <= 0.004 || baseOpacity <= 0.0) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  // Two-triangle vertical rim-wall-clinging vapor curtain: lx in [-1, 1], vy in [0, 1].
  var lx: f32 = -1.0;
  var vy: f32 = 0.0;
  switch vid {
    case 0u: { lx = -1.0; vy = 0.0; }
    case 1u: { lx =  1.0; vy = 0.0; }
    case 2u: { lx =  1.0; vy = 1.0; }
    case 3u: { lx = -1.0; vy = 0.0; }
    case 4u: { lx =  1.0; vy = 1.0; }
    default: { lx = -1.0; vy = 1.0; }
  }

  let deltaS = inst.posSpan.x;
  let deltaU = inst.posSpan.y;
  let baseH = inst.posSpan.z;
  let halfSpanS = max(80.0, inst.posSpan.w);
  let heightM = max(80.0, inst.shape.x);
  let rollDepthM = inst.shape.y;
  let wallSign = inst.shape.z;
  let camH = u.starCam.w;
  let ringR = u.env.x;

  // Orographic rollover: vapor curls gracefully inward from the Rim Wall / end-cap shoulder.
  let ws = deltaS + lx * halfSpanS;
  let wu = deltaU - wallSign * rollDepthM * (vy * vy);
  let wh = baseH + vy * heightM;

  let camRel = cylinderCamRelPos(ws, wu, wh, camH, ringR);
  let dist = max(1.0, length(camRel));
  let viewDir = camRel / dist;
  let sunDir = normalize(u.sunDir.xyz);
  let viewDotSun = dot(viewDir, sunDir);

  // Inward-facing condensation curtain normal (pointing away from Rim Wall toward habitat center).
  let nLocal = normalize(vec3<f32>(0.0, -wallSign * 0.86, 0.51));
  let nWorld = normalize(cylinderRotateNormal(nLocal, deltaS, ringR));
  let wallLit = clamp(dot(nWorld, sunDir) * 0.5 + 0.5, 0.0, 1.0);
  let hazeBlend = smoothstep(8000.0, 95000.0, dist) * 0.42;

  let t = u.motion.x;
  let rise = t * 0.14;
  let drift = t * 0.06;
  let phaseTau = inst.attrib.x * RWP_TAU;
  let seedTau = inst.attrib.z * RWP_TAU;
  let w1Off = rwpWrapPi(drift - rise * 2.1 + phaseTau);
  let w2Off = rwpWrapPi(-drift * 1.3 - rise * 3.4 + seedTau);
  let w3Off = rwpWrapPi(-rise * 1.5 + phaseTau * 0.5);

  let skyLight = clamp(u.motion.z, 0.06, 1.4);
  let sunVis = clamp(u.motion.w, 0.0, 1.0);
  let sunElev = clamp(u.sunDir.z, 0.0, 1.0);
  let starCol = u.starCam.xyz;
  let coolMist = vec3<f32>(0.46, 0.56, 0.72) * (skyLight * 0.58);
  let sunlitMist =
    starCol * vec3<f32>(0.88, 0.92, 0.98) * ((0.32 + 0.68 * wallLit) * sunVis * 0.65);
  let hazeCol = u.haze.xyz * (skyLight * 0.62);
  let baseAfterHaze = mix(coolMist + sunlitMist, hazeCol, hazeBlend);
  let oneMinusHaze = 1.0 - hazeBlend;

  // End-cap cascades drape slightly thicker near the lower rim shoulder.
  let shoulderBias = mix(0.85 + 0.25 * vy, 1.05 - 0.25 * vy, step(0.5, inst.attrib.y));
  let shoulderMul = shoulderBias * baseOpacity * distFade;
  let alpenElev = (1.0 - smoothstep(0.04, 0.38, sunElev)) * sunVis * 0.42 * oneMinusHaze;

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvLight = vec4<f32>(lx, vy, viewDotSun, shoulderMul);
  out.wavesAlpen = vec4<f32>(w1Off, w2Off, w3Off, alpenElev);
  out.colCap = rwpvec4(
    rwpf16(baseAfterHaze.r),
    rwpf16(baseAfterHaze.g),
    rwpf16(baseAfterHaze.b),
    rwpf16(sunVis * 0.55 * oneMinusHaze),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let lx = in.uvLight.x;
  let vy = in.uvLight.y;

  // Soft horizontal & vertical billowing curtain envelope.
  let edgeX = 1.0 - smoothstep(0.45, 0.99, abs(lx));
  let edgeBot = smoothstep(0.0, 0.22, vy);
  let edgeTop = 1.0 - smoothstep(0.62, 0.995, vy);
  let env = edgeX * edgeBot * edgeTop;
  if (env <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Upward-rising orographic condensation ribs & billowing vapor curtains (strictly frozen when t == 0).
  let w1 = 0.5 + 0.5 * sin(lx * 4.2 + vy * 5.8 + in.wavesAlpen.x);
  let w2 = 0.5 + 0.5 * cos(lx * 8.6 + vy * 11.4 + in.wavesAlpen.y);
  let cascadeRib = 0.5 + 0.5 * sin(lx * 14.5 + vy * 3.2 + in.wavesAlpen.z);
  let vaporShape = 0.36 + 0.34 * w1 + 0.20 * w2 + 0.10 * cascadeRib;

  let density = clamp(env * vaporShape * in.uvLight.w, 0.0, 0.85);
  if (density <= 0.003) {
    return vec4<f32>(0.0);
  }

  // Power-free forward-scattered silver-lining sheen + warm sunset alpenglow.
  let dH = rwpf16(density);
  let fwd = clamp(rwpf16(in.uvLight.z) * rwpf16(0.5) + rwpf16(0.5), rwpf16(0.0), rwpf16(1.0));
  let fwd2 = fwd * fwd;
  let silverSheen = fwd2 * fwd2 * (rwpf16(0.35) + rwpf16(0.65) * (rwpf16(1.0) - dH));

  // Sunset/sunrise alpenglow warms high vapor crowns when the star sits low near the horizon.
  let alpenglow = smoothstep(rwpf16(0.18), rwpf16(0.85), rwpf16(vy)) * rwpf16(in.wavesAlpen.w);

  let starF = rwpvec3(u.starCam.xyz);
  let sheenCol = starF * rwpvec3(rwpf16(1.00), rwpf16(0.95), rwpf16(0.86)) * (silverSheen * in.colCap.w);
  let alpenCol = rwpvec3(rwpf16(0.98), rwpf16(0.52), rwpf16(0.30)) * alpenglow;
  var rgb = in.colCap.xyz + sheenCol + alpenCol;

  // Hue-preserving HDR ceiling (<= 0.75) so bright sunlit mist stays airy & readable without whiteout.
  let peak = max(rgb.r, max(rgb.g, rgb.b));
  let safeCap = rwpf16(max(0.1, u.motion.y));
  if (peak > safeCap) {
    rgb = rgb * (safeCap / peak);
  }

  return vec4<f32>(vec3<f32>(rgb * dH), density);
}
