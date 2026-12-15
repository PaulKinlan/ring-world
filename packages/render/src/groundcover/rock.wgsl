// Procedural instanced rocks, fieldstones, cobbles, and hillside boulders for GroundCoverPass
// (#1059). Reads compacted RockInstance entries emitted by scatter.wgsl via drawIndexedIndirect.
// Composed with FRAME_UNIFORMS_WGSL, OCTAHEDRAL_WGSL, ambientSampleWgsl, and shadowAtWgsl in pass.ts.

struct RockInstance {
  // xy: camera-relative (ds, du) metres, z: groundH (world metres), w: radiusM
  posRadius: vec4<f32>,
  // xy: terrain slope (dH/dS, dH/dU), z: flattenZ, w: stretchXY
  slopeScale: vec4<f32>,
  // x: packed rockCol RGBA8, y: packed topDustCol RGBA8, z: cellSeed32, w: angleU16 | dustU8<<16 | fadeU8<<24
  packed: vec4<u32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> rocks: array<RockInstance>;

struct RockVIn {
  // xyz: unit Z-up sphere direction, w: bottomFlatten [0, 1]
  @location(0) rockVert: vec4<f32>,
};

struct RockVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) nrm: gcvec3,
  @location(2) rockCol: gcvec3,
  @location(3) dustCol: gcvec3,
  // x: localZ [-1, 1], y: dustStrength [0, 1], z: grainSeed [0, 1], w: fade [0, 1]
  @location(4) shading: gcvec4,
};

struct RockPrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) nrm: gcvec3,
  @location(2) prevUvW: vec3<f32>,
};

struct RockPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

const ROCK_TAU: f32 = 6.28318530718;

fn rockHashU32(xIn: u32) -> u32 {
  var x = xIn;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}

fn rockHashToUnit(h: u32) -> f32 {
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn rockSincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 0.2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0));
  }
  return sin(x) / x;
}

struct RockVertexEval {
  camRelPos: vec3<f32>,
  worldN: vec3<f32>,
  localZ: f32,
  grainSeed: f32,
};

// Shared vertex sculpting & ring-curvature projection for both vsRock/vsRockFast and
// vsRockPrepass/vsRockPrepassFast so clip positions stay bit-for-bit @invariant under depthCompare: 'equal'.
fn evalRockVertex(rockVert: vec4<f32>, inst: RockInstance, analyticalNormal: bool) -> RockVertexEval {
  let rootDs = inst.posRadius.x;
  let rootDu = inst.posRadius.y;
  let groundH = inst.posRadius.z;
  let radiusM = inst.posRadius.w;

  let slope = inst.slopeScale.xy;
  let flattenZ = inst.slopeScale.z;
  let stretchXY = inst.slopeScale.w;

  let seed = inst.packed.z;
  let angleU = f32(inst.packed.w & 0xffffu) * (1.0 / 65535.0);

  let h1 = rockHashU32(seed ^ 0x9e3779b1u);
  let h2 = rockHashU32(seed ^ 0x85ebca77u);
  let h3 = rockHashU32(seed ^ 0xc2b2ae3du);
  let h4 = rockHashU32(seed ^ 0x27d4eb2fu);

  let p1 = rockHashToUnit(h1) * ROCK_TAU;
  let p2 = rockHashToUnit(h2) * ROCK_TAU;
  let p3 = rockHashToUnit(h3) * ROCK_TAU;

  // Deterministic 3-plane C1 harmonic sculpting gives each boulder organic ridges without normal seams.
  let rawD1 = vec3<f32>(rockHashToUnit(h1 >> 4u) - 0.5, rockHashToUnit(h2 >> 4u) - 0.5, 0.45);
  let rawD2 = vec3<f32>(rockHashToUnit(h3 >> 4u) - 0.5, 0.55, rockHashToUnit(h4 >> 4u) - 0.5);
  let rawD3 = vec3<f32>(0.5, rockHashToUnit(h1 >> 8u) - 0.5, rockHashToUnit(h3 >> 8u) - 0.5);
  let d1 = rawD1 * inverseSqrt(dot(rawD1, rawD1));
  let d2 = rawD2 * inverseSqrt(dot(rawD2, rawD2));
  let d3 = rawD3 * inverseSqrt(dot(rawD3, rawD3));

  let dir = rockVert.xyz;
  let bottomFlatten = rockVert.w;
  let a1 = dot(dir, d1) * 3.1 + p1;
  let a2 = dot(dir, d2) * 4.4 + p2;
  let u3 = dot(dir, d3) + 0.15 * sin(p3);
  let ridge1 = sin(a1);
  let ridge2 = cos(a2);
  let cleave = sqrt(u3 * u3 + 0.015);
  let rawRadial = 0.92 + 0.20 * ridge1 + 0.14 * ridge2 - 0.18 * cleave;
  let dMin = rawRadial - 0.58;
  let rootMin = sqrt(dMin * dMin + 0.0036);
  let softMin = 0.58 + 0.5 * (dMin + rootMin);
  let radial = min(1.28, softMin);

  // Flatten the underside smoothly so fieldstones & boulders seat cleanly without normal mismatch.
  let fz = 1.0 - 0.48 * bottomFlatten;
  var sculptedDir: vec3<f32>;
  if (analyticalNormal) {
    // Analytical tangent-plane surface normal including C1 soft-clamp and underside flattening
    // with zero screen-space dpdx/dpdy quad artifacts under Prepass depthCompare: 'equal'.
    let dRadialDRaw = select(0.0, 0.5 * (1.0 + dMin / rootMin), softMin < 1.28);
    let gRaw = (
      d1 * (0.20 * 3.1 * cos(a1)) -
      d2 * (0.14 * 4.4 * sin(a2)) -
      d3 * (0.18 * (u3 / cleave))
    ) * dRadialDRaw;
    let gTan = gRaw - dir * dot(gRaw, dir);

    let tFlat = clamp((-dir.z - 0.1) * (1.0 / 0.8), 0.0, 1.0);
    let dFlatDz = select(0.0, -6.0 * tFlat * (1.0 - tFlat) * (1.0 / 0.8), tFlat > 0.0 && tFlat < 1.0);
    let fzDot = fz + dir.z * (-0.48 * dFlatDz);

    let refAxis = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(dir.z) > 0.9);
    let e1Raw = cross(refAxis, dir);
    let e1 = e1Raw * inverseSqrt(max(dot(e1Raw, e1Raw), 1e-8));
    let e2 = cross(dir, e1);
    let pDir = vec3<f32>(dir.x, dir.y, dir.z * fz);
    let dp1 = dot(gTan, e1) * pDir + radial * vec3<f32>(e1.x, e1.y, e1.z * fzDot);
    let dp2 = dot(gTan, e2) * pDir + radial * vec3<f32>(e2.x, e2.y, e2.z * fzDot);
    let nLocalRaw = cross(dp1, dp2);
    sculptedDir = nLocalRaw * inverseSqrt(max(dot(nLocalRaw, nLocalRaw), 1e-12));
  } else {
    // Fast ellipsoid normal for Low-tier small/distant pebbles (skips trig & Jacobian cross products).
    let fastRawN = vec3<f32>(dir.x * fz, dir.y * fz, dir.z);
    sculptedDir = fastRawN * inverseSqrt(max(dot(fastRawN, fastRawN), 1e-12));
  }

  let p = vec3<f32>(dir.x * radial, dir.y * radial, dir.z * radial * fz);

  let scaleVec = vec3<f32>(radiusM * stretchXY, radiusM / max(stretchXY, 0.5), radiusM * flattenZ);
  let sp = p * scaleVec;

  let yaw = angleU * ROCK_TAU;
  let cy = cos(yaw);
  let sy = sin(yaw);
  let rotXY = vec2<f32>(sp.x * cy - sp.y * sy, sp.x * sy + sp.y * cy);

  // Embed base ~20% into the slope + tilt subtly with local terrain gradient to prevent floating edges.
  let slopeLift = dot(slope, rotXY) * 0.65;
  let embedH = -0.20 * radiusM * flattenZ;
  let wpH = groundH + embedH + slopeLift + sp.z;

  // posRadius.xy is already camera-relative (computed from origin-invariant tile offsets in scatter.wgsl).
  let dsCam = rootDs + rotXY.x;
  let duCam = rootDu + rotXY.y;
  let camH = frame.cameraRing.z;
  let R = max(1000.0, frame.ring.x);
  let theta = dsCam / R;
  let halfTheta = 0.5 * theta;
  let s1 = rockSincSafe(theta);
  let s2 = rockSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    dsCam * s1 - wpH * sinTheta,
    duCam,
    (wpH - camH) + dsCam * (s2 * sinHalf) - 2.0 * wpH * (sinHalf * sinHalf),
  );

  // Analytical sculpted outward normal transformed by non-uniform rock scale, yaw, and ring curvature.
  // Dividing out uniform radiusM leaves the exact normalized direction with two scalar divisions.
  let invScale = vec3<f32>(1.0 / max(stretchXY, 1e-4), max(stretchXY, 0.5), 1.0 / max(flattenZ, 1e-4));
  let scaledN = sculptedDir * invScale;
  let nBase = scaledN * inverseSqrt(max(dot(scaledN, scaledN), 1e-8));
  let nRot = vec3<f32>(nBase.x * cy - nBase.y * sy, nBase.x * sy + nBase.y * cy, nBase.z);
  let worldN = vec3<f32>(
    nRot.x * cosTheta - nRot.z * sinTheta,
    nRot.y,
    nRot.x * sinTheta + nRot.z * cosTheta,
  );

  var res: RockVertexEval;
  res.camRelPos = camRelPos;
  res.worldN = worldN;
  res.localZ = dir.z;
  res.grainSeed = rockHashToUnit(h4);
  return res;
}

fn rockFacetNormal(camRelPos: vec3<f32>, smoothN: vec3<f32>) -> vec3<f32> {
  let _unused = camRelPos;
  let nLen2 = dot(smoothN, smoothN);
  return select(vec3<f32>(0.0, 0.0, 1.0), smoothN * inverseSqrt(max(nLen2, 1e-8)), nLen2 > 1e-8);
}

// @rock-lit-begin
// NaN- and +Inf-safe hue-preserving HDR headroom clamp (GROUNDCOVER_HDR_CAP = 3.2).
// Uses ordered comparisons (>= 0.0 and <= 1e20) rather than self-equality so Apple Metal 3 -ffast-math cannot fold NaN checks away.
fn rockHdrClamp(rgb: vec3<f32>) -> vec3<f32> {
  let clean = select(
    select(vec3<f32>(0.0), vec3<f32>(1e20), rgb > vec3<f32>(1e20)),
    rgb,
    (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)),
  );
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, 3.2 / max(peak, 3.2), peak > 3.2);
  return clean * scale;
}

fn rockToVOut(ev: RockVertexEval, inst: RockInstance) -> RockVOut {
  let rockCol = unpack4x8unorm(inst.packed.x).rgb;
  let dustCol = unpack4x8unorm(inst.packed.y).rgb;
  let dustStrength = f32((inst.packed.w >> 16u) & 0xffu) * (1.0 / 255.0);
  let fade = f32((inst.packed.w >> 24u) & 0xffu) * (1.0 / 255.0);

  var out: RockVOut;
  out.pos = frame.viewProj * vec4<f32>(ev.camRelPos, 1.0);
  out.camRelPos = ev.camRelPos;
  out.nrm = gcvec3(ev.worldN);
  out.rockCol = gcvec3(rockCol);
  out.dustCol = gcvec3(dustCol);
  out.shading = gcvec4(gcf16(ev.localZ), gcf16(dustStrength), gcf16(ev.grainSeed), gcf16(fade));
  return out;
}

@vertex
fn vsRock(in: RockVIn, @builtin(instance_index) instIdx: u32) -> RockVOut {
  let inst = rocks[instIdx];
  return rockToVOut(evalRockVertex(in.rockVert, inst, true), inst);
}

@vertex
fn vsRockFast(in: RockVIn, @builtin(instance_index) instIdx: u32) -> RockVOut {
  let inst = rocks[instIdx];
  return rockToVOut(evalRockVertex(in.rockVert, inst, false), inst);
}

@fragment
fn fsRock(in: RockVOut) -> @location(0) vec4<f32> {
  let vLen2 = dot(in.camRelPos, in.camRelPos);
  let invVLen = inverseSqrt(max(vLen2, 1e-8));
  let V = select(vec3<f32>(0.0, 0.0, 1.0), -in.camRelPos * invVLen, vLen2 > 1e-8);
  let distM = select(0.0, vLen2 * invVLen, vLen2 > 1e-8);
  let N = rockFacetNormal(in.camRelPos, vec3<f32>(in.nrm));
  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(vec3<f32>(0.0, 0.0, 1.0), frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)), sunLen2 > 1e-8);
  let rawSunVis = frame.sunDir.w;
  let sunVis = select(
    select(0.0, 1.0, rawSunVis > 1.0),
    rawSunVis,
    rawSunVis >= 0.0 && rawSunVis <= 1.0,
  );
  let rawSun = frame.sunColor.rgb;
  let sunCol = select(
    select(vec3<f32>(0.0), vec3<f32>(1e12), rawSun > vec3<f32>(1e12)),
    rawSun,
    (rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12)),
  );

  let nH = gcvec3(N);
  let lH = gcvec3(L);
  let localZH = in.shading.x;
  let dustStrengthH = in.shading.y;
  let grainSeedH = in.shading.z;

  // Subtle upward-facing moss/soil/snow dusting + smooth geological mineral strata (TAA & rebase-stable),
  // enriched inside < 25 m with velvety mossy-stone mottling and wet shoreline pebble sheen.
  let nearDetail = 1.0 - smoothstep(14.0, 25.0, distM);
  let nearDetailH = gcf16(nearDetail);
  const ROCK_INV_TAU: f32 = 1.0 / ROCK_TAU;
  let localZF = f32(localZH);
  let grainSeedF = f32(grainSeedH);
  var topMask = smoothstep(gcf16(0.56), gcf16(0.86), nH.z) * dustStrengthH;
  var dustColStyled = in.dustCol;
  if (nearDetailH > gcf16(0.0) && dustStrengthH > gcf16(0.62)) {
    let mossArg1H = gcf16(
      fract((localZF * 17.0 + f32(in.nrm.x) * 9.5) * ROCK_INV_TAU + grainSeedF) * ROCK_TAU,
    );
    let mossArg2H = gcf16(
      fract((f32(in.nrm.y) * 11.3 - localZF * 13.0 + grainSeedF * 5.7) * ROCK_INV_TAU) * ROCK_TAU,
    );
    let mossMottle = gcf16(0.5) + gcf16(0.5) * sin(mossArg1H) * cos(mossArg2H);
    let mossBoost = smoothstep(gcf16(0.62), gcf16(0.85), dustStrengthH) * nearDetailH;
    let mossyTopMask =
      smoothstep(gcf16(0.32), gcf16(0.78), nH.z + gcf16(0.16) * (mossMottle - gcf16(0.5))) *
      dustStrengthH;
    topMask = mix(topMask, mossyTopMask, mossBoost * gcf16(0.75));
    dustColStyled = mix(
      in.dustCol,
      in.dustCol * mix(gcf16(0.84), gcf16(1.18), mossMottle),
      mossBoost,
    );
  }
  let strataArg1H = gcf16(fract(localZF * (8.5 * ROCK_INV_TAU) + grainSeedF) * ROCK_TAU);
  let strataArg2H = gcf16(
    fract((f32(in.nrm.x) * 3.1 + f32(in.nrm.y) * 2.6 + grainSeedF * 4.3) * ROCK_INV_TAU) * ROCK_TAU,
  );
  let strata = gcf16(0.90) + gcf16(0.14) * sin(strataArg1H) * cos(strataArg2H);
  let albH = mix(in.rockCol * strata, dustColStyled, topMask);
  let wetPebbleMask = (gcf16(1.0) - smoothstep(gcf16(0.08), gcf16(0.14), dustStrengthH)) * nearDetailH;

  // Grounded contact darkening near base of stone.
  let baseAoH = mix(gcf16(0.46), gcf16(1.0), smoothstep(gcf16(-0.45), gcf16(0.55), localZH));

  let sunVisH = gcf16(sunVis);
  let sunColH = gcvec3(min(sunCol, vec3<f32>(16.0)));
  let sunWarmth = clamp(sunColH, gcvec3(gcf16(0.5)), gcvec3(gcf16(1.5)));
  let skyFill = gcvec3(gcf16(0.15), gcf16(0.21), gcf16(0.32)) * (gcf16(0.12) + gcf16(0.88) * sunVisH);
  let groundFill =
    gcvec3(gcf16(0.05), gcf16(0.052), gcf16(0.044)) *
    mix(gcvec3(gcf16(1.0)), sunWarmth, gcf16(0.35)) *
    (gcf16(0.15) + gcf16(0.85) * sunVisH);
  let hemiH = mix(groundFill, skyFill, gcf16(0.5) + gcf16(0.5) * nH.z);

  let invScreen = select(
    frame.viewport.zw,
    frame.internalSize.zw,
    frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
  );
  let screenUv = in.pos.xy * invScreen;
  let occH = gcf16(clamp(ambientAt(screenUv, 1.0, distM), 0.0, 2.0));
  var wetSkySheenH = gcvec3(gcf16(0.0));
  if (wetPebbleMask > gcf16(0.001)) {
    let vH = gcvec3(V);
    let ndotvH = clamp(dot(nH, vH), gcf16(0.001), gcf16(1.0));
    let omvH = gcf16(1.0) - ndotvH;
    let omv2H = omvH * omvH;
    let fresnelWetH = gcf16(0.04) + gcf16(0.96) * (omv2H * omv2H * omvH);
    let rWetH = reflect(-vH, nH);
    let rUpH = clamp(rWetH.z, gcf16(0.0), gcf16(1.0));
    let omrH = gcf16(1.0) - rUpH;
    let skyEnvDayH =
      sunColH *
      mix(
        gcvec3(gcf16(0.10), gcf16(0.17), gcf16(0.30)),
        gcvec3(gcf16(0.36), gcf16(0.48), gcf16(0.66)),
        omrH * omrH,
      ) *
      (gcf16(0.14) + gcf16(0.86) * sunVisH);
    let skyEnvColH = mix(
      gcvec3(gcf16(0.008), gcf16(0.012), gcf16(0.022)),
      skyEnvDayH,
      smoothstep(gcf16(0.0), gcf16(0.15), sunVisH),
    );
    let skyReflVisH = smoothstep(gcf16(-0.15), gcf16(0.15), rWetH.z);
    wetSkySheenH = skyEnvColH * (fresnelWetH * wetPebbleMask * skyReflVisH * gcf16(0.85));
  }
  var directH = gcvec3(gcf16(0.0));
  if (sunVis > 1e-4) {
    let sh = shadowAt(in.camRelPos, N);
    if (sh > 0.0) {
      let ndotlH = min(dot(nH, lH), gcf16(1.0));
      if (ndotlH > gcf16(0.0)) {
        // Hue-preserving f16 cap (<= 16384) guarantees (alb*2.05 + spec)*sunDirectH <= 44000 < 65504 even under 1e6 star radiance.
        let sunPeak = max(sunCol.r, max(sunCol.g, sunCol.b));
        let sunDirectH = gcvec3(
          sunCol * select(1.0, 16384.0 / max(sunPeak, 16384.0), sunPeak > 16384.0),
        );
        var specWeightH = gcf16(0.0);
        if (vLen2 < 2500.0) {
          let hvLen2 = 2.0 + 2.0 * dot(V, L);
          let nDotHVec = f32(ndotlH) + dot(N, V);
          if (hvLen2 > 1e-8 && nDotHVec > 0.0) {
            let ndothH = min(gcf16(nDotHVec * inverseSqrt(hvLen2)), gcf16(1.0));
            if (ndothH > gcf16(0.45)) {
              let h2 = ndothH * ndothH;
              let h4 = h2 * h2;
              let h8 = h4 * h4;
              let pebbleSheenH = mix(gcf16(1.0), gcf16(1.65), wetPebbleMask);
              specWeightH =
                h8 * h8 * h8 * gcf16(0.14) * pebbleSheenH * sunVisH *
                (gcf16(1.0) - gcf16(0.65) * topMask);
            }
          }
        }
        let diffuseWeightH = ndotlH * sunVisH * gcf16(2.05);
        let shH = gcf16(min(sh, 1.0));
        directH = (albH * diffuseWeightH + gcvec3(specWeightH)) * (sunDirectH * shH);
      }
    }
  }

  let litH = ((albH * hemiH + wetSkySheenH) * occH + directH) * baseAoH;
  let color = rockHdrClamp(vec3<f32>(litH));
  return vec4<f32>(color, 1.0);
}
// @rock-lit-end

fn rockToPrepassVOut(ev: RockVertexEval) -> RockPrepassVOut {
  let pClip = frame.prevViewProj * vec4<f32>(ev.camRelPos, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);

  var out: RockPrepassVOut;
  out.pos = frame.viewProj * vec4<f32>(ev.camRelPos, 1.0);
  out.camRelPos = ev.camRelPos;
  out.nrm = gcvec3(ev.worldN);
  out.prevUvW = vec3<f32>(
    pClip.x * 0.5 + pClip.w * pBias.x,
    -pClip.y * 0.5 + pClip.w * pBias.y,
    pClip.w,
  );
  return out;
}

@vertex
fn vsRockPrepass(in: RockVIn, @builtin(instance_index) instIdx: u32) -> RockPrepassVOut {
  return rockToPrepassVOut(evalRockVertex(in.rockVert, rocks[instIdx], true));
}

@vertex
fn vsRockPrepassFast(in: RockVIn, @builtin(instance_index) instIdx: u32) -> RockPrepassVOut {
  return rockToPrepassVOut(evalRockVertex(in.rockVert, rocks[instIdx], false));
}

fn rockOctEncodeH(n: gcvec3) -> gcvec2 {
  let invL1 = gcf16(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), gcf16(1e-4));
  var p = n.xy * invL1;
  if (n.z < gcf16(0.0)) {
    let sx = select(gcf16(-1.0), gcf16(1.0), p.x >= gcf16(0.0));
    let sy = select(gcf16(-1.0), gcf16(1.0), p.y >= gcf16(0.0));
    p = (gcvec2(gcf16(1.0)) - abs(p.yx)) * gcvec2(sx, sy);
  }
  return clamp(p * gcf16(0.5) + gcf16(0.5), gcvec2(gcf16(0.0)), gcvec2(gcf16(1.0)));
}

@fragment
fn fsRockPrepass(in: RockPrepassVOut) -> RockPrepassOut {
  let N = gcvec3(rockFacetNormal(in.camRelPos, vec3<f32>(in.nrm)));
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvW.z > 1e-6) {
    motionUv = in.pos.xy * frame.internalSize.zw - in.prevUvW.xy / in.prevUvW.z;
  }

  // Flag byte 4 = opaque procedural groundcover rock/boulder.
  var out: RockPrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(rockOctEncodeH(N)), 0.78, 4.0 / 255.0);
  out.motion = motionUv;
  return out;
}
