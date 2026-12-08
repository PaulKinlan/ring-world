// Shared WGSL: frame uniforms, noise, terrain function, atmosphere, ring geometry, clouds.
// Every pass includes this, so the sky, the haze over terrain and the light on the ground
// all come from one model of the air and the star.

export const FRAME_FLOATS = 104;

export const COMMON = /* wgsl */ `
struct Frame {
  camPos: vec4f,      // xyz camera position (m), w time (s)
  camRight: vec4f,    // xyz, w tan(half fov x)
  camUp: vec4f,       // xyz, w tan(half fov y)
  camFwd: vec4f,      // xyz, w frame index
  viewProj: mat4x4f,
  shadow0: mat4x4f,
  shadow1: mat4x4f,
  sunDir: vec4f,      // xyz towards the star, w illuminance
  sunTint: vec4f,     // rgb star colour, w angular radius (rad)
  atmo: vec4f,        // x rayleigh scale, y mie scale, z mie g, w ground haze scale
  clouds: vec4f,      // x coverage, y density, z base (m), w top (m)
  ring: vec4f,        // R, W, rim wall height, atmosphere top
  maps: vec4f,        // near map centre xz, far map centre xz
  mapsExt: vec4f,     // near half extent, far half extent, water level, exposure
  res: vec4f,         // width, height, 1/width, 1/height
  jitter: vec4f,      // xy subpixel jitter (ndc), z quality 0..2, w wind time
  grid: vec4f,        // terrain grid centre xz, grass centre xz
};

const PI = 3.14159265;

// ---------- hashing and noise ----------
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn h2(i: vec2i) -> f32 {
  return f32(pcg(bitcast<u32>(i.x) ^ pcg(bitcast<u32>(i.y) + 0x9e3779b9u))) * (1.0 / 4294967296.0);
}
fn h3(i: vec3i) -> f32 {
  return f32(pcg(bitcast<u32>(i.x) ^ pcg(bitcast<u32>(i.y) ^ pcg(bitcast<u32>(i.z) + 1013904223u)))) * (1.0 / 4294967296.0);
}
fn hash22(p: vec2f) -> vec2f {
  let i = vec2i(floor(p));
  return vec2f(h2(i), h2(i + vec2i(7919, 104729)));
}

// value noise with analytic derivatives, value in [-1, 1]
fn noised(x: vec2f) -> vec3f {
  let fi = floor(x);
  let i = vec2i(fi);
  let f = x - fi;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let a = h2(i);
  let b = h2(i + vec2i(1, 0));
  let c = h2(i + vec2i(0, 1));
  let d = h2(i + vec2i(1, 1));
  let k1 = b - a; let k2 = c - a; let k4 = a - b - c + d;
  return vec3f(-1.0 + 2.0 * (a + k1 * u.x + k2 * u.y + k4 * u.x * u.y),
               2.0 * du * vec2f(k1 + k4 * u.y, k2 + k4 * u.x));
}

fn noise3(x: vec3f) -> f32 {
  let fi = floor(x);
  let i = vec3i(fi);
  let f = x - fi;
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(h3(i), h3(i + vec3i(1, 0, 0)), u.x), mix(h3(i + vec3i(0, 1, 0)), h3(i + vec3i(1, 1, 0)), u.x), u.y);
  let b = mix(mix(h3(i + vec3i(0, 0, 1)), h3(i + vec3i(1, 0, 1)), u.x), mix(h3(i + vec3i(0, 1, 1)), h3(i + vec3i(1, 1, 1)), u.x), u.y);
  return mix(a, b, u.z);
}

const M2 = mat2x2f(0.8, -0.6, 0.6, 0.8);

fn fbm2(p: vec2f, oct: i32) -> f32 {
  var a = 0.0; var b = 0.5; var q = p;
  for (var i = 0; i < oct; i++) { a += b * noised(q).x; b *= 0.5; q = M2 * q * 2.03; }
  return a;
}

fn fbm3(p: vec3f, oct: i32) -> f32 {
  var a = 0.0; var b = 0.5; var q = p;
  for (var i = 0; i < oct; i++) { a += b * noise3(q); b *= 0.5; q = q * 2.02 + vec3f(17.1, 3.7, 9.3); }
  return a;
}

// Interleaved gradient noise for dithering ray marches.
fn ign(p: vec2f, frame: f32) -> f32 {
  let q = p + frame * 5.588238;
  return fract(52.9829189 * fract(0.06711056 * q.x + 0.00583715 * q.y));
}

// ---------- terrain ----------
// The world function. The maps are this function baked at two resolutions; beyond the
// far map the vertex shader calls it directly with fewer octaves.
fn terrainFn(p: vec2f, octaves: i32) -> f32 {
  let q0 = p / 7000.0;
  let warp = vec2f(fbm2(q0 * 0.5 + vec2f(1.7, 9.2), 4), fbm2(q0 * 0.5 + vec2f(8.3, 2.8), 4));
  let q = q0 + warp * 0.9;
  var a = 0.0; var b = 1.0; var d = vec2f(0.0); var x = q;
  for (var i = 0; i < octaves; i++) {
    let n = noised(x);
    d += n.yz;
    a += b * n.x / (1.0 + dot(d, d));
    b *= 0.5; x = M2 * x * 2.0;
  }
  let range = smoothstep(-0.2, 0.5, fbm2(p / 26000.0 + vec2f(4.0, -3.0), 3));
  let r = 1.0 - abs(noised(q * 0.6 + vec2f(5.0, 1.0)).x);
  var h = a * 380.0 + range * (a * 0.5 + 0.55) * 2600.0 + r * r * range * 750.0;
  h += fbm2(p / 40000.0, 2) * 500.0 - 60.0;
  return h;
}

// Small detail added on top of the maps near the camera: value and slope, metres.
fn detailH(p: vec2f) -> vec3f {
  var a = vec3f(0.0); var amp = 0.55; var s = 1.0 / 7.0; var x = p * s;
  for (var i = 0; i < 4; i++) {
    let n = noised(x);
    a += amp * vec3f(n.x, n.yz * s);
    amp *= 0.42; s *= 2.1; x = x * 2.1 + vec2f(17.3, 9.1);
  }
  return a;
}

// Forest density, shared by tree scattering and the ground colour seen from far away.
fn forestMask(p: vec2f, h: f32, slope: f32, water: f32) -> f32 {
  let n = fbm2(p / 900.0 + vec2f(3.3, 7.7), 4) + 0.35 * fbm2(p / 160.0, 2);
  var f = smoothstep(-0.05, 0.25, n);
  f *= 1.0 - smoothstep(0.22, 0.34, slope);
  f *= smoothstep(water + 2.0, water + 8.0, h);
  f *= 1.0 - smoothstep(900.0, 1300.0, h);
  return f;
}

// ---------- ring geometry ----------
// Local frame: y up (towards the ring's axis), z spinward, x across the ring.
// The floor under the camera is y = 0 locally; the ring centre is at (., R, 0).
struct RingHit { t: f32, kind: i32, p: vec3f };  // kind 0 space, 1 floor, 2 rim wall

fn ringHit(o: vec3f, d: vec3f) -> RingHit {
  let R = F.ring.x; let hw = F.ring.y * 0.5; let wallH = F.ring.z;
  var res = RingHit(1e30, 0, vec3f(0.0));
  // floor: (o.y + t d.y - R)^2 + (o.z + t d.z)^2 = R^2, with o.z = 0 locally
  let cy = o.y;
  let a = d.y * d.y + d.z * d.z;
  let b = 2.0 * d.y * (cy - R);
  let c = cy * cy - 2.0 * R * cy;
  let disc = b * b - 4.0 * a * c;
  if (a > 1e-12 && disc >= 0.0) {
    let sq = sqrt(disc);
    let q = -0.5 * (b + select(-sq, sq, b >= 0.0));
    let t1 = q / a; let t2 = c / q;
    var t = 1e30;
    if (t1 > 0.0) { t = t1; }
    if (t2 > 0.0 && t2 < t) { t = t2; }
    let x = o.x + d.x * t;
    if (t < 1e29 && abs(x) < hw) { res = RingHit(t, 1, o + d * t); }
  }
  // rim walls at x = +-hw, an annulus between radius R - wallH and R
  if (abs(d.x) > 1e-9) {
    let side = sign(d.x);
    let tw = (side * hw - o.x) / d.x;
    if (tw > 0.0 && tw < res.t) {
      let p = o + d * tw;
      let rr = length(vec2f(p.y - R, p.z));
      if (rr > R - wallH && rr < R) { res = RingHit(tw, 2, p); }
    }
  }
  return res;
}

// ---------- atmosphere: a flat slab of air over the floor ----------
const RAY_B = vec3f(5.802e-6, 13.558e-6, 33.1e-6);
const MIE_S = 3.996e-6;
const MIE_E = 4.44e-6;
const OZONE = vec3f(0.650e-6, 1.881e-6, 0.085e-6);
const HR = 8000.0;
const HM = 1200.0;

fn phaseR(mu: f32) -> f32 { return 3.0 / (16.0 * PI) * (1.0 + mu * mu); }
fn phaseM(mu: f32, g: f32) -> f32 {
  let g2 = g * g;
  return 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
}
fn hg(mu: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
}

// ozone fraction of the column that lies above height y (layer centred at 25 km)
fn ozoneAbove(y: f32) -> f32 { return 1.0 - smoothstep(10000.0, 40000.0, y); }

// Optical depth from height y to the top of the slab, along the sun direction.
fn sunOpticalDepth(y: f32) -> vec3f {
  let mu = max(F.sunDir.y, 0.035);
  let yy = max(y, 0.0);
  let r = F.atmo.x * RAY_B * HR * exp(-yy / HR);
  let m = F.atmo.y * MIE_E * HM * exp(-yy / HM) * vec3f(1.0);
  let o = OZONE * 15000.0 * ozoneAbove(yy);
  return (r + m + o) / mu;
}
fn sunRadianceAt(y: f32) -> vec3f {
  return F.sunTint.rgb * F.sunDir.w * exp(-sunOpticalDepth(y));
}

struct Atm { L: vec3f, T: vec3f };

// Multiple scattering, approximated as an isotropic glow proportional to how lit the air is.
fn msTerm(y: f32) -> vec3f {
  let sunT = exp(-sunOpticalDepth(y));
  // Isotropic radiance from light that has scattered more than once (Hillaire's term, folded to a constant).
  return F.sunTint.rgb * F.sunDir.w * sunT * vec3f(0.30, 0.36, 0.46) / (4.0 * PI) * smoothstep(-0.1, 0.15, F.sunDir.y);
}

fn atmosphere(o: vec3f, d: vec3f, tMaxIn: f32, steps: i32, jit: f32) -> Atm {
  var tMax = tMaxIn;
  let top = F.ring.w;
  if (d.y > 1e-6) { tMax = min(tMax, max((top - o.y) / d.y, 0.0)); }
  tMax = min(tMax, 600000.0);
  var L = vec3f(0.0); var T = vec3f(1.0);
  if (tMax <= 0.0) { return Atm(L, T); }
  let mu = dot(d, F.sunDir.xyz);
  let pr = phaseR(mu); let pm = phaseM(mu, F.atmo.z);
  var tPrev = 0.0;
  let n = f32(steps);
  for (var i = 0; i < steps; i++) {
    let f = (f32(i) + jit) / n;
    let fNext = (f32(i) + 1.0) / n;
    let tS = tMax * f * f;
    let tN = tMax * fNext * fNext;
    let dt = tN - tPrev;
    tPrev = tN;
    let y = max(o.y + d.y * tS, 0.0);
    let haze = 1.0 + F.atmo.w * exp(-y / 600.0);
    let rd = F.atmo.x * exp(-y / HR);
    let md = F.atmo.y * exp(-y / HM) * haze;
    let od = 1.0 - smoothstep(5000.0, 25000.0, abs(y - 25000.0)) ;
    let ext = rd * RAY_B + vec3f(md * MIE_E) + od * OZONE;
    let sunL = sunRadianceAt(y);
    let scat = (rd * RAY_B * pr + vec3f(md * MIE_S * pm)) * sunL + (rd * RAY_B + vec3f(md * MIE_S)) * msTerm(y);
    let segT = exp(-ext * dt);
    L += T * scat * (vec3f(1.0) - segT) / max(ext, vec3f(1e-12));
    T *= segT;
  }
  return Atm(L, T);
}

// ---------- the arch: the far side of the ring, seen from below ----------
fn archAlbedo(p: vec3f) -> vec4f {
  let R = F.ring.x;
  let ang = atan2(p.z, R - p.y);
  let s = ang * R;
  let uv = vec2f(s, p.x) / 1.2e6;
  let land = fbm2(uv * 1.0 + vec2f(3.0, 1.0), 4) + 0.1;
  let ocean = vec3f(0.01, 0.03, 0.07);
  let prov = fbm2(uv * 3.0 + vec2f(7.0, 2.0), 3);
  var landC = mix(vec3f(0.28, 0.12, 0.07), vec3f(0.22, 0.24, 0.10), smoothstep(-0.3, 0.3, prov));
  landC = mix(landC, vec3f(0.42, 0.33, 0.20), smoothstep(0.25, 0.5, prov));
  var col = mix(ocean, landC, smoothstep(-0.02, 0.04, land));
  let cl = fbm2(vec2f(uv.x * 2.5, uv.y * 7.0) + vec2f(F.camPos.w * 0.0005, 0.0), 4);
  let cloud = smoothstep(0.12, 0.45, cl);
  col = mix(col, vec3f(0.75), cloud * 0.7);
  return vec4f(col, cloud);
}

fn starfield(d: vec3f) -> vec3f {
  let q = d * 700.0;
  let c = floor(q);
  let r = h3(vec3i(c));
  let b = smoothstep(0.9985, 1.0, r);
  return vec3f(b) * mix(vec3f(1.0, 0.8, 0.6), vec3f(0.7, 0.8, 1.0), h3(vec3i(c) + vec3i(3, 1, 2))) * 0.02;
}

// Radiance arriving from beyond the local air (arch, rim walls, star, space).
fn beyondRadiance(o: vec3f, d: vec3f, hit: RingHit) -> vec3f {
  let R = F.ring.x;
  let sun = F.sunDir.xyz;
  let sunE = F.sunTint.rgb * F.sunDir.w;
  var c = vec3f(0.0);
  if (hit.kind == 1) {
    let n = normalize(vec3f(0.0, R - hit.p.y, -hit.p.z));
    let a = archAlbedo(hit.p);
    let ndl = max(dot(n, sun), 0.0);
    let cosV = max(dot(n, -d), 0.02);
    // the arch's own air: thicker when seen edge on
    let airDepth = 1.0 - exp(-0.35 / cosV);
    let air = vec3f(0.10, 0.25, 0.75) * 0.05 * airDepth;
    let lit = smoothstep(-0.02, 0.05, dot(n, sun));
    // art dial: the arch is a sunlit landscape and physically outshines low-sun ground;
    // it is held back so its land and sea stay readable (decision 0011, plausible then beautiful)
    c = (a.rgb / PI * ndl * (1.0 - airDepth * 0.6) + air * lit) * sunE * 0.8;
  } else if (hit.kind == 2) {
    let n = vec3f(-sign(hit.p.x), 0.0, 0.0);
    let rr = length(vec2f(hit.p.y - R, hit.p.z));
    let up = (R - rr) / F.ring.z;
    let streak = 0.85 + 0.15 * noised(vec2f(hit.p.z / 4.0e5, up * 3.0)).x;
    let alb = vec3f(0.42, 0.40, 0.45) * streak;
    c = alb / PI * (max(dot(n, sun), 0.0) + 0.05) * sunE;
  } else {
    c = starfield(d);
  }
  // the star itself
  let cosS = dot(d, sun);
  let ang = acos(clamp(cosS, -1.0, 1.0));
  let rad = F.sunTint.w;
  if (ang < rad) {
    let r = ang / rad;
    let limb = 1.0 - 0.6 * (1.0 - sqrt(max(1.0 - r * r, 0.0)));
    c += sunE * limb / (PI * rad * rad);
  }
  return c;
}

// ---------- clouds ----------
fn cloudCoverage(xz: vec2f) -> f32 {
  let w = xz + vec2f(F.jitter.w * 6.0, F.jitter.w * 2.0);
  let n = fbm2(w / 14000.0 + vec2f(2.0, 5.0), 4) * 0.7 + fbm2(w / 3500.0, 3) * 0.3;
  return clamp(F.clouds.x + n * 0.7, 0.0, 1.0);
}

fn remap(v: f32, a: f32, b: f32, c: f32, d: f32) -> f32 {
  return c + (v - a) / (b - a) * (d - c);
}

fn cloudDensity(p: vec3f, detail: bool) -> f32 {
  let base = F.clouds.z; let top = F.clouds.w;
  let hf = (p.y - base) / (top - base);
  if (hf < 0.0 || hf > 1.0) { return 0.0; }
  let cov = cloudCoverage(p.xz);
  if (cov < 0.01) { return 0.0; }
  let wind = vec3f(F.jitter.w * 10.0, 0.0, F.jitter.w * 3.0);
  let q = (p + wind) / 2200.0;
  let shape = clamp((fbm3(q, 4) - 0.47) * 2.4 + 0.5, 0.0, 1.0);
  let grad = smoothstep(0.0, 0.12, hf) * smoothstep(1.0, 0.35, hf * (0.6 + 0.4 * cov));
  var dens = remap(shape * grad, 1.0 - cov * 0.9, 1.0, 0.0, 1.0);
  if (dens <= 0.0) { return 0.0; }
  if (detail) {
    let dn = fbm3((p + wind * 1.5) / 380.0, 3);
    dens = remap(dens, dn * 0.35 * (1.0 - hf * 0.5), 1.0, 0.0, 1.0);
  }
  return clamp(dens, 0.0, 1.0) * F.clouds.y;
}

// Shadow that clouds cast on a point (used by surfaces in the forward pass).
fn cloudShadow(p: vec3f) -> f32 {
  let s = F.sunDir.xyz;
  if (s.y < 0.02) { return 1.0; }
  let mid = (F.clouds.z + F.clouds.w) * 0.5;
  var od = 0.0;
  for (var i = 0; i < 3; i++) {
    let y = mix(F.clouds.z, F.clouds.w, (f32(i) + 0.5) / 3.0);
    let q = p + s * ((y - p.y) / s.y);
    od += cloudDensity(q, false);
  }
  let thick = (F.clouds.w - F.clouds.z) / 3.0;
  return mix(0.08, 1.0, exp(-od * 0.04 * thick * 0.35));
}
`;
