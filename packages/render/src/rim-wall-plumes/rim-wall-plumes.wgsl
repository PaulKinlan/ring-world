// M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades shader
// (`?flags=rim-wall-plumes`, order 313 = PASS_ORDER.clouds + 3).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced rim-wall-clinging orographic vapor curtain (`draw(6, visible)`),
// exact cylinderCamRelPos, sunlit forward-scattered condensation sheen + warm sunset alpenglow,
// power-free math (zero power calls, zero derivatives), strictly ordered smoothstep(lo < hi),
// hue-preserving HDR cap (<= 0.75), reversed-Z depth test, and exact 0-byte reducedMotion freeze.

const RWP_TAU: f32 = 6.283185307179586;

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
  // (lx in [-1, 1], vy in [0, 1], distFade, opacity)
  @location(0) uvFade: rwpvec4,
  // (viewDotSun, wallLit, isEndCap, phase01)
  @location(1) lightState: rwpvec4,
  // (seed01, hazeBlend, 0, 0)
  @location(2) @interpolate(flat) aux: rwpvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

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

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = rwpvec4(
    rwpf16(lx),
    rwpf16(vy),
    rwpf16(inst.attrib.w),
    rwpf16(inst.shape.w),
  );
  out.lightState = rwpvec4(
    rwpf16(viewDotSun),
    rwpf16(wallLit),
    rwpf16(inst.attrib.y),
    rwpf16(inst.attrib.x),
  );
  out.aux = rwpvec4(
    rwpf16(inst.attrib.z),
    rwpf16(hazeBlend),
    rwpf16(0.0),
    rwpf16(0.0),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let lx = f32(in.uvFade.x);
  let vy = f32(in.uvFade.y);
  let distFade = f32(in.uvFade.z);
  let baseOpacity = f32(in.uvFade.w);

  if (distFade <= 0.004) {
    discard;
  }

  let viewDotSun = f32(in.lightState.x);
  let wallLit = f32(in.lightState.y);
  let isEndCap = f32(in.lightState.z);
  let phaseTau = f32(in.lightState.w) * RWP_TAU;
  let seed = f32(in.aux.x);
  let hazeBlend = f32(in.aux.y);

  let t = u.motion.x;
  let hdrCap = u.motion.y;
  let skyLight = clamp(u.motion.z, 0.06, 1.4);
  let sunVis = clamp(u.motion.w, 0.0, 1.0);
  let sunElev = clamp(u.sunDir.z, 0.0, 1.0);
  let starCol = vec3<f32>(u.starCam.x, u.starCam.y, u.starCam.z);

  // Soft horizontal & vertical billowing curtain envelope.
  let edgeX = 1.0 - smoothstep(0.45, 0.99, abs(lx));
  let edgeBot = smoothstep(0.0, 0.22, vy);
  let edgeTop = 1.0 - smoothstep(0.62, 0.995, vy);
  let env = edgeX * edgeBot * edgeTop;
  if (env <= 0.002) {
    discard;
  }

  // Upward-rising orographic condensation ribs & billowing vapor curtains (strictly frozen when t == 0).
  let rise = t * 0.14;
  let drift = t * 0.06;
  let w1 = 0.5 + 0.5 * sin(lx * 4.2 + drift + vy * 5.8 - rise * 2.1 + phaseTau);
  let w2 = 0.5 + 0.5 * cos(lx * 8.6 - drift * 1.3 + vy * 11.4 - rise * 3.4 + seed * RWP_TAU);
  let cascadeRib = 0.5 + 0.5 * sin(lx * 14.5 + vy * 3.2 - rise * 1.5 + phaseTau * 0.5);
  let vaporShape = 0.36 + 0.34 * w1 + 0.20 * w2 + 0.10 * cascadeRib;

  // End-cap cascades drape slightly thicker near the lower rim shoulder.
  let shoulderBias = mix(0.85 + 0.25 * vy, 1.05 - 0.25 * vy, step(0.5, isEndCap));
  let density = clamp(env * vaporShape * shoulderBias * baseOpacity * distFade, 0.0, 0.85);
  if (density <= 0.003) {
    discard;
  }

  // Power-free forward-scattered silver-lining sheen + warm sunset alpenglow.
  let fwd = clamp(viewDotSun * 0.5 + 0.5, 0.0, 1.0);
  let fwd2 = fwd * fwd;
  let fwd4 = fwd2 * fwd2;
  let silverSheen = fwd4 * sunVis * (0.35 + 0.65 * (1.0 - density));

  // Sunset/sunrise alpenglow warms high vapor crowns when the star sits low near the horizon.
  let alpenglowMask = (1.0 - smoothstep(0.04, 0.38, sunElev)) * sunVis * smoothstep(0.18, 0.85, vy);

  let starF = rwpvec3(rwpf16(starCol.r), rwpf16(starCol.g), rwpf16(starCol.b));
  let coolMist = rwpvec3(rwpf16(0.46), rwpf16(0.56), rwpf16(0.72)) * rwpf16(skyLight * 0.58);
  let sunlitMist =
    starF * rwpvec3(rwpf16(0.88), rwpf16(0.92), rwpf16(0.98)) * rwpf16((0.32 + 0.68 * wallLit) * sunVis * 0.65);
  let sheenCol = starF * rwpvec3(rwpf16(1.00), rwpf16(0.95), rwpf16(0.86)) * rwpf16(silverSheen * 0.55);
  let alpenCol = rwpvec3(rwpf16(0.98), rwpf16(0.52), rwpf16(0.30)) * rwpf16(alpenglowMask * 0.42);

  var rgb = coolMist + sunlitMist + sheenCol + alpenCol;

  // Aerial perspective blend into horizon haze at multi-kilometre ranges.
  let hazeCol = rwpvec3(rwpf16(u.haze.x), rwpf16(u.haze.y), rwpf16(u.haze.z)) * rwpf16(skyLight * 0.62);
  rgb = mix(rgb, hazeCol, rwpf16(hazeBlend));

  // Hue-preserving HDR ceiling (<= 0.75) so bright sunlit mist stays airy & readable without whiteout.
  let peak = f32(max(rgb.r, max(rgb.g, rgb.b)));
  let safeCap = max(0.1, hdrCap);
  if (peak > safeCap) {
    rgb = rgb * rwpf16(safeCap / peak);
  }

  let premulR = f32(rgb.r) * density;
  let premulG = f32(rgb.g) * density;
  let premulB = f32(rgb.b) * density;
  return vec4<f32>(premulR, premulG, premulB, density);
}
