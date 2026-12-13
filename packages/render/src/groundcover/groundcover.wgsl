// Procedural instanced groundcover draw pass (order 240, prepended with FRAME_UNIFORMS_WGSL).
// Reads compacted surviving clumps emitted by scatter.wgsl via drawIndexedIndirect.

struct SpeciesGpu {
  meta0: vec4<f32>,
  meta1: vec4<f32>,
  stem: vec4<f32>,
  leafA: vec4<f32>,
  leafB: vec4<f32>,
};

struct GroundCoverParams {
  gridInfo: vec4<f32>,
  gridCellInfo: vec4<i32>,
  gridDims: vec4<u32>,
  worldParams: vec4<f32>, // waterLevelM, windStrength, maxBaseDensityProb, unused
  camFwd: vec4<f32>,
  tiles: array<vec4<f32>, 25>,
  materials: array<vec4<f32>, 8>,
  matMeta: vec4<u32>,
  species: array<SpeciesGpu, 8>,
  // Phase of the gust, wave and flutter terms at the floating origin, time included.
  wind: vec4<f32>,
  prevWind: vec4<f32>,
  windOrigin: vec4<f32>,
  oneillWindow: vec4<f32>,
  hizConfig: vec4<f32>,
};

struct ClumpInstance {
  rootAndHeight: vec4<f32>,
  slopeFadeWidth: vec4<f32>,
  packed: vec4<u32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: GroundCoverParams;
@group(0) @binding(2) var<storage, read> clumps: array<ClumpInstance>;

struct VIn {
  @location(0) bladeVert: vec4<f32>, // bladeIndex, verticalFrac, side, radialScale
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  @location(2) col: vec3<f32>,
  // x: verticalFrac, y: ground ao, z: bloomAccent, w: fade
  @location(3) shading: vec4<f32>,
};

const TAU: f32 = 6.28318530718;
// Wind wave numbers along s and u (rad/m) for the gust, wave and flutter terms: WIND_TERMS in
// cell.ts, which cell.test.ts compares with these. The s values are whole cycles per 262,144 m.
const WIND_KS: vec3<f32> = vec3<f32>(0.1899979, 0.47999218, 1.2500026);
const WIND_KU: vec3<f32> = vec3<f32>(0.11, 0.31, -0.9);

fn hashU32(xIn: u32) -> u32 {
  var x = xIn;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}

fn hashToUnit(h: u32) -> f32 {
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

// All groundcover clumps lie within maxRangeM <= 95 m and R >= 1000 m (|theta| < 0.1 < 0.2),
// so the 4th-order Taylor polynomial matches sin(x)/x to < 1e-8 without branching or trig.
fn sincSafe(x: f32) -> f32 {
  let x2 = x * x;
  return 1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0));
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let inst = clumps[instIdx];
  let rootCamS = inst.rootAndHeight.x;
  let rootCamU = inst.rootAndHeight.y;
  let groundH = inst.rootAndHeight.z;
  let cellHeightM = inst.rootAndHeight.w;

  let slope = inst.slopeFadeWidth.xy;
  let fade = inst.slopeFadeWidth.z;
  let baseWidthM = inst.slopeFadeWidth.w;

  let foliageCol = unpack4x8unorm(inst.packed.x).rgb;
  let rootCol = unpack4x8unorm(inst.packed.y).rgb;
  let cellSeed = inst.packed.z;
  let angleU = f32(inst.packed.w & 0xffffu) * (1.0 / 65535.0);
  let bloomAccent = f32((inst.packed.w >> 16u) & 0xffu) * (1.0 / 255.0);
  let microKind = (inst.packed.w >> 24u) & 0xffu;
  let isReed = microKind == 1u;
  let isLitter = microKind == 2u;
  let isPollen = microKind == 3u;
  let motionScale = params.windOrigin.z;
  let driftT = params.windOrigin.w * motionScale;

  let bladeIdx = in.bladeVert.x;
  let lv = in.bladeVert.y;
  let side = in.bladeVert.z;
  let radialScale = in.bladeVert.w;

  let bHash = hashU32(cellSeed ^ (u32(bladeIdx) * 0x9e3779b1u + 0x85ebca77u));
  let br0 = hashToUnit(bHash);
  let br1 = hashToUnit(hashU32(bHash ^ 0xc2b2ae3du));

  // Fan blades smoothly around clump center using golden-angle spacing.
  let bAngle = angleU * TAU + bladeIdx * 2.3999632 + (br0 - 0.5) * 0.65;
  let facing = vec2<f32>(cos(bAngle), sin(bAngle));
  let across = vec2<f32>(-facing.y, facing.x);

  let spreadMul = select(select(1.0, 0.62, isReed), 2.05, isLitter);
  let spreadR = radialScale * (0.04 + 0.09 * br1) * spreadMul;
  // cos/sin(bAngle + 0.9) via trig addition identity (saves 2 trig calls per blade vertex).
  const COS_09: f32 = 0.62160997;
  const SIN_09: f32 = 0.78332691;
  let rootOffset = vec2<f32>(
    facing.x * COS_09 - facing.y * SIN_09,
    facing.y * COS_09 + facing.x * SIN_09,
  ) * spreadR;
  let bladeCamS = rootCamS + rootOffset.x;
  let bladeCamU = rootCamU + rootOffset.y;
  let bladeS = bladeCamS + frame.originToCamera.x;
  let bladeU = bladeCamU + frame.originToCamera.y;

  let bladeHeight = cellHeightM * mix(0.68, 1.16, br1);
  var w = baseWidthM * (1.0 - lv * 0.88);
  if (isReed) {
    w = baseWidthM * (1.0 - lv * 0.78 + 0.25 * smoothstep(0.74, 0.96, lv));
  } else if (isLitter) {
    w = baseWidthM * (0.45 + 0.85 * sin(lv * 3.14159265));
  }

  // bladeS / bladeU are relative to the floating origin; params.wind holds the phase of each
  // term at that origin, so a blade sways the same before and after a rebase.
  var windDisp: f32 = 0.0;
  let lv2 = lv * lv;
  if (lv > 0.0 && !isPollen) {
    let windStr = params.worldParams.y * motionScale;
    var swayOsc = 0.0;
    if (windStr > 1e-5) {
      let windArg = params.wind.xyz + bladeS * WIND_KS + bladeU * WIND_KU;
      let gust = sin(windArg.x);
      let wave = sin(windArg.y + gust * 1.35);
      let flutter = cos(windArg.z) * 0.2;
      swayOsc = (wave * 0.22 + flutter * 0.08) * windStr;
    }
    if (isLitter) {
      windDisp = (1.65 + 0.95 * br0 + swayOsc * 0.08) * lv * bladeHeight;
    } else if (isReed) {
      windDisp = (0.08 + 0.14 * br0) * lv2 * bladeHeight + (0.20 + swayOsc * 0.92) * lv2 * lv * bladeHeight;
    } else {
      windDisp = (0.24 + 0.22 * br0 + swayOsc) * lv2 * bladeHeight;
    }
  }

  let localS = across.x * side * w + facing.x * windDisp;
  let localU = across.y * side * w + facing.y * windDisp;
  var localH = -0.02 + lv * bladeHeight * (1.0 - 0.24 * lv2 * (0.55 + 0.55 * br0));
  if (isReed) {
    localH = -0.02 + lv * bladeHeight * (1.0 - 0.16 * lv2 * (0.45 + 0.45 * br0));
  } else if (isLitter) {
    localH = -0.006 + lv * bladeHeight * (0.48 - 0.34 * lv2) + (1.0 - abs(side)) * 0.008;
  }

  // Floating sunlit pollen/spore fleck geometry (evaluated strictly for microKind == 3u so
  // grass/reed/litter vertices pay zero extra trig or hash cost).
  var pollenDsCam: f32 = 0.0;
  var pollenDuCam: f32 = 0.0;
  var pollenWpH: f32 = 0.0;
  var pollenFy: f32 = 0.0;
  var pollenPhase: f32 = 0.0;
  if (isPollen) {
    let mHash = hashU32(bHash ^ 0x27d4eb2fu);
    pollenPhase = hashToUnit(mHash) * TAU;
    let mOffS = (br0 - 0.5) * 0.90;
    let mOffU = (br1 - 0.5) * 0.90;
    let mBaseH = cellHeightM * mix(0.45, 1.15, hashToUnit(hashU32(mHash ^ 0x517cc1b7u)));
    let driftS = sin(driftT * 0.55 + pollenPhase) * 0.22 * motionScale;
    let driftU = cos(driftT * 0.43 + pollenPhase * 1.31) * 0.22 * motionScale;
    let driftH = sin(driftT * 0.38 + pollenPhase * 0.73) * 0.14 * motionScale;
    let fleckR = baseWidthM * mix(0.75, 1.25, br1);
    pollenFy = lv * 2.0 - 1.0;
    let fx = side * (1.0 - abs(pollenFy) * 0.75);
    pollenDsCam = rootCamS + mOffS + driftS + across.x * fx * fleckR;
    pollenDuCam = rootCamU + mOffU + driftU + across.y * fx * fleckR;
    pollenWpH = groundH + mBaseH + driftH + pollenFy * fleckR;
  }

  let slopeLift = dot(slope, rootOffset);
  let dsCam = select(bladeCamS + localS, pollenDsCam, isPollen);
  let duCam = select(bladeCamU + localU, pollenDuCam, isPollen);
  let wpH = select(groundH + slopeLift + localH, pollenWpH, isPollen);

  let camH = frame.cameraRing.z;
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = dsCam * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    dsCam * s1 - wpH * sinTheta,
    duCam,
    (wpH - camH) + dsCam * (s2 * sinHalf) - 2.0 * wpH * (sinHalf * sinHalf),
  );

  let bladeLocalN = vec3<f32>(
    -facing.x * 0.35 + across.x * side * 0.25,
    -facing.y * 0.35 + across.y * side * 0.25,
    0.88,
  ) * select(1.0558643, 1.0209383, abs(side) > 0.5);
  let tLen2 = 1.0 + dot(slope, slope);
  let terrainLocalN = vec3<f32>(-slope.x, -slope.y, 1.0) * inverseSqrt(tLen2);
  let nBlend = select(0.55, 0.80, isLitter);
  let rawBlendedN = mix(bladeLocalN, terrainLocalN, nBlend);
  let blendedLocalN = rawBlendedN * inverseSqrt(max(dot(rawBlendedN, rawBlendedN), 1e-8));
  let worldN = vec3<f32>(
    blendedLocalN.x * cosTheta - blendedLocalN.z * sinTheta,
    blendedLocalN.y,
    blendedLocalN.x * sinTheta + blendedLocalN.z * cosTheta,
  );

  var bladeCol = mix(rootCol, foliageCol * mix(0.86, 1.18, br1), smoothstep(0.0, 0.45, lv));
  var ao = mix(0.55, 1.12, sqrt(lv)) * (0.92 + 0.08 * fade);
  if (isReed) {
    bladeCol = mix(bladeCol, vec3<f32>(0.45, 0.34, 0.16), smoothstep(0.72, 0.98, lv) * 0.65);
  } else if (isPollen) {
    bladeCol = mix(rootCol, foliageCol, clamp(0.5 + 0.5 * pollenFy, 0.0, 1.0));
    let pollenShimmer = select(0.84 + 0.16 * sin(driftT * 1.15 + pollenPhase), 0.90, motionScale < 0.5) * clamp(fade, 0.0, 1.0);
    ao = -max(0.05, pollenShimmer);
  } else {
    // Season look (62, #5209): spring blossom tips on flower-bearing blades (zero ALU at neutral).
    let bloomVal = seasonBloom();
    if (!isLitter && bloomVal > 1e-5 && bloomAccent > 1e-5) {
      let tipMask = smoothstep(0.55, 0.96, lv) * bloomAccent * bloomVal;
      let petalCol = clamp(
        max(foliageCol * vec3<f32>(1.45, 1.20, 1.55), vec3<f32>(0.72, 0.56, 0.24)),
        vec3<f32>(0.0),
        vec3<f32>(1.0),
      );
      bladeCol = mix(bladeCol, petalCol, tipMask * 0.65);
    }
  }
  if (!isPollen && frame.season.z > 1e-5) {
    let slopeSin = clamp(length(slope) * terrainLocalN.z, 0.0, 1.0);
    let localSnow = seasonSnowOnFlat(terrainLocalN.z, slopeSin);
    if (localSnow > 1e-5) {
      let snowRoot = (1.0 - smoothstep(0.0, 0.70, lv)) * localSnow * 0.72;
      bladeCol = mix(bladeCol, vec3<f32>(0.86, 0.90, 0.95), snowRoot);
    }
  }

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.nrm = worldN;
  out.col = bladeCol;
  out.shading = vec4<f32>(lv, ao, bloomAccent, fade);
  return out;
}

// NaN- and +Inf-safe hue-preserving HDR headroom clamp (GROUNDCOVER_HDR_CAP = 3.2) keeping sunlit blade tips crisp.
// Uses ordered comparisons (>= 0.0 and <= 1e20) rather than self-equality so Apple Metal 3 -ffast-math cannot fold NaN checks away.
fn gcHdrClamp(rgb: vec3<f32>) -> vec3<f32> {
  let clean = select(
    select(vec3<f32>(0.0), vec3<f32>(1e20), rgb > vec3<f32>(1e20)),
    rgb,
    (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)),
  );
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, 3.2 / max(peak, 3.2), peak > 3.2);
  return clean * scale;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let vLen2 = dot(in.camRelPos, in.camRelPos);
  let invVLen = inverseSqrt(max(vLen2, 1e-8));
  let V = select(vec3<f32>(0.0, 0.0, 1.0), -in.camRelPos * invVLen, vLen2 > 1e-8);
  let distM = select(0.0, vLen2 * invVLen, vLen2 > 1e-8);
  let nLen2 = dot(in.nrm, in.nrm);
  var N = select(vec3<f32>(0.0, 0.0, 1.0), in.nrm * inverseSqrt(max(nLen2, 1e-8)), nLen2 > 1e-8);
  // Two-sided foliage normal orientation without ever flipping N.z underground.
  let nDotV = dot(N, V);
  var curNdotV = nDotV;
  if (nDotV < 0.0) {
    let flipped = N - 1.4 * nDotV * V;
    let fLen2 = dot(flipped, flipped);
    N = select(vec3<f32>(0.0, 0.0, 1.0), flipped * inverseSqrt(max(fLen2, 1e-8)), fLen2 > 1e-8);
    curNdotV = dot(N, V);
  }
  if (N.z < 0.28) {
    N.z = 0.28;
    N = N * inverseSqrt(max(dot(N, N), 1e-8));
    curNdotV = dot(N, V);
  }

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
  let lv = in.shading.x;
  let ao = in.shading.y;
  let bloomAccent = in.shading.z;

  let rawNdotL = dot(N, L);
  let ndotl = max(rawNdotL, 0.0);

  let rawLuma = dot(in.col, vec3<f32>(0.2126, 0.7152, 0.0722));
  let brightTrim = mix(1.0, 0.85, smoothstep(0.28, 0.58, rawLuma)) * (1.0 + 0.05 * bloomAccent * lv);
  let alb = in.col * brightTrim;
  let sunVisH = gcf16(sunVis);
  // Pre-clamp f16 sun copy to <= 16.0 so sunColH * sunColH (<= 256) never overflows f16 (65504 -> +Inf -> NaN).
  let sunColH = gcvec3(min(sunCol, vec3<f32>(16.0)));
  let safeAlb = select(
    select(vec3<f32>(0.0), vec3<f32>(4.0), alb > vec3<f32>(4.0)),
    alb,
    (alb >= vec3<f32>(0.0)) & (alb <= vec3<f32>(4.0)),
  );
  let safeCol = select(
    select(vec3<f32>(0.0), vec3<f32>(4.0), in.col > vec3<f32>(4.0)),
    in.col,
    (in.col >= vec3<f32>(0.0)) & (in.col <= vec3<f32>(4.0)),
  );
  let albH = gcvec3(safeAlb);
  let colH = gcvec3(safeCol);

  let skyOcc = gcf16(0.60 + 0.40 * ndotl);
  let skyFill = gcvec3(gcf16(0.15), gcf16(0.22), gcf16(0.34)) * (gcf16(0.12) + gcf16(0.88) * sunVisH) * skyOcc;
  let sunWarmth = clamp(sunColH, gcvec3(gcf16(0.5)), gcvec3(gcf16(1.5)));
  let groundFill =
    gcvec3(gcf16(0.05), gcf16(0.055), gcf16(0.04)) *
    mix(gcvec3(gcf16(1.0)), sunWarmth, gcf16(0.35)) *
    (gcf16(0.15) + gcf16(0.85) * sunVisH);
  let hemi = vec3<f32>(mix(groundFill, skyFill, gcf16(0.5 + 0.5 * N.z)));

  // @gc-lit-begin
  if (ao < 0.0) {
    let shimmer = -ao;
    let backDot = max(-dot(V, L), 0.0);
    let forwardMie = backDot * backDot;
    let pollenLit = in.col * sunCol * (sunVis * (0.95 + 1.45 * forwardMie) * shimmer);
    return vec4<f32>(gcHdrClamp(pollenLit), 1.0);
  }
  var spec = vec3<f32>(0.0);
  var translucent = vec3<f32>(0.0);
  var tipRim = vec3<f32>(0.0);
  var diffuse = vec3<f32>(0.0);
  if (sunVis > 1e-4) {
    let wrapDiffuse = max(0.0, (rawNdotL + 0.65) * (1.0 / 1.65));
    diffuse = alb * sunCol * (wrapDiffuse * sunVis * 2.15);
    if (lv > 1e-4) {
      let vDotL = dot(V, L);
      if (vLen2 < 1225.0) {
        let hvLen2 = 2.0 + 2.0 * vDotL;
        let nDotHVec = rawNdotL + curNdotV;
        if (hvLen2 > 1e-8 && nDotHVec > 0.0) {
          let ndoth = nDotHVec * inverseSqrt(hvLen2);
          if (ndoth > 0.35) {
            let h2 = ndoth * ndoth;
            let h4 = h2 * h2;
            let h8 = h4 * h4;
            spec = sunCol * (h8 * h8 * 0.06 * sunVis * lv);
          }
        }
      }
      let backDot = max(-vDotL, 0.0);
      if (backDot > 1e-4) {
        let backCube = gcf16(backDot * backDot * backDot);
        translucent = vec3<f32>(
          colH * gcvec3(gcf16(1.1), gcf16(1.25), gcf16(0.55)) * sunColH * (backCube * sunVisH * gcf16(0.55 * lv)),
        );
      }
      let tipMask = smoothstep(gcf16(0.45), gcf16(0.98), gcf16(lv));
      let omv = clamp(gcf16(1.0) - gcf16(curNdotV), gcf16(0.0), gcf16(1.0));
      let tipFresnel = omv * omv * omv;
      tipRim = vec3<f32>(
        mix(albH, sunColH, gcf16(0.45)) * sunColH * (tipMask * tipFresnel * sunVisH * gcf16(0.22)),
      );
    }
  }
  let color = gcHdrClamp((alb * hemi + diffuse + translucent + spec + tipRim) * ao);
  // @gc-lit-end
  return vec4<f32>(color, 1.0);
}
