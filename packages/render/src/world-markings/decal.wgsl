// Projected OBB mineral pigment decal shader (`?flags=world-markings`, #172).
// Composed after FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL, SKY_LIGHT_WGSL,
// shadowAtWgsl(1), and ambientSampleWgsl(2).
// Uses a colour-only HDR pass (`rgba16float`) reading `depthTex` (`texture_depth_2d`) and optional
// M1.5 `normalRoughTex` (`rgba8unorm`), avoiding WebGPU depth read/attachment conflicts.

struct DecalInstance {
  // xyz: camera-relative centre (m), w: radiusM
  centerRadius: vec4<f32>,
  // xyz: unit tangent (+u on stamp), w: half depth extent along normal (m)
  tangentDepth: vec4<f32>,
  // xyz: unit bitangent (+v up on stamp = cross(tangent, normal)), w: atlas tile index 0..15
  bitangentTile: vec4<f32>,
  // xyz: unit surface normal, w: weathering in [0, 1]
  normalWeather: vec4<f32>,
  // rgb: linear pigment albedo, w: roughness
  albedoRough: vec4<f32>,
  // rgb: linear HDR emissive (spore-ink only), w: sheltered flag (0 or 1)
  emissiveShelter: vec4<f32>,
};

override WM_HAS_NR: bool = true;
override WM_HAS_EMISSIVE: bool = true;
override WM_HAS_DIST_FADE: bool = true;
override WM_HAS_AMBIENT: bool = true;

struct PassParams {
  // x: 1.0 when M1.5 normalRoughness is bound, 0.0 for depth-gradient fallback
  // y: active decal count
  // z: fade start distance (m)
  // w: max draw distance (m)
  info: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> decals: array<DecalInstance>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(4) var stampAtlas: texture_2d<f32>;
@group(0) @binding(5) var stampSampler: sampler;
@group(0) @binding(6) var<uniform> passParams: PassParams;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat, either) instanceIdx: u32,
  // x: sunVis * sunDir.w, y: sky ambient factor, z: invR (1/radiusM), w: invD (1/halfDepthM)
  @location(1) @interpolate(flat, either) lightInvExtent: vec4<f32>,
  // xy: camera-invariant crevice seedShift, zw: 4x4 atlas tile (col, row)
  @location(2) @interpolate(flat, either) seedTile: vec4<f32>,
};

// Unit cube vertices in [-1, 1]^3 wound CCW when viewed from outside in our orientation-preserving
// (tangent, bitangent = cross(tangent, normal), normal) basis. Pipeline uses frontFace='ccw',
// cullMode='front' so only back faces draw (working both outside and inside the decal OBB).
const CUBE_CORNERS = array<vec3<f32>, 36>(
  // +z face
  vec3<f32>(-1.0, -1.0, 1.0), vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0),
  vec3<f32>(-1.0, -1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(-1.0, 1.0, 1.0),
  // -z face
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(1.0, 1.0, -1.0), vec3<f32>(1.0, -1.0, -1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(-1.0, 1.0, -1.0), vec3<f32>(1.0, 1.0, -1.0),
  // +x face
  vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(1.0, -1.0, -1.0), vec3<f32>(1.0, 1.0, -1.0),
  vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(1.0, 1.0, -1.0), vec3<f32>(1.0, 1.0, 1.0),
  // -x face
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(-1.0, -1.0, 1.0), vec3<f32>(-1.0, 1.0, 1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(-1.0, 1.0, 1.0), vec3<f32>(-1.0, 1.0, -1.0),
  // +y face
  vec3<f32>(-1.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, -1.0),
  vec3<f32>(-1.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, -1.0), vec3<f32>(-1.0, 1.0, -1.0),
  // -y face
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(1.0, -1.0, -1.0), vec3<f32>(1.0, -1.0, 1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(-1.0, -1.0, 1.0),
);

@vertex
fn vs(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> VsOut {
  let d = decals[iIdx];
  let local = CUBE_CORNERS[min(vIdx, 35u)];
  let posCam = d.centerRadius.xyz
    + d.tangentDepth.xyz * (local.x * d.centerRadius.w)
    + d.bitangentTile.xyz * (local.y * d.centerRadius.w)
    + d.normalWeather.xyz * (local.z * d.tangentDepth.w);

  // Evaluate local ring light and decal-constant attributes once per vertex instead of per fragment.
  let sNorm = frame.cameraRing.w;
  let halfW = max(frame.ring.y * 0.5, 1.0);
  let uNorm = clamp(frame.cameraRing.y / halfW, -1.0, 1.0);
  let localLight = lightSampleAtVec4x4(
    frame.light[0],
    frame.light[1],
    frame.light[2],
    frame.light[3],
    sNorm,
    uNorm,
  );
  let hasLightBlock =
    (abs(frame.light[0].x) + abs(frame.light[0].y) + abs(frame.light[0].z) +
     abs(frame.light[0].w) + abs(frame.light[1].x) + abs(frame.light[1].y)) > 0.0;
  let blockSunVis = select(1.0, clamp(localLight.sunVisible, 0.0, 1.0), hasLightBlock);
  let blockSky = select(max(frame.sunDir.w * 0.75, 0.04), max(localLight.skyLight, 0.02), hasLightBlock);
  let invR = 1.0 / max(d.centerRadius.w, 1e-4);
  let invD = 1.0 / max(d.tangentDepth.w, 1e-4);
  let tileIdx = u32(clamp(floor(d.bitangentTile.w + 0.5), 0.0, 15.0));
  let seedShift = vec2<f32>(
    fract(
      d.normalWeather.x * 13.17 + d.normalWeather.y * 7.31 + d.normalWeather.z * 5.19 +
      d.bitangentTile.w * 0.31 + d.centerRadius.w * 1.73
    ) * 19.0,
    fract(
      d.tangentDepth.x * 11.23 + d.tangentDepth.y * 17.13 + d.tangentDepth.z * 3.71 +
      d.bitangentTile.w * 0.53 + d.tangentDepth.w * 2.11
    ) * 23.0,
  );

  // #5060 TBDR fence: keep a single-vertex dependency on upstream depthTex (and normalRoughTex when
  // active) so Metal 3 TBDR does not launch vs (and its beginRenderPass timestamp) concurrently
  // with upstream opaque/prepass rasterization. Multiplied by 0.0 so clipPos is unchanged.
  var zFence = 0.0;
  if (iIdx == 0u && vIdx == 0u) {
    let fDims = vec2<i32>(textureDimensions(depthTex, 0));
    if (fDims.x > 0 && fDims.y > 0) {
      zFence += textureLoad(depthTex, vec2<i32>(0, 0), 0) * 0.0;
    }
    if (WM_HAS_NR) {
      let nrDims = vec2<i32>(textureDimensions(normalRoughTex, 0));
      if (nrDims.x > 0 && nrDims.y > 0) {
        zFence += textureLoad(normalRoughTex, vec2<i32>(0, 0), 0).a * 0.0;
      }
    }
  }

  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(posCam, 1.0);
  out.clipPos.z += zFence;
  out.instanceIdx = iIdx;
  out.lightInvExtent = vec4<f32>(
    clamp(frame.sunDir.w, 0.0, 1.0) * blockSunVis,
    blockSky,
    invR,
    invD,
  );
  out.seedTile = vec4<f32>(seedShift, f32(tileIdx & 3u) * 0.25, f32(tileIdx >> 2u) * 0.25);
  return out;
}

fn rockNoise2(p: vec2<f32>) -> wmf16 {
  let i = floor(p);
  let f = wmvec2(fract(p));
  let u = f * f * (wmvec2(wmf16(3.0)) - wmvec2(wmf16(2.0)) * f);
  let ix = vec4<f32>(i.x, i.x + 1.0, i.x, i.x + 1.0);
  let iy = vec4<f32>(i.y, i.y, i.y + 1.0, i.y + 1.0);
  var qx = fract(ix * 123.34);
  var qy = fract(iy * 456.21);
  let d = qx * (qx + 45.32) + qy * (qy + 45.32);
  qx += d;
  qy += d;
  let h = wmvec4(fract(qx * qy));
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y);
}

fn unprojectClipColBase(
  baseCol: vec4<f32>,
  col: vec4<f32>,
  ndcAxis: f32,
  depth: f32,
) -> vec3<f32> {
  let clip = baseCol + col * ndcAxis + frame.invViewProj[2] * depth;
  let validW = abs(clip.w) > 1e-12;
  let safeW = select(1.0, clip.w, validW);
  return select(vec3<f32>(0.0), clip.xyz / safeW, validW);
}

fn reconstructDepthNormal(
  pix: vec2<i32>,
  dims: vec2<i32>,
  posCam: vec3<f32>,
  invViewport: vec2<f32>,
  fallbackN: vec3<f32>,
) -> vec3<f32> {
  // Fast 2-tap forward difference reusing shared invViewProj columns; falls back at sky edges.
  let ndcC = pixelToNdc(vec2<f32>(f32(pix.x) + 0.5, f32(pix.y) + 0.5), invViewport);
  let baseH = frame.invViewProj[1] * ndcC.y + frame.invViewProj[3];
  let pixR = vec2<i32>(min(pix.x + 1, dims.x - 1), pix.y);
  let dR = textureLoad(depthTex, pixR, 0);
  var dx = vec3<f32>(0.0);
  if (dR > 0.0 && pixR.x != pix.x) {
    let ndcRx = (f32(pixR.x) + 0.5) * invViewport.x * 2.0 - 1.0;
    dx = unprojectClipColBase(baseH, frame.invViewProj[0], ndcRx, dR) - posCam;
  } else {
    let pixL = vec2<i32>(max(pix.x - 1, 0), pix.y);
    let dL = textureLoad(depthTex, pixL, 0);
    if (dL > 0.0 && pixL.x != pix.x) {
      let ndcLx = (f32(pixL.x) + 0.5) * invViewport.x * 2.0 - 1.0;
      dx = posCam - unprojectClipColBase(baseH, frame.invViewProj[0], ndcLx, dL);
    }
  }

  let baseV = frame.invViewProj[0] * ndcC.x + frame.invViewProj[3];
  let pixD = vec2<i32>(pix.x, min(pix.y + 1, dims.y - 1));
  let dD = textureLoad(depthTex, pixD, 0);
  var dy = vec3<f32>(0.0);
  if (dD > 0.0 && pixD.y != pix.y) {
    let ndcDy = 1.0 - (f32(pixD.y) + 0.5) * invViewport.y * 2.0;
    dy = unprojectClipColBase(baseV, frame.invViewProj[1], ndcDy, dD) - posCam;
  } else {
    let pixU = vec2<i32>(pix.x, max(pix.y - 1, 0));
    let dU = textureLoad(depthTex, pixU, 0);
    if (dU > 0.0 && pixU.y != pix.y) {
      let ndcUy = 1.0 - (f32(pixU.y) + 0.5) * invViewport.y * 2.0;
      dy = posCam - unprojectClipColBase(baseV, frame.invViewProj[1], ndcUy, dU);
    }
  }

  let raw = cross(dx, dy);
  let lenSq = dot(raw, raw);
  if (!(lenSq > 1e-12) || !(lenSq <= 1e30)) {
    return fallbackN;
  }
  let n = raw * inverseSqrt(lenSq);
  // Orient geometric normal toward the camera (-posCam).
  return select(-n, n, dot(n, -posCam) >= 0.0);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  // Alpha-0 early returns are bit-exact with `discard` under `src-alpha / one-minus-src-alpha`
  // color + `zero / one` alpha blending with `depthWriteEnabled: false`, while preserving
  // Apple Metal 3 hardware Early-Z (`depthCompare: 'less-equal'`) and avoiding TBDR discard masks.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let invInternal = 1.0 / vec2<f32>(dims);
  let pix = clamp(
    vec2<i32>(in.clipPos.xy),
    vec2<i32>(0, 0),
    dims - vec2<i32>(1, 1),
  );
  let depth = textureLoad(depthTex, pix, 0);
  if (!(depth > 0.0) || !(depth <= 1.0)) {
    return vec4<f32>(0.0);
  }

  // Unproject using depthTex internal dimensions (not output viewport) so decals stay locked
  // to geometry whenever M1.5 TAA dynamic resolution scales internalSize < viewport (#1216).
  let ndc = pixelToNdc(in.clipPos.xy, invInternal);
  let posCam = unprojectReversedZ(ndc, depth, frame.invViewProj);

  let d = decals[in.instanceIdx];
  let rel = posCam - d.centerRadius.xyz;
  let lx = dot(rel, d.tangentDepth.xyz) * in.lightInvExtent.z;
  let ly = dot(rel, d.bitangentTile.xyz) * in.lightInvExtent.z;
  let lz = dot(rel, d.normalWeather.xyz) * in.lightInvExtent.w;

  if (!(abs(lx) <= 1.0) || !(abs(ly) <= 1.0) || !(abs(lz) <= 1.0)) {
    return vec4<f32>(0.0);
  }

  // Distance fade before draw-distance horizon (avoid sqrt when inside fadeStart).
  var distFade: wmf16 = wmf16(1.0);
  if (WM_HAS_DIST_FADE) {
    let fadeStart = max(passParams.info.z, 0.0);
    let drawDist = max(passParams.info.w, fadeStart + 1.0);
    let camDistSq = dot(posCam, posCam);
    if (camDistSq >= drawDist * drawDist) {
      return vec4<f32>(0.0);
    }
    if (camDistSq > fadeStart * fadeStart) {
      let camDist = sqrt(camDistSq);
      distFade = wmf16(1.0 - smoothstep(fadeStart, drawDist, camDist));
      if (distFade <= wmf16(0.001)) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Sample 4x4 procedural stamp atlas BEFORE normal decode/reconstruction so ~75% empty
  // background pixels inside each OBB skip normalRoughness / depth-gradient reads completely.
  let localUv = vec2<f32>(lx * 0.5 + 0.5, 0.5 - ly * 0.5);
  let atlasUv = in.seedTile.zw + clamp(localUv, vec2<f32>(0.01), vec2<f32>(0.99)) * 0.25;
  let mask = wmf16(clamp(textureSampleLevel(stampAtlas, stampSampler, atlasUv, 0.0).r, 0.0, 1.0));
  if (mask <= wmf16(0.01)) {
    return vec4<f32>(0.0);
  }

  // Upper-bound alpha reject BEFORE normalRoughTex load or depth-gradient normal.
  let absLz = wmf16(abs(lz));
  let depthFade = select(wmf16(1.0), wmf16(1.0) - smoothstep(wmf16(0.72), wmf16(1.0), absLz), absLz > wmf16(0.72));
  let weather = wmf16(clamp(d.normalWeather.w, 0.0, 1.0));
  let weatherFade = mix(wmf16(1.0), wmf16(0.38), weather);
  if (mask * weatherFade * depthFade * distFade * wmf16(1.08) <= wmf16(0.01)) {
    return vec4<f32>(0.0);
  }

  // Sample M1.5 octahedral normalRoughness when bound; otherwise reconstruct from depth gradient.
  var surfN = d.normalWeather.xyz;
  var haveSurfN = false;
  if (WM_HAS_NR && passParams.info.x > 0.5) {
    let nrDims = vec2<i32>(textureDimensions(normalRoughTex, 0));
    if (nrDims.x > 0 && nrDims.y > 0) {
      let nrPix = clamp(pix, vec2<i32>(0, 0), nrDims - vec2<i32>(1, 1));
      let nr = textureLoad(normalRoughTex, nrPix, 0);
      if (nr.w > 0.001 || nr.z > 0.001) {
        surfN = octDecode(nr.xy);
        haveSurfN = true;
      }
    }
  }
  if (!haveSurfN) {
    surfN = reconstructDepthNormal(pix, dims, posCam, invInternal, d.normalWeather.xyz);
  }

  // Smooth fadeout on grazing surface angles (zero below dot(surfN, decalN) = 0.35).
  let ndot = wmf16(clamp(dot(surfN, d.normalWeather.xyz), -1.0, 1.0));
  if (ndot <= wmf16(0.35)) {
    return vec4<f32>(0.0);
  }
  let angleFade = smoothstep(wmf16(0.35), wmf16(0.62), ndot);
  if (angleFade <= wmf16(0.001)) {
    return vec4<f32>(0.0);
  }

  // Camera-invariant crevice noise shifted by vertex-hoisted seedShift (#1216).
  let grain = rockNoise2(vec2<f32>(lx, ly) * (d.centerRadius.w * 7.0) + in.seedTile.xy);
  // Weathering erodes pigment out of high spots first while clinging slightly longer in crevices.
  let eLo = weather * wmf16(0.78);
  let erosion = smoothstep(eLo, eLo + wmf16(0.24), grain * wmf16(0.65) + mask * wmf16(0.55));
  let creviceMod = mix(wmf16(0.78), wmf16(1.08), grain);
  let alpha = clamp(mask * erosion * weatherFade * angleFade * depthFade * distFade * creviceMod, wmf16(0.0), wmf16(0.96));
  if (alpha <= wmf16(0.01)) {
    return vec4<f32>(0.0);
  }

  let sheltered = wmf16(clamp(d.emissiveShelter.w, 0.0, 1.0));
  let sunVis = wmf16(clamp(in.lightInvExtent.x, 0.0, 1.0)) * (wmf16(1.0) - sheltered * wmf16(0.92));
  let safeSunRgb = select(
    vec3<f32>(0.0),
    min(frame.sunColor.rgb, vec3<f32>(64.0)),
    (frame.sunColor.rgb >= vec3<f32>(0.0)) & (frame.sunColor.rgb <= vec3<f32>(1e20)),
  );
  let sunColH = wmvec3(safeSunRgb);
  let ndotl = wmf16(max(dot(surfN, frame.sunDir.xyz), 0.0));
  var directLight = wmvec3(wmf16(0.0));
  var mineralSheen = wmvec3(wmf16(0.0));
  if (ndotl > 0.0 && sunVis > 0.001) {
    let castShadow = shadowAt(posCam, surfN);
    if (castShadow > 0.0) {
      let castShadowH = wmf16(clamp(castShadow, 0.0, 1.0));
      let sunEnergy = ndotl * sunVis * castShadowH;
      directLight = sunColH * sunEnergy;
      // Power-free directional mineral pigment sheen (fresh ochre/chalk/cinnabar catches crisp starlight;
      // weathered markings flatten toward matte stone).
      let camDistSq = max(dot(posCam, posCam), 1e-8);
      let viewDir = -posCam * inverseSqrt(camDistSq);
      let halfRaw = frame.sunDir.xyz + viewDir;
      let halfLenSq = dot(halfRaw, halfRaw);
      if (halfLenSq > 1e-8) {
        let halfDir = halfRaw * inverseSqrt(halfLenSq);
        let ndoth = clamp(wmf16(dot(surfN, halfDir)), wmf16(0.0), wmf16(1.0));
        let s2 = ndoth * ndoth;
        let s4 = s2 * s2;
        let s8 = s4 * s4;
        let rough = clamp(wmf16(d.albedoRough.w), wmf16(0.05), wmf16(1.0));
        let sheenMask =
          (wmf16(1.0) - rough) *
          (wmf16(1.0) - weather * wmf16(0.65)) *
          (sunVis * castShadowH);
        mineralSheen = sunColH * (s8 * sheenMask * wmf16(0.22));
      }
    }
  }

  let skyFactor = wmf16(clamp(in.lightInvExtent.y, 0.0, 16.0)) * mix(wmf16(1.0), wmf16(0.14), sheltered);
  let hemi = wmf16(0.55) + wmf16(0.45) * clamp(wmf16(surfN.z), wmf16(-1.0), wmf16(1.0));
  let sunTint = clamp(sunColH, wmvec3(wmf16(0.45)), wmvec3(wmf16(1.6)));
  let skyTint = mix(
    wmvec3(wmf16(0.24), wmf16(0.28), wmf16(0.36)),
    wmvec3(wmf16(0.24), wmf16(0.27), wmf16(0.33)) * sunTint,
    wmf16(0.35),
  );
  let rawAmbient =
    skyTint * (skyFactor * hemi) +
    wmvec3(wmf16(0.012), wmf16(0.014), wmf16(0.018));
  var ao = wmf16(1.0);
  if (WM_HAS_AMBIENT && ambientSampleParams.x > 0.0) {
    let screenUv = in.clipPos.xy * invInternal;
    ao = wmf16(ambientAt(screenUv, 1.0, linearDepthFromReversedZ(depth)));
  }
  let ambientLight = rawAmbient * ao;

  let pigmentRelief = mix(wmf16(0.90), wmf16(1.10), grain);
  let lit = directLight + ambientLight;
  let safeAlbedo = select(
    vec3<f32>(0.0),
    min(d.albedoRough.rgb, vec3<f32>(4.0)),
    (d.albedoRough.rgb >= vec3<f32>(0.0)) & (d.albedoRough.rgb <= vec3<f32>(1e20)),
  );
  var litColor = wmvec3(safeAlbedo) * lit * pigmentRelief + mineralSheen;
  if (WM_HAS_EMISSIVE) {
    if (dot(d.emissiveShelter.rgb, d.emissiveShelter.rgb) > 0.0) {
      // Spore-ink bioluminescence: subtle at noon, clearly luminous in dark caves (feeds HDR bloom).
      let brightness = clamp(
        dot(lit, wmvec3(wmf16(0.2126), wmf16(0.7152), wmf16(0.0722))),
        wmf16(0.0),
        wmf16(1.0),
      );
      let darkBoost = mix(wmf16(1.0), wmf16(0.14), smoothstep(wmf16(0.03), wmf16(0.45), brightness));
      let emScale =
        darkBoost *
        (wmf16(0.75) + wmf16(0.35) * sheltered) *
        mix(wmf16(1.0), wmf16(0.45), weather);
      let safeEmissive = select(
        vec3<f32>(0.0),
        min(d.emissiveShelter.rgb, vec3<f32>(32.0)),
        (d.emissiveShelter.rgb >= vec3<f32>(0.0)) & (d.emissiveShelter.rgb <= vec3<f32>(1e20)),
      );
      litColor += wmvec3(safeEmissive) * emScale;
    }
  }
  let rawIn = vec3<f32>(litColor);
  let finiteIn = select(
    vec3<f32>(0.0),
    rawIn,
    (rawIn >= vec3<f32>(0.0)) & (rawIn <= vec3<f32>(1e20)),
  );
  let rawColor = select(finiteIn, vec3<f32>(3.0), rawIn > vec3<f32>(1e20));
  let peak = max(rawColor.r, max(rawColor.g, rawColor.b));
  let hdrScale = select(1.0, 3.0 / max(peak, 1e-6), peak > 3.0);
  return vec4<f32>(rawColor * hdrScale, f32(alpha));
}
