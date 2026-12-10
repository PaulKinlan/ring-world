// Octahedral HDR sky-and-arch reflection probe generator and roughness pre-filter.
// Composed with OCTAHEDRAL_WGSL and SKY_ATMOS_WGSL (same flat-slab atmosphere functions as
// render-sky, keeping design 34 principle 1: one light model).

struct ProbeParams {
  // x: halfWidthOverR, y: uOverR, z: wallHeightOverR, w: hOverR
  ringGeom: vec4<f32>,
  // x: verticalTau, y: oceanFraction, z: skyLight, w: warmth
  atmos: vec4<f32>,
  // xyz: unit direction to star in local frame (+x=+s, +y=+u, +z=up), w: starCosRadius
  sunDir: vec4<f32>,
  // xyz: linear star RGB, w: archBrightness multiplier
  sunColor: vec4<f32>,
  // xyz: atmosphere Rayleigh tint RGB, w: probeSize (px, mip 0)
  tintSize: vec4<f32>,
  // xyz: diffuse ground bounce albedo, w: ringSeedPhase
  groundSeed: vec4<f32>,
  // x: dstSize, y: srcSize, z: filterSpreadUv, w: mipLevel
  mipInfo: vec4<f32>,
  // x: useHifiSkyView (1 when sampling Hillaire SkyViewLUT bound at srcMip/probeSampler, else 0),
  // y: sunVisible in [0, 1] (0 when star is occulted by shadow plates / eclipse).
  reserved: vec4<f32>,
};

@group(0) @binding(0) var<uniform> pp: ProbeParams;
@group(0) @binding(1) var dstMip: texture_storage_2d<rgba16float, write>;

@group(0) @binding(2) var srcMip: texture_2d<f32>;
@group(0) @binding(3) var probeSampler: sampler;

fn probeHash(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453123);
}

fn probeNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(probeHash(i), probeHash(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(probeHash(i + vec2<f32>(0.0, 1.0)), probeHash(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

// Mirror-wraps out-of-range octahedral [0, 1]^2 UVs seamlessly across sphere edges.
fn octWrapUv(uvIn: vec2<f32>) -> vec2<f32> {
  var u = uvIn.x;
  var v = uvIn.y;
  if (u < 0.0) {
    u = -u;
    v = 1.0 - v;
  } else if (u > 1.0) {
    u = 2.0 - u;
    v = 1.0 - v;
  }
  if (v < 0.0) {
    v = -v;
    u = 1.0 - u;
  } else if (v > 1.0) {
    v = 2.0 - v;
    u = 1.0 - u;
  }
  return clamp(vec2<f32>(u, v), vec2<f32>(0.0), vec2<f32>(1.0));
}

fn evalBeyondSky(dir: vec3<f32>, sunDir: vec3<f32>, starCol: vec3<f32>, tint: vec3<f32>) -> vec3<f32> {
  let halfW = pp.ringGeom.x;
  let uOverR = pp.ringGeom.y;
  let wallH = pp.ringGeom.z;
  let eps = pp.ringGeom.w;
  let verticalTau = pp.atmos.x;
  let oceanFrac = pp.atmos.y;
  let skyLight = pp.atmos.z;
  let archBright = pp.sunColor.w;

  // Deep space baseline with gentle corona towards the star (exclude raw 1000+ disc fireflies
  // so reflections pick up a smooth velvety star bloom without aliasing spikes).
  let sunCos = dot(dir, sunDir);
  var beyond = vec3<f32>(0.002, 0.003, 0.006);
  let mu = max(sunCos, 0.0);
  let mu2 = mu * mu;
  let mu4 = mu2 * mu2;
  let mu8 = mu4 * mu4;
  let mu16 = mu8 * mu8;
  let mu32 = mu16 * mu16;
  let mu64 = mu32 * mu32;
  let mu128 = mu64 * mu64;
  let sunVis = clamp(pp.reserved.y, 0.0, 1.0);
  let skyScale = max(skyLight, 0.05) * sunVis;
  let sunCorona = select(0.0, mu128 * mu32 * mu16 * mu4, mu > 1e-6);
  beyond += starCol * (sunCorona * 4.5 + mu16 * 0.25) * skyScale;
  if (sunCos > pp.sunDir.w) {
    beyond += starCol * max(skyLight, 0.1) * 14.0 * sunVis;
  }

  let a = dir.x * dir.x + dir.z * dir.z;
  if (a > 1e-12 && dir.z > 0.001) {
    let b = (1.0 - eps) * dir.z;
    let disc = max(b * b + a * eps * (2.0 - eps), 0.0);
    // Additive root: cancellation-free even when h/R ~ 1e-11 on great rings.
    let s = (b + sqrt(disc)) / a;
    let uHit = uOverR + s * dir.y;
    if (s > 0.002 && abs(uHit) <= halfW) {
      let hitX = s * dir.x;
      let hitZRelAxis = s * dir.z - (1.0 - eps);
      let hitLen2 = hitX * hitX + hitZRelAxis * hitZRelAxis;
      let hitValid = hitLen2 > 1e-12;
      let theta = select(0.0, atan2(hitX, select(1.0, -hitZRelAxis, hitValid)), hitValid);
      let uFrac = uHit / max(halfW, 1e-7);
      let pat = probeNoise(vec2<f32>(theta * 14.0 + pp.groundSeed.w, uFrac * 3.5)) * 0.65
        + probeNoise(vec2<f32>(theta * 34.0, uFrac * 9.0 + 2.3)) * 0.35;
      let isLand = smoothstep(oceanFrac - 0.1, oceanFrac + 0.12, pat);
      let oceanCol = vec3<f32>(0.06, 0.19, 0.36);
      let landCol = vec3<f32>(0.36, 0.33, 0.24);
      let cloudP = probeNoise(vec2<f32>(theta * 22.0 + 4.1, uFrac * 5.0 - 1.7));
      let cloudW = smoothstep(0.54, 0.8, cloudP) * 0.65;
      let surfAlbedo = mix(mix(oceanCol, landCol, isLand), vec3<f32>(0.86, 0.88, 0.92), cloudW);

      let inwardRaw = vec3<f32>(-hitX, 0.0, -hitZRelAxis);
      let inwardN = select(
        vec3<f32>(0.0, 0.0, 1.0),
        inwardRaw * inverseSqrt(max(hitLen2, 1e-12)),
        hitValid,
      );
      let farCos = max(dot(-dir, inwardN), 0.03);
      let farLit = max(max(dot(inwardN, sunDir), 0.0) * 0.85 + 0.25, 0.15) * max(skyLight, 0.32);
      let tau2 = min(verticalTau / farCos, 16.0);
      let farAtm = skyFarAtmosphere(tau2, tint, starCol, farLit);
      let litArch = surfAlbedo * starCol * farLit * 1.15;
      beyond = (litArch * farAtm.transmittance + farAtm.inScatter) * archBright;
    } else if (abs(dir.y) > 1e-6 && wallH > 0.0) {
      let side = select(-halfW, halfW, dir.y > 0.0);
      let sw = (side - uOverR) / dir.y;
      if (sw > 0.0005 && sw < s) {
        let wx = sw * dir.x;
        let wz = sw * dir.z - (1.0 - eps);
        let altOverR = 1.0 - sqrt(wx * wx + wz * wz);
        if (altOverR >= 0.0 && altOverR <= wallH) {
          let wallLit = (0.3 + 0.55 * max(skyLight, 0.1));
          beyond = vec3<f32>(0.30, 0.29, 0.32) * starCol * wallLit;
        }
      }
    }
  }
  return beyond;
}

fn sanitizeProbeRgb(rgb: vec3<f32>) -> vec3<f32> {
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(65504.0));
  return select(
    select(vec3<f32>(0.0), vec3<f32>(65504.0), rgb > vec3<f32>(65504.0)),
    rgb,
    ok,
  );
}

@compute @workgroup_size(8, 8, 1)
fn csBakeProbe(@builtin(global_invocation_id) gid: vec3<u32>) {
  let texDims = textureDimensions(dstMip);
  let size = min(u32(max(pp.tintSize.w, 0.0)), min(texDims.x, texDims.y));
  if (size == 0u || gid.x >= size || gid.y >= size) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / f32(size);
  let dir = octDecode(uv);
  let sunLen = max(length(pp.sunDir.xyz), 1e-6);
  let sunDir = pp.sunDir.xyz / sunLen;
  let starCol = pp.sunColor.rgb;
  let tint = pp.tintSize.rgb;
  let verticalTau = pp.atmos.x;
  let skyLight = pp.atmos.z;
  let warmth = pp.atmos.w;
  let sunCos = dot(dir, sunDir);

  let upMix = smoothstep(-0.08, 0.03, dir.z);
  var skyCol = vec3<f32>(0.0);
  if (upMix > 0.0) {
    var skyInScatter: vec3<f32>;
    var skyTrans: vec3<f32>;
    if (pp.reserved.x > 0.5) {
      let sv = hifiSampleSkyView(srcMip, probeSampler, vec3<f32>(dir.x, dir.y, max(dir.z, 0.002)));
      skyInScatter = sv.rgb;
      skyTrans = vec3<f32>(clamp(sv.a, 0.0, 1.0));
    } else {
      let elev = max(dir.z, 0.012);
      let airmass = min(1.0 / elev, 48.0);
      let nearAtm = skyNearAtmosphere(verticalTau * airmass, tint, starCol, skyLight, warmth, sunCos);
      skyInScatter = nearAtm.inScatter;
      skyTrans = vec3<f32>(nearAtm.transmittance);
    }
    let beyond = evalBeyondSky(dir, sunDir, starCol, tint);
    skyCol = skyInScatter + skyTrans * beyond;
  }

  // Lower hemisphere blends smoothly into ground-bounced skylight so rough water waves stay grounded.
  var groundCol = vec3<f32>(0.0);
  if (upMix < 1.0) {
    var horizonInScatter: vec3<f32>;
    if (pp.reserved.x > 0.5) {
      let hLen = max(length(dir.xy), 1e-5);
      let hDir = vec3<f32>(dir.x / hLen, dir.y / hLen, 0.004);
      horizonInScatter = hifiSampleSkyView(srcMip, probeSampler, normalize(hDir)).rgb;
    } else {
      horizonInScatter = skyNearAtmosphere(verticalTau * 24.0, tint, starCol, skyLight, warmth, sunCos).inScatter;
    }
    groundCol = pp.groundSeed.rgb * starCol * (max(skyLight, 0.04) * 0.55)
      + horizonInScatter * 0.25;
  }
  let outCol = sanitizeProbeRgb(mix(groundCol, skyCol, upMix));
  textureStore(dstMip, vec2<i32>(gid.xy), vec4<f32>(outCol, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn csPrefilterProbe(@builtin(global_invocation_id) gid: vec3<u32>) {
  let texDims = textureDimensions(dstMip);
  let dstSize = min(u32(max(pp.mipInfo.x, 0.0)), min(texDims.x, texDims.y));
  if (dstSize == 0u || gid.x >= dstSize || gid.y >= dstSize) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / f32(dstSize);
  let r = pp.mipInfo.z;
  let c0 = textureSampleLevel(srcMip, probeSampler, uv, 0.0).rgb * 4.0;
  let c1 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(-r, 0.0)), 0.0).rgb * 2.0;
  let c2 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(r, 0.0)), 0.0).rgb * 2.0;
  let c3 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(0.0, -r)), 0.0).rgb * 2.0;
  let c4 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(0.0, r)), 0.0).rgb * 2.0;
  let c5 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(-r, -r)), 0.0).rgb;
  let c6 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(r, -r)), 0.0).rgb;
  let c7 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(-r, r)), 0.0).rgb;
  let c8 = textureSampleLevel(srcMip, probeSampler, octWrapUv(uv + vec2<f32>(r, r)), 0.0).rgb;
  let blurred = sanitizeProbeRgb((c0 + c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8) * (1.0 / 16.0));
  textureStore(dstMip, vec2<i32>(gid.xy), vec4<f32>(blurred, 1.0));
}
