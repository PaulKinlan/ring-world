// Screen-space cave interior lighting pass (`?flags=caves-lighting`, M3-D).
// Renders skylight shaft attenuation & analytic beams down sinkholes/starwells, warm surface-mouth
// bounce, and dynamic suit-lamp / torch point lights using reversed-Z `depthTex` occlusion and
// edge-preserving normal reconstruction. Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

// Four-wide SOA batch of sinkhole/starwell shafts sorted nearest-first on the CPU (`pass.ts`).
struct SoaShaftBatch {
  ds: vec4<f32>,
  du: vec4<f32>,
  topH: vec4<f32>,
  bottomH: vec4<f32>,
  radiusM: vec4<f32>,
  invDecayM: vec4<f32>,
  invDecayLog2: vec4<f32>,
  beamGain: vec4<f32>,
  starwell: vec4<f32>,
  minSurfDist: vec4<f32>,
  maxSpotR2: vec4<f32>,
  maxBeamR2: vec4<f32>,
};

struct CaveLightingUniforms {
  // x: keptShaftCount [0,8], y: keptPointCount [0,4], z: bounceGain, w: timeS
  counts: vec4<f32>,
  // rgb: tinted sky/star skylight radiance, w: depthBelowM
  skyRgb: vec4<f32>,
  // Four-wide SOA point lights (pre-pulsed & sorted closest-first on CPU).
  ptX: vec4<f32>,
  ptY: vec4<f32>,
  ptZ: vec4<f32>,
  ptInvR2: vec4<f32>,
  ptR: vec4<f32>,
  ptG: vec4<f32>,
  ptB: vec4<f32>,
  ptMinDist: vec4<f32>,
  // Two batches of 4 shafts (covering up to MAX_CAVE_SHAFTS = 8).
  b0: SoaShaftBatch,
  b1: SoaShaftBatch,
  // Suit headlamp forward direction (xyz) + active flag (w); per-point spotlight focus in [0, 1].
  lampFwd: vec4<f32>,
  ptFocus: vec4<f32>,
  // Subterranean sky/backface occlusion veil (#3346): x=enclosure [0,1], y=skyVeilAlpha [0,0.975], z=depthBelowM, w=0.
  veil: vec4<f32>,
};

override CL_USE_SPEC: bool = false;
override CL_HAS_POINTS: bool = true;
override CL_SHAFT_MODE: u32 = 2u;
override CL_HAS_BOUNCE: bool = true;
override CL_HAS_STARWELL: bool = true;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cl: CaveLightingUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) clip0: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  // Pre-unproject z=0 plane per vertex so fragments only add col2 * depth (0 mat4 muls/px).
  out.clip0 = frame.invViewProj * vec4<f32>(x, y, 0.0, 1.0);
  return out;
}

fn safeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8 && len2 <= 1e20);
}

// Metal-3 fast-math-safe ordered finite sanitizers (avoid self-equality idioms).
fn caveSafeF16Vec3(v: vec3<f32>) -> clv3 {
  let ok = (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1024.0));
  let clamped = select(
    select(vec3<f32>(0.0), vec3<f32>(1024.0), v > vec3<f32>(1024.0)),
    v,
    ok,
  );
  return clv3(clamped);
}

fn caveSafeF16Vec4(v: vec4<f32>) -> clv4 {
  let ok = (v >= vec4<f32>(0.0)) & (v <= vec4<f32>(1024.0));
  let clamped = select(
    select(vec4<f32>(0.0), vec4<f32>(1024.0), v > vec4<f32>(1024.0)),
    v,
    ok,
  );
  return clv4(clamped);
}

fn clampCaveHdr(rawCol: vec3<f32>, cap: f32) -> vec3<f32> {
  let inRange = (rawCol >= vec3<f32>(0.0)) & (rawCol <= vec3<f32>(1e20));
  let safe = select(
    select(vec3<f32>(0.0), vec3<f32>(cap), rawCol > vec3<f32>(1e20)),
    rawCol,
    inRange,
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  if (peak <= cap) {
    return safe;
  }
  return safe * (cap / peak);
}

fn unprojectSkyRay(clip: vec4<f32>) -> vec3<f32> {
  if (abs(clip.w) <= 1e-6) {
    return vec3<f32>(1.0, 0.0, 0.0);
  }
  let rayWorld = clip.xyz / clip.w;
  let rayDir = safeNormalize(rayWorld, vec3<f32>(1.0, 0.0, 0.0));
  return rayDir;
}

fn clampShaftRadii(shOrig: vec4<f32>, shMeta: vec4<f32>) -> vec2<f32> {
  if (shOrig.w <= 1e-4) {
    return vec2<f32>(0.0);
  }
  let radiusM = max(shOrig.w, 1e-3);
  let decayM = max(shMeta.y, 1e-3);
  return vec2<f32>(radiusM, decayM);
}

fn reconstructSurfaceNormal(
  px: vec2<i32>,
  dimsM1: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  clipW: f32,
  pC: vec3<f32>,
) -> vec3<f32> {
  let dR = textureLoad(depthTex, min(px + vec2<i32>(1, 0), dimsM1), 0);
  let dL = textureLoad(depthTex, max(px - vec2<i32>(1, 0), vec2<i32>(0)), 0);
  let dD = textureLoad(depthTex, min(px + vec2<i32>(0, 1), dimsM1), 0);
  let dU = textureLoad(depthTex, max(px - vec2<i32>(0, 1), vec2<i32>(0)), 0);

  let useR = dR > 0.0 && (dL <= 0.0 || abs(dR - depthC) <= abs(dL - depthC));
  let useU = dU > 0.0 && (dD <= 0.0 || abs(dU - depthC) <= abs(dD - depthC));
  let dX = select(dL, dR, useR);
  let dY = select(dD, dU, useU);
  if (dX <= 0.0 || dY <= 0.0) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  let col0x = frame.invViewProj[0] * (2.0 * invDims.x);
  let col1y = frame.invViewProj[1] * (2.0 * invDims.y);
  let col2 = frame.invViewProj[2];
  let ddX = dX - depthC;
  let ddY = dY - depthC;
  let clipXw = clipW + select(-col0x.w, col0x.w, useR) + col2.w * ddX;
  let clipYw = clipW + select(-col1y.w, col1y.w, useU) + col2.w * ddY;
  if (abs(clipXw) <= 1e-6 || abs(clipYw) <= 1e-6) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  // Keep clip-space scale in vX/vY directly so dot(nRaw, nRaw) scales cleanly by (clipXw * clipYw)^2.
  let deltaX = col0x + col2 * select(-ddX, ddX, useR);
  let deltaY = col1y + col2 * select(-ddY, ddY, useU);
  let vX = deltaX.xyz - pC * deltaX.w;
  let vY = deltaY.xyz - pC * deltaY.w;
  let nRaw = cross(vX, vY);
  let nLen2 = dot(nRaw, nRaw);
  let scaleW = clipXw * clipYw;
  if (nLen2 < 1e-8 * scaleW * scaleW) {
    return safeNormalize(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }
  var n = nRaw * inverseSqrt(nLen2);
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }
  return n;
}

// Fast quad-derivative surface normal on continuous cave interiors (0 extra depth textureLoads)
// with exact 4-tap edge-preserving fallback across silhouette/sky depth discontinuities (#5271).
fn resolveSurfaceNormal(
  px: vec2<i32>,
  dimsM1: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  clipW: f32,
  pC: vec3<f32>,
  dxDepth: f32,
  dyDepth: f32,
  ddxP: vec3<f32>,
  ddyP: vec3<f32>,
) -> vec3<f32> {
  let maxJump = depthC * 0.04;
  if (dxDepth <= maxJump && dyDepth <= maxJump) {
    let nRaw = cross(ddxP, ddyP);
    let nLen2 = dot(nRaw, nRaw);
    let span2 = dot(ddxP, ddxP) * dot(ddyP, ddyP);
    if (nLen2 > 1e-28 && nLen2 > 1e-8 * span2 && nLen2 <= 1e20) {
      var n = nRaw * inverseSqrt(nLen2);
      if (dot(n, -pC) < 0.0) {
        n = -n;
      }
      return n;
    }
  }
  return reconstructSurfaceNormal(px, dimsM1, invDims, depthC, clipW, pC);
}

fn evalShaftBatch(
  b: SoaShaftBatch,
  hasSurface: bool,
  surfDist: f32,
  pC: vec3<f32>,
  px: vec2<i32>,
  dimsM1: vec2<i32>,
  invDims: vec2<f32>,
  sceneDepth: f32,
  clipW: f32,
  dxDepth: f32,
  dyDepth: f32,
  ddxP: vec3<f32>,
  ddyP: vec3<f32>,
  hasN: ptr<function, bool>,
  nC: ptr<function, vec3<f32>>,
  rayDir: vec3<f32>,
  invRayXY2: f32,
  beamSurfScale: clf,
  shaftSky: clv3,
  starwellSky: clv3,
  surfRgb: ptr<function, clv3>,
  beamRgb: ptr<function, clv3>,
) {
  let distMask = vec4<f32>(surfDist) >= b.minSurfDist;
  if (!any(distMask)) {
    return;
  }
  let c2d = rayDir.x * b.du - rayDir.y * b.ds;
  let perpRay2 = (c2d * c2d) * invRayXY2;
  let rayDotShaft = rayDir.x * b.ds + rayDir.y * b.du;
  let camInsideHoriz = (b.ds * b.ds + b.du * b.du) <= b.maxSpotR2;
  let fwdOrInside = (rayDotShaft > vec4<f32>(0.0)) | camInsideHoriz;
  let hitSpotMask =
    distMask & fwdOrInside & (perpRay2 < b.maxSpotR2) & (b.beamGain > vec4<f32>(0.0));
  if (!any(hitSpotMask)) {
    return;
  }

  let hitBeamMask = hitSpotMask & (perpRay2 < b.maxBeamR2);
  if (any(hitBeamMask)) {
    let tClosest = clamp(
      rayDotShaft * invRayXY2,
      vec4<f32>(0.0),
      vec4<f32>(surfDist),
    );
    let cx = rayDir.x * tClosest;
    let cy = rayDir.y * tClosest;
    let cz = rayDir.z * tClosest;
    let zOk = (cz >= b.bottomH - 6.0) & (cz <= b.topH + 6.0);
    let ox = cx - b.ds;
    let oy = cy - b.du;
    let beamPerp2 = ox * ox + oy * oy;
    let bMask = hitBeamMask & zOk & (beamPerp2 < b.maxBeamR2);
    if (any(bMask)) {
      let uBeam = sqrt(beamPerp2) / b.radiusM;
      let radialBeam = clv4(clf(1.0)) - clv4(smoothstep(vec4<f32>(0.2), vec4<f32>(1.4), uBeam));
      let shaftAtten = clv4(exp2(max(vec4<f32>(0.0), b.topH - cz) * b.invDecayLog2));
      let mF = caveSafeF16Vec4(select(vec4<f32>(0.0), b.beamGain, bMask));
      let bw = min(
        dot(radialBeam * shaftAtten * mF, clv4(clf(1.0))) * (clf(0.16) * beamSurfScale),
        clf(60.0),
      );
      *beamRgb += shaftSky * bw;
      if ((!CL_USE_SPEC || CL_HAS_STARWELL) && any(bMask & (b.starwell > vec4<f32>(0.0)))) {
        // Crisp axial cobalt-silver starlight column core + atmospheric nadir halo.
        let radialCore = clv4(clf(1.0)) - clv4(smoothstep(vec4<f32>(0.08), vec4<f32>(0.52), uBeam));
        let nadir = clv4(clf(1.0)) - clv4(smoothstep(b.bottomH, b.bottomH + 45.0, cz));
        let axialColumn = clv4(clf(0.42)) + clv4(clf(0.58)) * nadir;
        let starwellW = clv4(clamp(b.starwell, vec4<f32>(0.0), vec4<f32>(4.0)));
        let sw = min(
          dot(
            (radialBeam * nadir * clf(0.22) + radialCore * axialColumn * clf(0.28)) * starwellW * mF,
            clv4(clf(1.0)),
          ),
          clf(60.0),
        );
        *beamRgb += starwellSky * sw;
      }
    }
  }

  if (hasSurface) {
    let zOk = (vec4<f32>(pC.z) >= b.bottomH - 4.0) & (vec4<f32>(pC.z) <= b.topH + 4.0);
    let sPreMask = hitSpotMask & zOk;
    if (any(sPreMask)) {
      let dz = b.topH - pC.z;
      let depthBelowTop = max(vec4<f32>(0.0), dz);
      let expandR = b.radiusM * (vec4<f32>(1.0) + 0.35 * clamp(depthBelowTop * b.invDecayM, vec4<f32>(0.0), vec4<f32>(1.0)));
      let hx = pC.x - b.ds;
      let hy = pC.y - b.du;
      let horiz2 = hx * hx + hy * hy;
      let spotOuter = expandR * 1.8;
      let sMask = sPreMask & (horiz2 < spotOuter * spotOuter);
      if (any(sMask)) {
        if (!(CL_USE_SPEC && CL_HAS_BOUNCE) && !*hasN) {
          *nC = resolveSurfaceNormal(
            px,
            dimsM1,
            invDims,
            sceneDepth,
            clipW,
            pC,
            dxDepth,
            dyDepth,
            ddxP,
            ddyP,
          );
          *hasN = true;
        }
        let nCur = *nC;
        let uSpot = sqrt(horiz2) / expandR;
        let spot = clv4(clf(1.0)) - clv4(smoothstep(vec4<f32>(0.45), vec4<f32>(1.8), uSpot));
        let shaftAtten = clv4(exp2(depthBelowTop * b.invDecayLog2));
        let blen2 = horiz2 + dz * dz;
        let invB = inverseSqrt(max(blen2, vec4<f32>(1e-8)));
        let safeNdB = select(vec4<f32>(nCur.z), (-hx * nCur.x - hy * nCur.y + dz * nCur.z) * invB, blen2 > vec4<f32>(1e-8));
        let ndotl = max(clv4(clf(0.18)), clv4(clamp(safeNdB, vec4<f32>(-1.0), vec4<f32>(1.0))));
        let mF = caveSafeF16Vec4(select(vec4<f32>(0.0), b.beamGain, sMask));
        let sW = min(dot(spot * shaftAtten * ndotl * mF, clv4(clf(1.0))) * clf(0.85), clf(60.0));
        *surfRgb += shaftSky * sW;
        if ((!CL_USE_SPEC || CL_HAS_STARWELL) && any(sMask & (b.starwell > vec4<f32>(0.0)))) {
          // Crisp starwell nadir floor pool & central aperture sheen.
          let spotCore = clv4(clf(1.0)) - clv4(smoothstep(vec4<f32>(0.16), vec4<f32>(0.82), uSpot));
          let nadirGlow = clv4(clf(1.0)) - clv4(smoothstep(b.bottomH, b.bottomH + 30.0, vec4<f32>(pC.z)));
          let starwellW = clv4(clamp(b.starwell, vec4<f32>(0.0), vec4<f32>(4.0)));
          let swW = min(
            dot((spot * clf(0.55) + spotCore * clf(0.42)) * nadirGlow * starwellW * mF, clv4(clf(1.0))),
            clf(60.0),
          );
          *surfRgb += starwellSky * swW;
        }
      }
    }
  }
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let dimsM1 = dims - vec2<i32>(1);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dimsM1);
  let sceneDepth = textureLoad(depthTex, px, 0);
  let hasSurface = sceneDepth > 1e-6 && sceneDepth <= 1e20;
  let runtimeShafts = min(u32(max(cl.counts.x + 0.5, 0.0)), 8u);
  let runtimePoints = min(u32(max(cl.counts.y + 0.5, 0.0)), 4u);
  let hasShafts = select(runtimeShafts > 0u, CL_SHAFT_MODE > 0u, CL_USE_SPEC);
  let hasShaftB1 = select(runtimeShafts > 4u, CL_SHAFT_MODE > 1u, CL_USE_SPEC);
  let hasPoints = select(runtimePoints > 0u, CL_HAS_POINTS, CL_USE_SPEC);
  let hasBounce = select(cl.counts.z > 0.002, CL_HAS_BOUNCE, CL_USE_SPEC);
  let enclosure = clf(select(0.0, clamp(cl.veil.x, 0.0, 1.0), cl.veil.x >= 0.0));
  let skyVeil = clf(select(0.0, clamp(cl.veil.y, 0.0, 0.99), cl.veil.y >= 0.0));
  let hasVeil = skyVeil > clf(0.001);

  // Uniform-control-flow quad derivatives for zero-extra-fetch interior normals (#5271).
  let needsLight = hasPoints || hasShafts || hasBounce;
  var clipC = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  var clipWOk = false;
  var pCQuad = vec3<f32>(0.0);
  var dxDepth = 0.0;
  var dyDepth = 0.0;
  var ddxP = vec3<f32>(0.0);
  var ddyP = vec3<f32>(0.0);
  if (needsLight) {
    clipC = in.clip0 + frame.invViewProj[2] * select(0.5, sceneDepth, hasSurface);
    clipWOk = abs(clipC.w) > 1e-6 && abs(clipC.w) <= 1e20;
    let safeClipW = select(1.0, clipC.w, clipWOk);
    pCQuad = select(vec3<f32>(0.0), clipC.xyz / safeClipW, hasSurface && clipWOk);
    dxDepth = abs(dpdxFine(sceneDepth));
    dyDepth = abs(dpdyFine(sceneDepth));
    ddxP = dpdxFine(pCQuad);
    ddyP = dpdyFine(pCQuad);
  }

  if (!hasSurface && !hasShafts) {
    if (!hasVeil) {
      // Reject all above-ground non-surface sky pixels immediately with zero matrix math.
      return vec4<f32>(0.0);
    }
    // Deep cavern sky/backface gap (#3346): veil bright daylight sky cleanly into deep cavern shadow.
    return vec4<f32>(0.0, 0.0, 0.0, f32(skyVeil));
  }

  let invDims = 1.0 / vec2<f32>(dims);

  var pC = vec3<f32>(0.0);
  var nC = vec3<f32>(0.0, 0.0, 1.0);
  var hasN = false;
  var clipCw = 1.0;
  var rayDir = vec3<f32>(1.0, 0.0, 0.0);
  var surfDist = 360.0;
  var distFade = clf(1.0);

  if (hasSurface) {
    if (!needsLight) {
      clipC = in.clip0 + frame.invViewProj[2] * sceneDepth;
      clipWOk = abs(clipC.w) > 1e-6 && abs(clipC.w) <= 1e20;
      if (clipWOk) {
        pCQuad = clipC.xyz / clipC.w;
      }
    }
    if (!clipWOk) {
      return vec4<f32>(0.0);
    }
    clipCw = clipC.w;
    pC = pCQuad;
    let d2 = dot(pC, pC);
    if (!(d2 >= 0.0 && d2 <= 129600.0)) {
      return select(vec4<f32>(0.0), vec4<f32>(0.0, 0.0, 0.0, f32(skyVeil)), hasVeil);
    }
    let invSurfDist = inverseSqrt(max(d2, 1e-8));
    surfDist = d2 * invSurfDist;
    distFade = clf(1.0 - smoothstep(260.0, 360.0, surfDist));
    rayDir = pC * invSurfDist;
    if (CL_USE_SPEC && CL_HAS_BOUNCE) {
      nC = resolveSurfaceNormal(
        px,
        dimsM1,
        invDims,
        sceneDepth,
        clipCw,
        pC,
        dxDepth,
        dyDepth,
        ddxP,
        ddyP,
      );
      hasN = true;
    }
  } else {
    rayDir = unprojectSkyRay(clipC);
  }

  var surfRgb = clv3(clf(0.0));
  var beamRgb = clv3(clf(0.0));
  let shaftSky = caveSafeF16Vec3(cl.skyRgb.xyz);

  // 1. Dynamic suit-lamp (focused dual-lobe spotlight cone) & torch (360 deg omnidirectional) point lights.
  if (hasSurface && hasPoints && any(vec4<f32>(surfDist) >= cl.ptMinDist)) {
    let dx = cl.ptX - pC.x;
    let dy = cl.ptY - pC.y;
    let dz = cl.ptZ - pC.z;
    let d2 = dx * dx + dy * dy + dz * dz;
    let cut = max(vec4<f32>(0.0), vec4<f32>(1.0) - d2 * cl.ptInvR2);
    if (any(cut > vec4<f32>(0.0))) {
      if (!(CL_USE_SPEC && CL_HAS_BOUNCE) && !hasN) {
        nC = resolveSurfaceNormal(
          px,
          dimsM1,
          invDims,
          sceneDepth,
          clipCw,
          pC,
          dxDepth,
          dyDepth,
          ddxP,
          ddyP,
        );
        hasN = true;
      }
      let invD = inverseSqrt(max(d2, vec4<f32>(1e-4)));
      let atten = clv4(clamp((cut * cut) / (vec4<f32>(1.0) + d2 * 0.08), vec4<f32>(0.0), vec4<f32>(1.0)));
      let ndl = clv4(clamp((dx * nC.x + dy * nC.y + dz * nC.z) * invD, vec4<f32>(-1.0), vec4<f32>(1.0)));
      let ndotl = max(clv4(clf(0.2)), clv4(clf(0.35)) + clv4(clf(0.65)) * ndl);
      // Forward spotlight shaping for lanes with ptFocus > 0 (placed torches keep ptFocus = 0 -> exact 1.0).
      // Use the camera eye ray (`rayDir`) so near walls (< 0.35 m) never invert behind the helmet offset.
      let ptFocusH = clv4(clamp(cl.ptFocus, vec4<f32>(0.0), vec4<f32>(1.0)));
      var cone = clv4(clf(1.0));
      if (cl.lampFwd.w > 0.5) {
        let viewAlign = clf(clamp(dot(rayDir, cl.lampFwd.xyz), -1.0, 1.0));
        let wideSpill = mix(
          clv4(clf(1.0)),
          clv4(clf(0.22) + clf(0.78) * smoothstep(clf(-0.15), clf(0.92), viewAlign)),
          ptFocusH,
        );
        let tightBeam = smoothstep(clf(0.84), clf(0.995), viewAlign);
        cone = wideSpill + ptFocusH * (clf(0.55) * tightBeam);
      }
      let w = atten * ndotl * cone;
      let ptRgb = clv3(
        dot(caveSafeF16Vec4(cl.ptR), w),
        dot(caveSafeF16Vec4(cl.ptG), w),
        dot(caveSafeF16Vec4(cl.ptB), w),
      );
      surfRgb += ptRgb;
    }
  }

  // 2. Skylight sinkhole/mouth shafts + cosmic starwell nadir glow + analytic beam scatter.
  if (hasShafts) {
    let starwellSky = clv3(clf(0.24), clf(0.58), clf(1.08));
    let invRayXY2 = 1.0 / max(dot(rayDir.xy, rayDir.xy), 1e-5);
    let beamSurfScale = clf(clamp(surfDist * (1.0 / 12.0), 0.15, 1.0));
    evalShaftBatch(
      cl.b0,
      hasSurface,
      surfDist,
      pC,
      px,
      dimsM1,
      invDims,
      sceneDepth,
      clipCw,
      dxDepth,
      dyDepth,
      ddxP,
      ddyP,
      &hasN,
      &nC,
      rayDir,
      invRayXY2,
      beamSurfScale,
      shaftSky,
      starwellSky,
      &surfRgb,
      &beamRgb,
    );
    if (hasShaftB1) {
      evalShaftBatch(
        cl.b1,
        hasSurface,
        surfDist,
        pC,
        px,
        dimsM1,
        invDims,
        sceneDepth,
        clipCw,
        dxDepth,
        dyDepth,
        ddxP,
        ddyP,
        &hasN,
        &nC,
        rayDir,
        invRayXY2,
        beamSurfScale,
        shaftSky,
        starwellSky,
        &surfRgb,
        &beamRgb,
      );
    }
  }

  // 3. Gentle warm soil/rock mouth indirect bounce just inside shallow cave mouths (attenuated in sealed deep rock).
  if (hasSurface && hasBounce && cl.counts.z > 0.002) {
    if (!(CL_USE_SPEC && CL_HAS_BOUNCE) && !hasN) {
      nC = resolveSurfaceNormal(
        px,
        dimsM1,
        invDims,
        sceneDepth,
        clipCw,
        pC,
        dxDepth,
        dyDepth,
        ddxP,
        ddyP,
      );
      hasN = true;
    }
    let upBounce = clf(max(0.0, 0.5 - 0.5 * nC.z));
    let nearFade = clf(exp2(surfDist * (-0.025 * 1.44269504)));
    let sealBounceAtten = clf(1.0) - smoothstep(clf(0.55), clf(0.96), enclosure) * clf(0.92);
    let safeGain = clf(select(0.0, min(cl.counts.z, 60.0), cl.counts.z >= 0.0 && cl.counts.z <= 1e20));
    let bounceBase =
      shaftSky * clv3(clf(1.05), clf(0.88), clf(0.72)) * (safeGain * sealBounceAtten);
    surfRgb += bounceBase * (upBounce * nearFade);
  }

  var veilAlpha = clf(0.0);
  if (hasVeil) {
    if (!hasSurface) {
      // Occlude bright daylight sky behind starwell/sinkhole shafts while keeping beamRgb crisp on top.
      veilAlpha = skyVeil;
    } else {
      // Attenuate exposed sunlit underside terrain skirts & distant floating surface geometry inside
      // sealed caverns while letting suit headlamp, torches, and starwell shafts illuminate rock cleanly.
      let encDeep = smoothstep(clf(0.25), clf(0.95), enclosure);
      if (encDeep > clf(0.0)) {
        let farVeil = encDeep * clf(smoothstep(10.0, 38.0, surfDist)) * clf(0.97);
        let baseDarken = encDeep * clf(0.94);
        veilAlpha = min(skyVeil, max(baseDarken, farVeil));
      }
    }
  }

  let totalRgb = clampCaveHdr(vec3<f32>(surfRgb * distFade) + vec3<f32>(beamRgb), 2.4);
  let veilF32 = f32(veilAlpha);
  let safeVeil = select(0.0, clamp(veilF32, 0.0, 0.99), veilF32 >= 0.0 && veilF32 <= 1.0);
  if (safeVeil <= 1e-4 && dot(totalRgb, totalRgb) <= 1e-8) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(totalRgb, safeVeil);
}
