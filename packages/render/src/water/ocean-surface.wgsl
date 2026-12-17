const OCEAN_PROBE_MAX_MIP: f32 = 4.0;
const OCEAN_PI: f32 = 3.141592653589793;
const OCEAN_ALT_FADE_START_M: f32 = 1200.0;
const OCEAN_ALT_FADE_END_M: f32 = 2600.0;

fn oceanClampFiniteRgb(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  let clean = select(
    select(vec3<f32>(0.0), vec3<f32>(cap), rgb > vec3<f32>(cap)),
    rgb,
    (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(cap)),
  );
  return min(clean, vec3<f32>(cap));
}

fn oceanSampleProbe(
  probeTex: texture_2d<f32>,
  probeSampler: sampler,
  dir: vec3<f32>,
  roughness: f32,
) -> vec3<f32> {
  let len2 = dot(dir, dir);
  let nDir = select(vec3<f32>(0.0, 0.0, 1.0), dir * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12);
  let uv = octEncode(nDir);
  let lod = clamp(roughness, 0.0, 1.0) * OCEAN_PROBE_MAX_MIP;
  return oceanClampFiniteRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb, 64.0);
}

fn oceanAnalyticSkyFallback(
  R: vec3<f32>,
  nw: vec3<f32>,
  L: vec3<f32>,
  sunCol: vec3<f32>,
  sunVis: f32,
  skyTint: vec3<f32>,
  hasAir: f32,
) -> vec3<f32> {
  let skyReflNight = mix(vec3<f32>(0.004, 0.006, 0.011), vec3<f32>(0.008, 0.012, 0.022), hasAir);
  if (sunVis <= 0.0 || hasAir <= 0.0) {
    return skyReflNight;
  }
  let omr = max(1.0 - clamp(dot(R, nw), 0.0, 1.0), 0.0);
  let horizonLift = select(0.0, exp2(log2(max(omr, 1e-4)) * 2.2), omr > 1e-4);
  let skyLight = clamp(L.z * 2.5 + 0.18, 0.0, 1.0) * sunVis;
  let sf = clamp(dot(R, L), 0.0, 1.0);
  let sf2 = sf * sf;
  let sunFwd = (sf2 * sf2 * sf2) * sunVis;
  let skyBase = mix(
    mix(vec3<f32>(0.10, 0.17, 0.30), skyTint * 0.52, 0.35),
    mix(vec3<f32>(0.36, 0.48, 0.66), skyTint * 1.02, 0.35),
    horizonLift,
  );
  let skyReflDay = sunCol * (skyBase * (0.14 + 0.86 * skyLight) + vec3<f32>(sunFwd * 0.24)) * hasAir;
  return mix(skyReflNight, skyReflDay, smoothstep(0.0, 0.15, sunVis));
}

fn oceanHash2(cell: vec2<i32>, period: i32) -> f32 {
  let wx = u32(((cell.x % period) + period) % period);
  let wy = u32(((cell.y % period) + period) % period);
  var h = wx * 374761393u + wy * 668265263u + u32(period) * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return f32((h ^ (h >> 16u)) & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn oceanPeriodicNoiseGrad(p: vec2<f32>, period: i32) -> vec2<f32> {
  let i = vec2<i32>(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let a = oceanHash2(i, period);
  let b = oceanHash2(i + vec2<i32>(1, 0), period);
  let c = oceanHash2(i + vec2<i32>(0, 1), period);
  let d = oceanHash2(i + vec2<i32>(1, 1), period);
  return vec2<f32>(du.x * ((b - a) + (a - b - c + d) * u.y), du.y * ((c - a) + (a - b - c + d) * u.x));
}

fn oceanMacroWaveNormal(
  worldSU: vec2<f32>,
  timeS: f32,
  distM: f32,
  cosTheta: f32,
  sinTheta: f32,
) -> vec3<f32> {
  let nw = vec3<f32>(-sinTheta, 0.0, cosTheta);
  if (distM >= 18000.0) {
    return nw;
  }
  let nearIn = smoothstep(1000.0, 2600.0, distM);
  let f1 = nearIn * (1.0 - smoothstep(4500.0, 10500.0, distM));
  let f2 = nearIn * (1.0 - smoothstep(8500.0, 18000.0, distM));
  if (f1 + f2 <= 0.001) {
    return nw;
  }
  var grad = vec2<f32>(0.0);
  if (f1 > 0.001) {
    grad += oceanPeriodicNoiseGrad(worldSU * (16.0 / 4096.0) + vec2<f32>(timeS * 0.014, -timeS * 0.009), 16) * (0.016 * f1);
  }
  if (f2 > 0.001) {
    grad += oceanPeriodicNoiseGrad(worldSU * (8.0 / 4096.0) + vec2<f32>(-timeS * 0.007, timeS * 0.011), 8) * (0.018 * f2);
  }
  let invLen = inverseSqrt(dot(grad, grad) + 1.0);
  let localN = vec3<f32>(-grad.x * invLen, -grad.y * invLen, invLen);
  return vec3<f32>(localN.x * cosTheta - localN.z * sinTheta, localN.y, localN.x * sinTheta + localN.z * cosTheta);
}

fn evaluateUnifiedOceanSurface(
  V: vec3<f32>,
  nw: vec3<f32>,
  Nwave: vec3<f32>,
  L: vec3<f32>,
  sunCol: vec3<f32>,
  sunVis: f32,
  distNorm: f32,
  deepScatter: vec3<f32>,
  skyTint: vec3<f32>,
  hasAir: f32,
  hasLiveProbe: bool,
  probeTex: texture_2d<f32>,
  probeSampler: sampler,
) -> vec3<f32> {
  let dn = clamp(distNorm, 0.0, 1.0);
  let oceanRough = mix(0.07, 0.20, dn);
  let omv = 1.0 - clamp(dot(Nwave, V), 0.001, 1.0);
  let omv2 = omv * omv;
  let roughLift = oceanRough * 0.16 * omv;
  let fresnel = clamp(0.02 + roughLift + (0.98 - roughLift) * (omv2 * omv2 * omv), 0.02, 0.96);

  var R = reflect(-V, Nwave);
  let rDotUp = dot(R, nw);
  if (rDotUp < 0.02) {
    let lifted = R + nw * (0.02 - rDotUp);
    let rLen2 = dot(lifted, lifted);
    R = select(nw, lifted * inverseSqrt(max(rLen2, 1e-12)), rLen2 > 1e-12);
  }

  var reflCol: vec3<f32>;
  var skyIrrad: vec3<f32>;
  if (hasLiveProbe) {
    reflCol = oceanSampleProbe(probeTex, probeSampler, R, oceanRough);
    skyIrrad = oceanSampleProbe(probeTex, probeSampler, nw, 0.95);
  } else {
    reflCol = oceanAnalyticSkyFallback(R, nw, L, sunCol, sunVis, skyTint, hasAir);
    let skyDay = clamp(L.z * 2.5 + 0.12, 0.0, 1.0) * sunVis * hasAir;
    skyIrrad = mix(vec3<f32>(0.010, 0.014, 0.022), vec3<f32>(0.16, 0.23, 0.34), skyDay);
  }

  let sunElev = clamp(L.z * 2.5 + 0.12, 0.0, 1.0);
  let bodyCol = deepScatter * (sunCol * (sunVis * 1.25 * max(sunElev, 0.14)) + skyIrrad * 2.0);

  var glint = vec3<f32>(0.0);
  let ndotl = max(dot(Nwave, L), 0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    let hv = L + V;
    let hv2 = dot(hv, hv);
    if (hv2 > 1e-8) {
      let ndoth = max(dot(Nwave, hv * inverseSqrt(hv2)), 0.0);
      let a = mix(0.11, 0.24, dn);
      let a2 = a * a * a * a;
      let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
      let ggxD = (a2 / OCEAN_PI) / (denom * denom);
      glint = sunCol * (min(ggxD * fresnel * ndotl * 0.42, 6.0) * sunVis);
    }
  }
  return mix(bodyCol, reflCol, fresnel) + glint;
}
