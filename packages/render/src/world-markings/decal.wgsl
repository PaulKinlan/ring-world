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
  @location(0) @interpolate(flat) instanceIdx: u32,
  // x: direct sun visibility multiplier, y: sky ambient factor (constant per frame, evaluated in VS)
  @location(1) @interpolate(flat) ringLight: vec2<f32>,
};

// Unit cube vertices in [-1, 1]^3 wound CCW when viewed from outside in our orientation-preserving
// (tangent, bitangent = cross(tangent, normal), normal) basis. Pipeline uses frontFace='ccw',
// cullMode='front' so only back faces draw (working both outside and inside the decal OBB).
fn cubeCorner(vIdx: u32) -> vec3<f32> {
  // 12 triangles (36 vertices), 2 per face: +z, -z, +x, -x, +y, -y.
  let c0 = vec3<f32>(-1.0, -1.0,  1.0);
  let c1 = vec3<f32>( 1.0, -1.0,  1.0);
  let c2 = vec3<f32>( 1.0,  1.0,  1.0);
  let c3 = vec3<f32>(-1.0,  1.0,  1.0);
  let c4 = vec3<f32>(-1.0, -1.0, -1.0);
  let c5 = vec3<f32>( 1.0, -1.0, -1.0);
  let c6 = vec3<f32>( 1.0,  1.0, -1.0);
  let c7 = vec3<f32>(-1.0,  1.0, -1.0);
  switch (vIdx) {
    // +z face
    case 0u: { return c0; } case 1u: { return c1; } case 2u: { return c2; }
    case 3u: { return c0; } case 4u: { return c2; } case 5u: { return c3; }
    // -z face
    case 6u: { return c4; } case 7u: { return c6; } case 8u: { return c5; }
    case 9u: { return c4; } case 10u: { return c7; } case 11u: { return c6; }
    // +x face
    case 12u: { return c1; } case 13u: { return c5; } case 14u: { return c6; }
    case 15u: { return c1; } case 16u: { return c6; } case 17u: { return c2; }
    // -x face
    case 18u: { return c4; } case 19u: { return c0; } case 20u: { return c3; }
    case 21u: { return c4; } case 22u: { return c3; } case 23u: { return c7; }
    // +y face
    case 24u: { return c3; } case 25u: { return c2; } case 26u: { return c6; }
    case 27u: { return c3; } case 28u: { return c6; } case 29u: { return c7; }
    // -y face
    case 30u: { return c4; } case 31u: { return c5; } case 32u: { return c1; }
    case 33u: { return c4; } case 34u: { return c1; } default: { return c0; }
  }
}

@vertex
fn vs(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> VsOut {
  let d = decals[iIdx];
  let local = cubeCorner(vIdx);
  let posCam = d.centerRadius.xyz
    + d.tangentDepth.xyz * (local.x * d.centerRadius.w)
    + d.bitangentTile.xyz * (local.y * d.centerRadius.w)
    + d.normalWeather.xyz * (local.z * d.tangentDepth.w);

  // Evaluate local ring light once per vertex instead of per fragment (zero array-by-value).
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

  var out: VsOut;
  out.clipPos = frame.viewProj * vec4<f32>(posCam, 1.0);
  out.instanceIdx = iIdx;
  out.ringLight = vec2<f32>(blockSunVis, blockSky);
  return out;
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn rockNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn reconstructDepthNormal(
  pix: vec2<i32>,
  dims: vec2<i32>,
  posCam: vec3<f32>,
  invViewport: vec2<f32>,
  fallbackN: vec3<f32>,
) -> vec3<f32> {
  // Fast 2-tap forward difference; only falls back to opposite neighbour at viewport/sky edges.
  let pixR = vec2<i32>(min(pix.x + 1, dims.x - 1), pix.y);
  let dR = textureLoad(depthTex, pixR, 0);
  var dx = vec3<f32>(0.0);
  if (dR > 0.0 && pixR.x != pix.x) {
    let pR = unprojectReversedZ(pixelToNdc(vec2<f32>(f32(pixR.x) + 0.5, f32(pixR.y) + 0.5), invViewport), dR, frame.invViewProj);
    dx = pR - posCam;
  } else {
    let pixL = vec2<i32>(max(pix.x - 1, 0), pix.y);
    let dL = textureLoad(depthTex, pixL, 0);
    if (dL > 0.0 && pixL.x != pix.x) {
      let pL = unprojectReversedZ(pixelToNdc(vec2<f32>(f32(pixL.x) + 0.5, f32(pixL.y) + 0.5), invViewport), dL, frame.invViewProj);
      dx = posCam - pL;
    }
  }

  let pixD = vec2<i32>(pix.x, min(pix.y + 1, dims.y - 1));
  let dD = textureLoad(depthTex, pixD, 0);
  var dy = vec3<f32>(0.0);
  if (dD > 0.0 && pixD.y != pix.y) {
    let pD = unprojectReversedZ(pixelToNdc(vec2<f32>(f32(pixD.x) + 0.5, f32(pixD.y) + 0.5), invViewport), dD, frame.invViewProj);
    dy = pD - posCam;
  } else {
    let pixU = vec2<i32>(pix.x, max(pix.y - 1, 0));
    let dU = textureLoad(depthTex, pixU, 0);
    if (dU > 0.0 && pixU.y != pix.y) {
      let pU = unprojectReversedZ(pixelToNdc(vec2<f32>(f32(pixU.x) + 0.5, f32(pixU.y) + 0.5), invViewport), dU, frame.invViewProj);
      dy = posCam - pU;
    }
  }

  let raw = cross(dx, dy);
  let lenSq = dot(raw, raw);
  if (lenSq <= 1e-12) {
    return fallbackN;
  }
  let n = raw * inverseSqrt(lenSq);
  // Orient geometric normal toward the camera (-posCam).
  return select(-n, n, dot(n, -posCam) >= 0.0);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    discard;
  }
  let invInternal = 1.0 / vec2<f32>(max(dims, vec2<i32>(1, 1)));
  let pix = clamp(
    vec2<i32>(in.clipPos.xy),
    vec2<i32>(0, 0),
    max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)),
  );
  let depth = textureLoad(depthTex, pix, 0);
  if (depth <= 0.0) {
    discard;
  }

  // Unproject using depthTex internal dimensions (not output viewport) so decals stay locked
  // to geometry whenever M1.5 TAA dynamic resolution scales internalSize < viewport (#1216).
  let screenUv = in.clipPos.xy * invInternal;
  let ndc = pixelToNdc(in.clipPos.xy, invInternal);
  let posCam = unprojectReversedZ(ndc, depth, frame.invViewProj);

  let d = decals[in.instanceIdx];
  let rel = posCam - d.centerRadius.xyz;
  let invR = 1.0 / max(d.centerRadius.w, 1e-4);
  let invD = 1.0 / max(d.tangentDepth.w, 1e-4);
  let lx = dot(rel, d.tangentDepth.xyz) * invR;
  let ly = dot(rel, d.bitangentTile.xyz) * invR;
  let lz = dot(rel, d.normalWeather.xyz) * invD;

  if (abs(lx) > 1.0 || abs(ly) > 1.0 || abs(lz) > 1.0) {
    discard;
  }

  // Distance fade before draw-distance horizon.
  let camDist = length(posCam);
  let fadeStart = max(passParams.info.z, 0.0);
  let drawDist = max(passParams.info.w, fadeStart + 1.0);
  let distFade = 1.0 - smoothstep(fadeStart, drawDist, camDist);
  if (distFade <= 0.001) {
    discard;
  }

  // Sample 4x4 procedural stamp atlas BEFORE normal decode/reconstruction so ~75% empty
  // background pixels inside each OBB skip normalRoughness / depth-gradient reads completely.
  let tileIdx = u32(clamp(floor(d.bitangentTile.w + 0.5), 0.0, 15.0));
  let tileCol = f32(tileIdx & 3u);
  let tileRow = f32(tileIdx >> 2u);
  let localUv = vec2<f32>(lx * 0.5 + 0.5, 0.5 - ly * 0.5);
  let atlasUv = (vec2<f32>(tileCol, tileRow) + clamp(localUv, vec2<f32>(0.01), vec2<f32>(0.99))) * 0.25;
  let mask = textureSampleLevel(stampAtlas, stampSampler, atlasUv, 0.0).r;
  if (mask <= 0.01) {
    discard;
  }

  // Sample M1.5 octahedral normalRoughness when bound; otherwise reconstruct from depth gradient.
  var surfN = d.normalWeather.xyz;
  if (passParams.info.x > 0.5) {
    let nrDims = vec2<i32>(textureDimensions(normalRoughTex, 0));
    if (nrDims.x > 0 && nrDims.y > 0) {
      let nrPix = clamp(
        pix,
        vec2<i32>(0, 0),
        max(nrDims - vec2<i32>(1, 1), vec2<i32>(0, 0)),
      );
      let nr = textureLoad(normalRoughTex, nrPix, 0);
      if (nr.w > 0.001 || nr.z > 0.001) {
        surfN = octDecode(nr.xy);
      } else {
        surfN = reconstructDepthNormal(pix, dims, posCam, invInternal, d.normalWeather.xyz);
      }
    } else {
      surfN = reconstructDepthNormal(pix, dims, posCam, invInternal, d.normalWeather.xyz);
    }
  } else {
    surfN = reconstructDepthNormal(pix, dims, posCam, invInternal, d.normalWeather.xyz);
  }

  // Smooth fadeout on grazing surface angles (zero below dot(surfN, decalN) = 0.35).
  let ndot = dot(surfN, d.normalWeather.xyz);
  let angleFade = smoothstep(0.35, 0.62, ndot);
  if (angleFade <= 0.001) {
    discard;
  }

  let depthFade = 1.0 - smoothstep(0.72, 1.0, abs(lz));

  // Deterministic rock-crevice grain + weathering erosion noise anchored to camera-invariant
  // decal orientation/tile attributes so grain never shimmers as the camera walks (#1216).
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
  let grain = rockNoise2(vec2<f32>(lx, ly) * (d.centerRadius.w * 7.0) + seedShift);
  let weather = clamp(d.normalWeather.w, 0.0, 1.0);
  // Weathering erodes pigment out of high spots first while clinging slightly longer in crevices.
  let erosion = smoothstep(weather * 0.78, weather * 0.78 + 0.24, grain * 0.65 + mask * 0.55);
  let weatherFade = mix(1.0, 0.38, weather);
  let creviceMod = mix(0.78, 1.08, grain);
  let alpha = clamp(mask * erosion * weatherFade * angleFade * depthFade * distFade * creviceMod, 0.0, 0.96);
  if (alpha <= 0.01) {
    discard;
  }

  let sheltered = clamp(d.emissiveShelter.w, 0.0, 1.0);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0) * in.ringLight.x * (1.0 - sheltered * 0.92);
  let ndotl = max(dot(surfN, frame.sunDir.xyz), 0.0);
  var castShadow = 1.0;
  if (ndotl > 0.0 && sunVis > 0.001) {
    castShadow = shadowAt(posCam, surfN);
  }
  let directLight = frame.sunColor.rgb * (ndotl * sunVis * castShadow);

  let skyFactor = in.ringLight.y * mix(1.0, 0.14, sheltered);
  let hemi = 0.55 + 0.45 * clamp(surfN.z, -1.0, 1.0);
  let rawAmbient = vec3<f32>(0.24, 0.28, 0.36) * (skyFactor * hemi) + vec3<f32>(0.012, 0.014, 0.018);
  let ao = ambientAt(screenUv, 1.0, linearDepthFromReversedZ(depth));
  let ambientLight = rawAmbient * ao;

  // Spore-ink bioluminescence: subtle at noon, clearly luminous in dark caves (feeds HDR bloom).
  let brightness = clamp(dot(directLight + ambientLight, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  let darkBoost = mix(1.0, 0.14, smoothstep(0.03, 0.45, brightness));
  let emissive = d.emissiveShelter.rgb * (darkBoost * (0.75 + 0.35 * sheltered) * mix(1.0, 0.45, weather));

  let litColor = d.albedoRough.rgb * (directLight + ambientLight) + emissive;
  return vec4<f32>(litColor, alpha);
}
