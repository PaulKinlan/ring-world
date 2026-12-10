// Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift
// (`?flags=galactic-rift`, unused order 382 = PASS_ORDER.clouds + 72).
// Dual habitat support: Open rings AND O'Neill Option B 60-deg glass window strips
// (analytic O(1) cylinder-barrel mask emitting exact 0 on land strips & end-caps BEFORE reading depthTex).
// Oriented screen-space galactic-band & open-ring horizon quad, optional HW Early-Z open-sky depth
// gate (`GR_HW_DEPTH`), VS ray/dims/trig hoisting, trig-free core longitude differential, exp2(),
// `shader-f16` + `f32`, zero `pow`, zero derivatives, and strictly `lo < hi` in `smoothstep`.

override GR_HW_DEPTH: bool = false;

struct GalacticRiftUniforms {
  camFwd:   vec4<f32>, // xyz = forward, w = tanHalfY
  camRight: vec4<f32>, // xyz = right,   w = tanHalfX
  camUp:    vec4<f32>, // xyz = up,      w = isOptionB (1.0 or 0.0)
  galFwd:   vec4<f32>, // xyz = galactic ascending node, w = bandPairs
  galRight: vec4<f32>, // xyz = galactic tilted spine,   w = strength
  galPole:  vec4<f32>, // xyz = galactic north pole,     w = atmoClarity
  cyl0:     vec4<f32>, // x = rc, y = cCyl, z = u0OverR, w = halfWOverR
  cyl1:     vec4<f32>, // x = camSNorm, y = density, z = seedPhase, w = maxHdr
  extra:    vec4<f32>, // x = animPhase, y = invWidth, z = invHeight, w = reserved
  pad:      vec4<f32>, // reserved
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gr: GalacticRiftUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

const GR_INV_TWO_PI: f32 = 0.15915494309189535;
const GR_LOG2E: f32 = 1.4426950408889634;
const GR_COS_CORE: f32 = 0.7960837985490559; // cos(0.65)
const GR_SIN_CORE: f32 = 0.6051864057360395; // sin(0.65)

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawRay: vec3<f32>,
  @location(1) @interpolate(flat) dimsMax: vec2<i32>,
  @location(2) @interpolate(flat) vsConst: vec4<f32>, // x: extHi, y: validDims
  @location(3) @interpolate(flat) seedTrig: vec4<f32>, // cos(sp), sin(sp), cos(0.6*sp), sin(0.6*sp)
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  let strength = gr.galRight.w;
  let dims = vec2<i32>(textureDimensions(depthTex));
  if (!(strength > 0.0 && strength < 1e6) || dims.x <= 0 || dims.y <= 0) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let tx = gr.camRight.w;
  let ty = gr.camFwd.w;
  let rxVec = gr.camRight.xyz * tx;
  let uyVec = gr.camUp.xyz * ty;
  let fwd = gr.camFwd.xyz;

  // Conservative screen-ray length bound across NDC [-1, 1]^2 (exact for orthonormal & skewed bases).
  let maxRayLen = sqrt(
    dot(fwd, fwd) +
    dot(rxVec, rxVec) +
    dot(uyVec, uyVec) +
    2.0 * (abs(dot(fwd, rxVec)) + abs(dot(fwd, uyVec)) + abs(dot(rxVec, uyVec)))
  );
  let bound = 0.3405 * maxRayLen;
  let p0 = dot(fwd, gr.galPole.xyz);
  let px = dot(rxVec, gr.galPole.xyz);
  let py = dot(uyVec, gr.galPole.xyz);
  let gLen = sqrt(px * px + py * py);

  var p: vec2<f32>;
  if (gLen > 1e-5) {
    let n = vec2<f32>(px, py) / gLen;
    let t = vec2<f32>(-n.y, n.x);
    let wLim = abs(n.x) + abs(n.y);
    let wLo = max(-wLim, (-bound - p0) / gLen);
    let wHi = min(wLim, (bound - p0) / gLen);
    if (wLo >= wHi) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      return out;
    }
    var sLo = -(abs(t.x) + abs(t.y));
    var sHi = abs(t.x) + abs(t.y);
    // For open rings (!isOptionB), clip tangent span against horizon ray.z >= -0.0205 * maxRayLen.
    if (gr.camUp.w <= 0.5) {
      let ptz = t.x * rxVec.z + t.y * uyVec.z;
      let pnz = n.x * rxVec.z + n.y * uyVec.z;
      let rhs = -0.0205 * maxRayLen - fwd.z - max(wLo * pnz, wHi * pnz);
      if (abs(ptz) > 1e-5) {
        if (ptz > 0.0) {
          sLo = max(sLo, rhs / ptz);
        } else {
          sHi = min(sHi, rhs / ptz);
        }
        if (sLo >= sHi) {
          out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
          return out;
        }
      } else if (rhs - abs(ptz) * max(abs(sLo), abs(sHi)) > 0.0) {
        out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        return out;
      }
    }
    var uv = vec2<f32>(-1.0, -1.0);
    if (vid == 1u || vid == 2u || vid == 4u) {
      uv.x = 1.0;
    }
    if (vid == 2u || vid == 4u || vid == 5u) {
      uv.y = 1.0;
    }
    p = t * mix(sLo, sHi, uv.x * 0.5 + 0.5) + n * mix(wLo, wHi, uv.y * 0.5 + 0.5);
  } else {
    if (abs(p0) > bound || vid >= 3u) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      return out;
    }
    p = vec2<f32>(select(-1.0, 3.0, vid == 1u), select(-1.0, 3.0, vid == 2u));
  }

  let validDims = select(0.0, 1.0, dims.x > 0 && dims.y > 0);
  out.dimsMax = max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0));
  out.pos = vec4<f32>(p, select(0.0, 1e-6, GR_HW_DEPTH), 1.0);
  out.rawRay = fwd + rxVec * p.x + uyVec * p.y;
  let sp = gr.cyl1.z;
  out.vsConst = vec4<f32>(0.03 + 0.14 * clamp(gr.cyl1.y, 0.0, 1.5), validDims, 0.0, 0.0);
  out.seedTrig = vec4<f32>(cos(sp), sin(sp), cos(sp * 0.6), sin(sp * 0.6));
  return out;
}

fn grHash2(p: vec2<f32>) -> gr_f {
  let h = dot(p, vec2<f32>(127.1, 311.7));
  return gr_f(fract(sin(h) * 43758.5453123));
}

fn grValueNoise(p: vec2<f32>) -> gr_f {
  let i = floor(p);
  let f = gr_vec2(p - i);
  let u = f * f * (gr_f(3.0) - gr_f(2.0) * f);
  let a = grHash2(i);
  let b = grHash2(i + vec2<f32>(1.0, 0.0));
  let c = grHash2(i + vec2<f32>(0.0, 1.0));
  let d = grHash2(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn grFbm(p: vec2<f32>) -> gr_f {
  let n0 = grValueNoise(p);
  let n1 = grValueNoise(p * 2.07 + vec2<f32>(17.3, -9.1));
  let n2 = grValueNoise(p * 4.19 + vec2<f32>(-11.7, 23.4));
  return n0 * gr_f(0.54) + n1 * gr_f(0.30) + n2 * gr_f(0.16);
}

fn grWindowMask(sNorm: f32, bandPairs: f32) -> f32 {
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.515, 0.565, ph) * (1.0 - smoothstep(0.935, 0.985, ph));
}

// Analytic O(1) Option B cylinder-barrel window mask: returns 0.0 on end-caps and land strips.
fn grOptionBWindowFactor(dir: vec3<f32>) -> f32 {
  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-10) {
    return 0.0;
  }
  let rc = gr.cyl0.x;
  let cCyl = gr.cyl0.y;
  let u0OverR = gr.cyl0.z;
  let halfWOverR = gr.cyl0.w;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (disc < 0.0) {
    return 0.0;
  }
  let t = (b + sqrt(disc)) / a;
  if (t <= 0.0) {
    return 0.0;
  }
  // If ray reaches the end-cap plane before the barrel wall, it hits an opaque end-cap -> exact 0.
  let uHitOverR = u0OverR + t * dir.y;
  if (abs(uHitOverR) > halfWOverR) {
    return 0.0;
  }
  let qx = t * dir.x;
  let qz = t * dir.z - rc;
  let phi = atan2(qx, -qz);
  let sNorm = fract(gr.cyl1.x + phi * GR_INV_TWO_PI);
  return grWindowMask(sNorm, gr.galFwd.w);
}

fn clampGalacticRiftHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.24, clamp(maxHdr, 0.05, 4.0), maxHdr > 0.0 && maxHdr < 1e6);
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x > 0.0 && rgb.x < 1e6),
    select(0.0, rgb.y, rgb.y > 0.0 && rgb.y < 1e6),
    select(0.0, rgb.z, rgb.z > 0.0 && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (safeCap / max(peak, 1e-6)), peak > safeCap);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let strength = gr.galRight.w;
  if (in.vsConst.y < 0.5 || !(strength > 0.0 && strength < 1e6)) {
    return vec4<f32>(0.0);
  }
  let raw = in.rawRay;
  let r2 = dot(raw, raw);
  if (!(r2 > 1e-12 && r2 < 1e20)) {
    return vec4<f32>(0.0);
  }
  let latUn = dot(raw, gr.galPole.xyz);
  if (latUn * latUn > 0.1156 * r2) {
    return vec4<f32>(0.0);
  }
  let isOptionB = gr.camUp.w > 0.5;
  if (!isOptionB && raw.z < 0.0 && raw.z * raw.z > 0.0004 * r2) {
    return vec4<f32>(0.0);
  }

  let invLen = inverseSqrt(r2);
  let ray = raw * invLen;

  // 1. Galactic-latitude gate.
  let galLat = latUn * invLen;
  let absLat = abs(galLat);
  if (absLat > 0.34) {
    return vec4<f32>(0.0);
  }

  // 2. Fast habitat sky mask BEFORE reading `depthTex`.
  var skyMask = 1.0;
  if (isOptionB) {
    skyMask = grOptionBWindowFactor(ray);
    if (skyMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  } else {
    if (ray.z < -0.02) {
      return vec4<f32>(0.0);
    }
    skyMask = smoothstep(-0.02, in.vsConst.x, ray.z);
    if (skyMask <= 1e-4) {
      return vec4<f32>(0.0);
    }
  }

  // 3. Strictly open-sky reversed-Z depth gate (when HW Early-Z not active or fallback).
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), in.dimsMax);
  let sceneDepth = textureLoad(depthTex, coord, 0);
  if (sceneDepth > 1e-6) {
    return vec4<f32>(0.0);
  }

  let seedPhase = gr.cyl1.z;
  let atmoClarity = clamp(gr.galPole.w, 0.0, 1.0);
  let maxHdr = gr.cyl1.w;

  // Galactic longitude cosines/sines directly from normalized in-plane projection (zero trig).
  let gx = dot(ray, gr.galFwd.xyz);
  let gy = dot(ray, gr.galRight.xyz);
  let invEq = inverseSqrt(max(gx * gx + gy * gy, 1e-12));
  let cLon = gx * invEq;
  let sLon = gy * invEq;
  let c2 = cLon * cLon - sLon * sLon;
  let s2 = 2.0 * sLon * cLon;
  let c4 = c2 * c2 - s2 * s2;
  let s4 = 2.0 * s2 * c2;
  let c5 = c4 * cLon - s4 * sLon;
  let s5 = s4 * cLon + c4 * sLon;

  // Smooth latitude envelope & boundary fadeout at `absLat -> 0.34`.
  let lat2 = galLat * galLat;
  let edgeFade = 1.0 - smoothstep(0.24, 0.34, absLat);
  let bandBroad = exp2(-lat2 * (18.0 * GR_LOG2E));
  let bandSpine = exp2(-lat2 * (64.0 * GR_LOG2E));

  // Mottled star-cloud fBM in galactic coordinates (periodic along longitude via cos/sin warping).
  let cloudCoord = vec2<f32>(
    cLon * 2.6 + s2 * 1.1 + seedPhase * 0.4,
    galLat * 11.5 + sLon * 2.6
  );
  let cloudFbm = f32(grFbm(cloudCoord));
  let fineDust = f32(grFbm(cloudCoord * 2.3 + vec2<f32>(6.4, -3.8)));

  // Warm Galactic Core Bulge centered at `galLon ~ 0.65 rad`.
  let cDiff = cLon * GR_COS_CORE + sLon * GR_SIN_CORE;
  let sDiff = sLon * GR_COS_CORE - cLon * GR_SIN_CORE;
  let dCore = atan2(sDiff, cDiff);
  let coreBulge = exp2(-(dCore * dCore) * (1.5 * GR_LOG2E) - lat2 * (34.0 * GR_LOG2E));

  // Dark Interstellar Dust Rift (Great Rift) meandering along the galactic equator.
  let sin2Plus = s2 * in.seedTrig.x + c2 * in.seedTrig.y;
  let cos5Minus = c5 * in.seedTrig.z + s5 * in.seedTrig.w;
  let riftCenter = 0.022 * sin2Plus + 0.011 * cos5Minus;
  let dRift = galLat - riftCenter;
  let riftWidthFactor = 0.72 + 0.56 * fineDust;
  let riftAbsorb = exp2(-(dRift * dRift) * (460.0 * GR_LOG2E)) * (0.68 + 0.32 * coreBulge);
  let dustTrans = 1.0 - clamp(0.82 * riftAbsorb * riftWidthFactor, 0.0, 0.88);

  // Subtle star-cloud knot sparkles (crisper in airless vacuum).
  let starMottle = 0.70 + 0.46 * cloudFbm + 0.18 * atmoClarity * smoothstep(0.58, 0.88, fineDust);

  // Color palette: silvery-indigo spiral arms + warm champagne-gold galactic core + faint rose nebula wisps.
  let indigoArm = gr_vec3(gr_f(0.42), gr_f(0.54), gr_f(0.92));
  let silverCloud = gr_vec3(gr_f(0.76), gr_f(0.84), gr_f(1.00));
  let warmCore = gr_vec3(gr_f(1.00), gr_f(0.82), gr_f(0.56));
  let roseNebula = gr_vec3(gr_f(0.78), gr_f(0.46), gr_f(0.68));

  let armTint = mix(indigoArm, silverCloud, gr_f(clamp(cloudFbm * 1.1, 0.0, 1.0)));
  let roseMix = gr_f(clamp(coreBulge * smoothstep(0.52, 0.84, cloudFbm) * 0.32, 0.0, 0.35));
  let armWithRose = mix(armTint, roseNebula, roseMix);

  let armLum = clamp((0.082 * bandBroad + 0.056 * bandSpine) * starMottle * dustTrans, 0.0, 16.0);
  let coreLum = clamp(0.088 * coreBulge * (0.65 + 0.35 * cloudFbm) * (0.35 + 0.65 * dustTrans), 0.0, 16.0);

  let combined16 = armWithRose * gr_f(armLum) + warmCore * gr_f(coreLum);
  let combined = vec3<f32>(combined16) * (strength * skyMask * edgeFade);
  return vec4<f32>(clampGalacticRiftHdr(combined, maxHdr), 0.0);
}
