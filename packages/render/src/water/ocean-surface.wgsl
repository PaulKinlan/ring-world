const OCEAN_PROBE_MAX_MIP: f32 = 4.0;
const OCEAN_PI: f32 = 3.141592653589793;
const OCEAN_ALT_FADE_START_M: f32 = 1200.0;
const OCEAN_ALT_FADE_END_M: f32 = 2600.0;
fn oceanSampleProbe(probeTex: texture_2d<f32>, probeSampler: sampler, dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let l2 = dot(dir, dir);
  let d = select(vec3<f32>(0.0, 0.0, 1.0), dir * inverseSqrt(max(l2, 1e-12)), l2 > 1e-12);
  let rgb = textureSampleLevel(probeTex, probeSampler, octEncode(d), clamp(roughness, 0.0, 1.0) * OCEAN_PROBE_MAX_MIP).rgb;
  let cap = 64.0;
  return min(select(select(vec3<f32>(0.0), vec3<f32>(cap), rgb > vec3<f32>(cap)), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(cap))), vec3<f32>(cap));
}
fn oceanHash2(c: vec2<i32>, p: i32) -> f32 {
  var h = u32(((c.x % p) + p) % p) * 374761393u + u32(((c.y % p) + p) % p) * 668265263u + u32(p) * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return f32((h ^ (h >> 16u)) & 0x00ffffffu) * (1.0 / 16777216.0);
}
fn oceanPeriodicNoiseGrad(p: vec2<f32>, per: i32) -> vec2<f32> {
  let i = vec2<i32>(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let a = oceanHash2(i, per);
  let b = oceanHash2(i + vec2<i32>(1, 0), per);
  let c = oceanHash2(i + vec2<i32>(0, 1), per);
  let d = oceanHash2(i + vec2<i32>(1, 1), per);
  return vec2<f32>(du.x * ((b - a) + (a - b - c + d) * u.y), du.y * ((c - a) + (a - b - c + d) * u.x));
}
fn oceanMacroWaveNormal(su: vec2<f32>, t: f32, distM: f32, ct: f32, st: f32) -> vec3<f32> {
  let nw = vec3<f32>(-st, 0.0, ct);
  if (distM >= 18000.0) { return nw; }
  let ni = smoothstep(1000.0, 2600.0, distM);
  let f1 = ni * (1.0 - smoothstep(4500.0, 10500.0, distM));
  let f2 = ni * (1.0 - smoothstep(8500.0, 18000.0, distM));
  if (f1 + f2 <= 0.001) { return nw; }
  var g = vec2<f32>(0.0);
  if (f1 > 0.001) { g += oceanPeriodicNoiseGrad(su * (16.0 / 4096.0) + vec2<f32>(t * 0.014, -t * 0.009), 16) * (0.016 * f1); }
  if (f2 > 0.001) { g += oceanPeriodicNoiseGrad(su * (8.0 / 4096.0) + vec2<f32>(-t * 0.007, t * 0.011), 8) * (0.018 * f2); }
  let il = inverseSqrt(dot(g, g) + 1.0);
  let ln = vec3<f32>(-g.x * il, -g.y * il, il);
  return vec3<f32>(ln.x * ct - ln.z * st, ln.y, ln.x * st + ln.z * ct);
}
fn evaluateUnifiedOceanSurface(V: vec3<f32>, nw: vec3<f32>, Nw: vec3<f32>, L: vec3<f32>, sunCol: vec3<f32>, sunVis: f32, distNorm: f32, deepScatter: vec3<f32>, skyTint: vec3<f32>, hasAir: f32, hasLiveProbe: bool, probeTex: texture_2d<f32>, probeSampler: sampler) -> vec3<f32> {
  let dn = clamp(distNorm, 0.0, 1.0);
  let r = mix(0.07, 0.20, dn);
  let omv = 1.0 - clamp(dot(Nw, V), 0.001, 1.0);
  let omv2 = omv * omv;
  let rl = r * 0.16 * omv;
  let fr = clamp(0.02 + rl + (0.98 - rl) * (omv2 * omv2 * omv), 0.02, 0.96);
  var R = reflect(-V, Nw);
  let ru = dot(R, nw);
  if (ru < 0.02) {
    let lf = R + nw * (0.02 - ru);
    let l2 = dot(lf, lf);
    R = select(nw, lf * inverseSqrt(max(l2, 1e-12)), l2 > 1e-12);
  }
  let se = clamp(L.z * 2.5 + 0.12, 0.0, 1.0);
  var rc: vec3<f32>;
  var si: vec3<f32>;
  if (hasLiveProbe) {
    rc = oceanSampleProbe(probeTex, probeSampler, R, r);
    si = oceanSampleProbe(probeTex, probeSampler, nw, 0.95);
  } else {
    let night = mix(vec3<f32>(0.004, 0.006, 0.011), vec3<f32>(0.008, 0.012, 0.022), hasAir);
    rc = night;
    if (sunVis > 0.0 && hasAir > 0.0) {
      let omr = max(1.0 - clamp(dot(R, nw), 0.0, 1.0), 0.0);
      let hl = select(0.0, exp2(log2(max(omr, 1e-4)) * 2.2), omr > 1e-4);
      let sl = clamp(L.z * 2.5 + 0.18, 0.0, 1.0) * sunVis;
      let sf = clamp(dot(R, L), 0.0, 1.0);
      let sf2 = sf * sf;
      let sb = mix(mix(vec3<f32>(0.10, 0.17, 0.30), skyTint * 0.52, 0.35), mix(vec3<f32>(0.36, 0.48, 0.66), skyTint * 1.02, 0.35), hl);
      rc = mix(night, sunCol * (sb * (0.14 + 0.86 * sl) + vec3<f32>(sf2 * sf2 * sf2 * sunVis * 0.24)) * hasAir, smoothstep(0.0, 0.15, sunVis));
    }
    si = mix(vec3<f32>(0.010, 0.014, 0.022), vec3<f32>(0.16, 0.23, 0.34), se * sunVis * hasAir);
  }
  let bc = deepScatter * (sunCol * (sunVis * 1.25 * max(se, 0.14)) + si * 2.0);
  var gl = vec3<f32>(0.0);
  let ndl = max(dot(Nw, L), 0.0);
  if (ndl > 1e-4 && sunVis > 1e-4) {
    let hv = L + V;
    let h2 = dot(hv, hv);
    if (h2 > 1e-8) {
      let ndh = max(dot(Nw, hv * inverseSqrt(h2)), 0.0);
      let a = mix(0.11, 0.24, dn);
      let a2 = a * a * a * a;
      let dm = ndh * ndh * (a2 - 1.0) + 1.0;
      gl = sunCol * (min(((a2 / OCEAN_PI) / (dm * dm)) * fr * ndl * 0.42, 6.0) * sunVis);
    }
  }
  return mix(bc, rc, fr) + gl;
}
