// The hull walk view (`?flags=hull-walk`, #4953): one fullscreen triangle, ray-traced against the
// ring in the cross-section. The outer hull deck (ribs, plates, scars, radiators, rim roots and
// hatch collars, box-filtered so ribs never shimmer), the rim walls, the lit far side of the ring
// beyond the band's edges, the star (only past the rim), and the stars. No air: no haze, hard
// light from the suit lamp, the hatch beacons, and the star where it can reach.
//
// Lanes of `hu.v` are documented in `scene.ts` (`buildHullUniformsInto`).

struct HullUniforms {
  v: array<vec4<f32>, 48>,
};

@group(0) @binding(0) var<uniform> hu: HullUniforms;
@group(0) @binding(1) var hullPatchTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VsOut {
  let x = f32((vi << 1u) & 2u);
  let y = f32(vi & 2u);
  let p = vec2<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0);
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

const HULL_TAU: f32 = 6.283185307179586;
const HULL_CELL: f32 = 2048.0;
const HULL_INF: f32 = 1e30;

// ---- hashing (integer, exact for the cell indices we feed it) ----

fn hullHash3(a: f32, b: f32, c: f32) -> f32 {
  var h = bitcast<u32>(i32(a)) * 0x9e3779b1u;
  h = (h ^ (bitcast<u32>(i32(b)) * 0x85ebca77u)) * 0xc2b2ae3du;
  h = (h ^ (bitcast<u32>(i32(c)) * 0x27d4eb2fu)) * 0x165667b1u;
  h = h ^ (h >> 15u);
  h = h * 0x2c1b3c6du;
  h = h ^ (h >> 12u);
  return f32(h >> 8u) * (1.0 / 16777216.0);
}

// ---- box-filtered line trains (no shimmer: the filter width follows the pixel footprint) ----

// Integral from -inf-ish of a train of pulses of width `wl` starting at every multiple of `p`.
fn hullPulseInt(x: f32, p: f32, wl: f32) -> f32 {
  let n = floor(x / p);
  return n * wl + min(x - n * p, wl);
}

// Fraction of a box filter of width `w` centred on `x` covered by lines of width `wl`, centred
// on every multiple of `p`. Tends to the average `wl / p` as `w` grows past `p`.
fn hullLines(x: f32, p: f32, wl: f32, w: f32) -> f32 {
  let avg = wl / p;
  // A box filter alone leaves moire once the period nears the footprint: blend to the average
  // over the last octave before the lines would alias.
  let toAvg = smoothstep(0.2 * p, 0.6 * p, w);
  if (toAvg >= 1.0) {
    return avg;
  }
  // Work in one period: near x ~ 2048 an f32 ulp (2.4e-4 m) is a sizeable share of a
  // millimetre-wide footprint, and differencing the integral there turns flat tops into noise.
  let xs0 = x + 0.5 * wl;
  let xs = xs0 - p * floor(xs0 / p);
  let hw = max(0.75 * w, 1e-4);
  let cov = clamp((hullPulseInt(xs + hw, p, wl) - hullPulseInt(xs - hw, p, wl)) / (2.0 * hw), 0.0, 1.0);
  return mix(cov, avg, toAvg);
}

// Filtered step: 0 well below `edge`, 1 well above, linear across the filter width.
fn hullStep(edge: f32, x: f32, w: f32) -> f32 {
  return clamp((x - edge) / max(w, 1e-3) + 0.5, 0.0, 1.0);
}

struct HullPat {
  relief: f32,
  albedo: vec3<f32>,
  emit: vec3<f32>,
  metal: f32,
};

// The deck at pattern coordinates, filtered over footprint `(wx, wu)` metres. `xAbs` and `uPat`
// count from the 2048 m cell corner the eye's phases are measured from (exact in f32 however far
// round or across the ring the eye is); `sOff` and `uRel` are metres from the eye.
fn hullPattern(xAbs: f32, sOff: f32, uPat: f32, uRel: f32, wx: f32, wu: f32) -> HullPat {
  let halfW = hu.v[3].w;
  let wMax = max(wx, wu);
  let cellF = floor(xAbs / HULL_CELL);
  let xl = xAbs - cellF * HULL_CELL;
  let cellId = hu.v[8].x + cellF;
  let rowF = floor(uPat / HULL_CELL);
  let u = uPat - rowF * HULL_CELL;
  let rowId = hu.v[46].z + rowF;

  // Primary girders every 512 m both ways, ribs every 64 m round the ring, stringers every
  // 64 m across it, plate seams every 32 m.
  let girder = max(hullLines(xl, 512.0, 6.0, wx), hullLines(u, 512.0, 6.0, wu));
  let rib = hullLines(xl, 64.0, 1.2, wx);
  let stringer = hullLines(u, 64.0, 0.8, wu);
  let seam = max(hullLines(xl, 32.0, 0.12, wx), hullLines(u, 32.0, 0.12, wu));

  // Patch plates: one 32 m bay in eight replaced; fades to its average once a bay is sub-pixel.
  let bayFade = 1.0 - smoothstep(12.0, 48.0, wMax);
  let hp = hullHash3(cellId * 64.0 + floor(xl / 32.0), rowId * 64.0 + floor(u / 32.0), 11.0);
  let bayPatch = select(0.0, 1.0, hp > 0.875) * bayFade + 0.125 * (1.0 - bayFade);
  let bayTone = mix(1.0, 0.9 + 0.2 * hp, bayFade);

  var relief = girder * 2.5 + rib * 0.6 + stringer * 0.35 - seam * 0.05 + bayPatch * 0.08;
  var albedo = vec3<f32>(0.30, 0.31, 0.33) * bayTone;
  albedo = mix(albedo, vec3<f32>(0.42, 0.40, 0.36), bayPatch * (1.0 - girder));
  albedo = mix(albedo, vec3<f32>(0.21, 0.215, 0.235), max(girder, rib * 0.8));
  var emit = vec3<f32>(0.0);
  var metal = 0.35 + 0.4 * max(girder, rib);

  // Near-field scale: 4 m panels with hairline seams and grime, fading out once sub-pixel.
  let nearFade = 1.0 - smoothstep(0.5, 1.5, wMax);
  var nearPanel = 0.0;
  var nearGrime = 0.5;
  if (nearFade > 0.0) {
    nearPanel = max(hullLines(xl, 4.0, 0.04, wx), hullLines(u, 4.0, 0.04, wu));
    nearGrime = hullValueNoise(vec2<f32>(xl, u) * 0.45 + vec2<f32>(cellId * 7.0, rowId * 3.0));
    relief -= nearPanel * 0.02 * nearFade;
    albedo *= 1.0 - nearFade * (0.35 * nearPanel + 0.22 * (nearGrime - 0.5));
  }

  // Impact scars: at most one per 2048 m cell, kept clear of the cell's edges.
  let hs = hullHash3(cellId, rowId, 23.0);
  if (hs > 0.55 && wMax < 60.0) {
    let r = 15.0 + 55.0 * fract(hs * 5.31);
    let cx = r + (HULL_CELL - 2.0 * r) * fract(hs * 13.17);
    let cy = r + (HULL_CELL - 2.0 * r) * fract(hs * 71.73);
    let d = length(vec2<f32>(xl - cx, u - cy));
    let inside = 1.0 - hullStep(r, d, wMax);
    let bowl = 1.0 - min(d * d / (r * r), 1.0);
    let rimAmp = clamp(0.15 * r / max(wMax, 1e-3), 0.0, 1.0);
    let lipX = (d - r) / (0.15 * r);
    let rimLip = exp(-lipX * lipX) * rimAmp;
    relief += -1.6 * bowl * inside + 0.5 * rimLip;
    albedo = mix(albedo, vec3<f32>(0.10, 0.09, 0.085), inside * (0.6 + 0.4 * bowl));
    metal = mix(metal, 0.9, rimLip * 0.6);
  }

  // Radiator fields: one in three 1024 m sub-cells, fins every 2 m, a dull red glow.
  let subX = floor(xl / 1024.0);
  let subY = floor(u / 1024.0);
  let hr = hullHash3(cellId * 2.0 + subX, rowId * 2.0 + subY, 37.0);
  if (hr > 0.66) {
    let cx = subX * 1024.0 + 200.0 + 624.0 * fract(hr * 3.7);
    let cy = subY * 1024.0 + 200.0 + 624.0 * fract(hr * 9.1);
    let box = hullStep(-80.0, -abs(xl - cx), wx) * hullStep(-40.0, -abs(u - cy), wu);
    let fins = hullLines(u, 2.0, 0.7, wu);
    relief += box * (0.3 + 0.5 * fins);
    albedo = mix(albedo, vec3<f32>(0.06, 0.06, 0.07), box);
    emit += box * vec3<f32>(0.9, 0.24, 0.06) * (0.035 + 0.03 * fins);
    metal = mix(metal, 0.15, box);
  }

  // Rim-wall roots: buttresses every 128 m flaring out toward the edges of the band.
  let toEdge = min(hu.v[46].x - uRel, hu.v[46].y + uRel);
  let rootSpan = max(0.14 * halfW, 1.0);
  let e = clamp((rootSpan - toEdge) / rootSpan, 0.0, 1.0);
  if (e > 0.0) {
    let flare = e * e * (3.0 - 2.0 * e);
    let buttress = hullLines(xl, 128.0, 12.0, wx);
    relief += flare * (2.0 + 6.0 * buttress);
    albedo = mix(albedo, vec3<f32>(0.27, 0.26, 0.25), flare * 0.7);
  }

  // Near-field worldgen surface grid (#5175): replaces procedural scars/radiators/pipes in the
  // near field with exact `hullSurfaceInto` relief + material IDs, feathering cleanly at the
  // grid border and once pixel footprint exceeds texel pitch. Skipped uniformly when unset.
  let pInvSpan = hu.v[47].z;
  if (pInvSpan > 0.0) {
    let pu = (sOff - hu.v[47].x) * pInvSpan + 0.5;
    let pv = (uRel - hu.v[47].y) * pInvSpan + 0.5;
    let edgeDist = min(min(pu, 1.0 - pu), min(pv, 1.0 - pv));
    let borderFade = smoothstep(0.0, 0.12, edgeDist);
    let texelM = max(hu.v[47].w, 1e-3);
    let resFade = 1.0 - smoothstep(1.5 * texelM, 4.0 * texelM, wMax);
    let pW = borderFade * resFade;
    if (pW > 0.0) {
      let pSize = hu.v[46].w;
      let maxI = max(i32(pSize) - 1, 0);
      let fc = vec2<f32>(pu, pv) * pSize - vec2<f32>(0.5);
      let fl = floor(fc);
      let i0 = clamp(vec2<i32>(fl), vec2<i32>(0), vec2<i32>(maxI));
      let i1 = min(i0 + vec2<i32>(1), vec2<i32>(maxI));
      let tf = clamp(fc - fl, vec2<f32>(0.0), vec2<f32>(1.0));
      let c00 = textureLoad(hullPatchTex, i0, 0);
      let c10 = textureLoad(hullPatchTex, vec2<i32>(i1.x, i0.y), 0);
      let c01 = textureLoad(hullPatchTex, vec2<i32>(i0.x, i1.y), 0);
      let c11 = textureLoad(hullPatchTex, i1, 0);
      let lin = mix(mix(c00, c10, tf.x), mix(c01, c11, tf.x), tf.y);
      let rowNear = select(select(c00, c10, tf.x >= 0.5), select(c01, c11, tf.x >= 0.5), tf.y >= 0.5);
      let matId = u32(floor(rowNear.g * 255.0 + 0.5));
      var pRelief = lin.r * 24.0 - 8.0;
      let pEmit = lin.b;
      let pRough = lin.a;

      var pAlbedo = vec3<f32>(0.30, 0.31, 0.33);
      var pEmissive = vec3<f32>(0.0);
      var pMetal = clamp(0.9 - 0.8 * pRough, 0.15, 0.85);
      if (matId == 0u) {
        // plate
        pAlbedo = vec3<f32>(0.30, 0.31, 0.33) * (1.0 - nearFade * (0.35 * nearPanel + 0.22 * (nearGrime - 0.5)));
        pRelief -= nearPanel * 0.02 * nearFade;
        pMetal = 0.35;
      } else if (matId == 1u) {
        // rib / girder
        pAlbedo = vec3<f32>(0.21, 0.215, 0.235);
        pMetal = 0.75;
      } else if (matId == 2u) {
        // repair bay plating
        pAlbedo = vec3<f32>(0.42, 0.40, 0.36) * (1.0 - nearFade * (0.25 * nearPanel + 0.16 * (nearGrime - 0.5)));
        pMetal = 0.45;
      } else if (matId == 3u) {
        // impact scar
        let bowl = clamp(-pRelief * 0.45, 0.0, 1.0);
        let lip = smoothstep(0.05, 0.6, pRelief);
        pAlbedo = mix(vec3<f32>(0.11, 0.10, 0.095), vec3<f32>(0.055, 0.05, 0.048), bowl);
        pAlbedo = mix(pAlbedo, vec3<f32>(0.24, 0.23, 0.22), lip * 0.5);
        pMetal = mix(0.22, 0.85, lip);
      } else if (matId == 4u) {
        // radiator field: dark louver bank with warm dull-red thermal glow
        let fins = hullLines(u, 2.0, 0.7, wu);
        pRelief += 0.25 * fins;
        pAlbedo = vec3<f32>(0.06, 0.06, 0.07);
        pEmissive = vec3<f32>(0.92, 0.25, 0.06) * (0.04 + 0.32 * pEmit + 0.03 * fins);
        pMetal = 0.15;
      } else if (matId == 5u) {
        // rim-wall buttress root
        pAlbedo = vec3<f32>(0.27, 0.26, 0.25);
        pMetal = 0.55;
      } else if (matId == 6u) {
        // spill-pipe manifold conduit
        let band = hullLines(xl, 8.0, 0.35, wx);
        pAlbedo = mix(vec3<f32>(0.37, 0.31, 0.24), vec3<f32>(0.24, 0.21, 0.18), band * 0.6);
        pMetal = 0.65;
      } else if (matId == 7u) {
        // hatch well / apron
        pAlbedo = vec3<f32>(0.11, 0.12, 0.13);
        pEmissive = vec3<f32>(0.22, 0.90, 0.50) * (0.20 * pEmit);
        pMetal = 0.55;
      } else if (matId == 8u) {
        // rim window frame
        pAlbedo = vec3<f32>(0.46, 0.48, 0.52);
        pMetal = 0.80;
      }

      relief = mix(relief, pRelief, pW);
      albedo = mix(albedo, pAlbedo, pW);
      emit = mix(emit, pEmissive, pW);
      metal = mix(metal, pMetal, pW);
    }
  }

  // Marker lights at every 512 m girder crossing: points that keep their flux as they shrink,
  // so the grid reads to the horizon without sparkling.
  let gx = xl - 512.0 * floor(xl / 512.0 + 0.5);
  let gy = u - 512.0 * floor(u / 512.0 + 0.5);
  let spread = max(0.35, 0.7 * wMax);
  let nd2 = (gx * gx + gy * gy) / (spread * spread);
  if (nd2 < 16.0) {
    let node = exp(-nd2) * (0.35 * 0.35) / (spread * spread);
    emit += vec3<f32>(1.0, 0.42, 0.18) * (3.0 * node);
  }

  // Hatch collars (nearest four): a hazard-striped ring, a recessed well, beacons.
  let nHatch = i32(hu.v[9].x);
  for (var i = 0; i < 4; i++) {
    if (i >= nHatch) {
      break;
    }
    let hv = hu.v[10 + i];
    let dv = vec2<f32>(sOff - hv.x, uRel - hv.y);
    let d = length(dv);
    let rad = hv.z;
    if (d < rad + 4.0 + wMax && wMax < 2.0 * rad) {
      let collar = hullStep(rad, d, wMax) * (1.0 - hullStep(rad + 1.2, d, wMax));
      let well = 1.0 - hullStep(rad, d, wMax);
      relief += collar * 0.5 - well * 0.45;
      let ang = select(0.0, atan2(dv.y, dv.x), d > 1e-5);
      let stripes = hullLines(ang * (rad + 0.6), 1.0, 0.5, wMax);
      let hazard = mix(vec3<f32>(0.04, 0.04, 0.04), vec3<f32>(0.75, 0.6, 0.08), stripes);
      albedo = mix(albedo, hazard, collar);
      albedo = mix(albedo, vec3<f32>(0.08, 0.085, 0.09), well);
      // Four beacons round the collar, a slow pulse (well under 1.5 Hz).
      let beaconAng = abs(fract(ang * (4.0 / HULL_TAU)) - 0.5);
      let beacon = (1.0 - hullStep(0.08, beaconAng, 0.02 + wMax / max(rad, 1.0))) * collar;
      let pulse = 0.55 + 0.45 * sin(hu.v[8].y * 2.4);
      emit += beacon * vec3<f32>(0.25, 1.0, 0.45) * (1.5 * pulse);
    }
  }

  var out: HullPat;
  out.relief = relief;
  out.albedo = albedo;
  out.emit = emit;
  out.metal = metal;
  return out;
}

// ---- far side of the ring ----

fn hullStrip(sNorm: f32) -> f32 {
  let x = fract(sNorm) * 128.0 - 0.5;
  let i0 = i32(floor(x));
  let f = x - floor(x);
  let a = (i0 + 128) % 128;
  let b = (i0 + 129) % 128;
  let va = hu.v[14 + a / 4][a % 4];
  let vb = hu.v[14 + b / 4][b % 4];
  return mix(va, vb, f);
}

fn hullValueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let s = f * f * (3.0 - 2.0 * f);
  let a = hullHash3(i.x, i.y, 5.0);
  let b = hullHash3(i.x + 1.0, i.y, 5.0);
  let c = hullHash3(i.x, i.y + 1.0, 5.0);
  let d = hullHash3(i.x + 1.0, i.y + 1.0, 5.0);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn hullFarRing(sNorm: f32, uFrac: f32, cellsPerPx: f32) -> vec3<f32> {
  let lit = hullStrip(sNorm);
  let p = vec2<f32>(fract(sNorm) * 1600.0, uFrac * 12.0);
  // Seen from far off a pixel spans many noise cells: fade the detail to its average.
  // The finest octave runs at ~5 cells per base cell, so fade well before one base cell a pixel.
  let detail = 1.0 - smoothstep(0.05, 0.2, cellsPerPx);
  let land = mix(0.5, hullValueNoise(p) * 0.65 + hullValueNoise(p * 3.1) * 0.35, detail);
  let sea = vec3<f32>(0.04, 0.09, 0.16);
  let ground = mix(vec3<f32>(0.22, 0.26, 0.14), vec3<f32>(0.38, 0.33, 0.24), mix(0.5, hullValueNoise(p * 0.37), detail));
  let cloud = mix(0.12, smoothstep(0.55, 0.8, hullValueNoise(p * 1.7 + vec2<f32>(31.0, 7.0))), detail);
  var albedo = mix(sea, ground, mix(0.45, smoothstep(0.45, 0.55, land), detail));
  albedo = mix(albedo, vec3<f32>(0.85, 0.87, 0.9), cloud * 0.8);
  let night = vec3<f32>(0.004, 0.005, 0.009);
  return albedo * lit * 2.2 + night * (1.0 - lit);
}

// ---- the sky outside: stars and the band of the galaxy ----

fn hullStars(rd: vec3<f32>, pixelAngle: f32) -> vec3<f32> {
  let a = abs(rd);
  var uv = rd.xy;
  var denom = max(a.z, 1e-4);
  var face = select(1.0, 2.0, rd.z > 0.0);
  if (a.x >= a.y && a.x >= a.z) {
    uv = rd.yz;
    denom = max(a.x, 1e-4);
    face = select(3.0, 4.0, rd.x > 0.0);
  } else if (a.y >= a.x && a.y >= a.z) {
    uv = rd.xz;
    denom = max(a.y, 1e-4);
    face = select(5.0, 6.0, rd.y > 0.0);
  }
  let scale = 220.0;
  let g = uv * (scale / denom);
  let cell = floor(g);
  let h = hullHash3(cell.x, cell.y, face);
  // Faint glow: the band of the galaxy across one great circle.
  let bandX = dot(rd, normalize(vec3<f32>(0.3, 0.55, 0.78))) * 5.0;
  let band = exp(-bandX * bandX);
  var col = vec3<f32>(0.0012, 0.0015, 0.0024) + vec3<f32>(0.010, 0.011, 0.016) * band;
  if (h > 0.975 - 0.02 * band) {
    let jitter = vec2<f32>(fract(h * 17.3), fract(h * 41.9)) * 0.6 + 0.2;
    let sub = fract(g) - jitter;
    // Spread each star over at least a pixel so it neither sparkles nor vanishes as you turn.
    let pxCells = pixelAngle * scale / max(denom, 0.25);
    let sigma = max(0.07, 0.55 * pxCells);
    let flux = 0.006 * (0.25 + 3.75 * pow(fract(h * 91.7), 4.0));
    let peak = flux / (HULL_TAU * sigma * sigma);
    let tint = mix(vec3<f32>(0.72, 0.82, 1.0), vec3<f32>(1.0, 0.86, 0.66), fract(h * 37.1));
    col += tint * peak * exp(-dot(sub, sub) / (2.0 * sigma * sigma));
  }
  return col;
}

// Background past the deck: the stars, the star (only past the rim), the far side of the ring and
// the rim walls. Only evaluated where the deck does not cover the pixel.
fn hullBackground(rd: vec3<f32>, pixelAngle: f32) -> vec3<f32> {
  let ds = rd.x;
  let du = rd.y;
  let dn = -rd.z;
  let rho = 1.0 + hu.v[4].x;
  let k = hu.v[4].x;
  let kIn = hu.v[4].y;
  let kTop = hu.v[4].z;
  let rH = hu.v[0].w;
  let a2 = ds * ds + dn * dn;
  let b = rho * dn;
  let starDir = hu.v[5].xyz;
  let hasStar = dot(hu.v[6].xyz, vec3<f32>(1.0)) > 0.0;

  var col = hullStars(rd, pixelAngle);
  let starVis = hu.v[6].w;
  if (starVis > 0.0) {
    let cosA = dot(rd, starDir);
    let cosR = cos(hu.v[5].w);
    let px = max(pixelAngle, 1e-6);
    let edge = clamp((cosA - cosR) / max(px * sin(hu.v[5].w) + 1e-7, 1e-7) + 0.5, 0.0, 1.0);
    let limb = 0.6 + 0.4 * sqrt(clamp((cosA - cosR) / max(1.0 - cosR, 1e-9), 0.0, 1.0));
    col += hu.v[6].xyz * (edge * limb * starVis);
  }

  var nearest = HULL_INF;
  // The far side of the ring: leaving the inside of the floor's circle, inside the band.
  if (dn < 0.0 && a2 > 0.0) {
    let q = rho - kIn;
    let c = kIn * (rho + q);
    let disc = b * b - a2 * c;
    if (disc >= 0.0) {
      let t2 = (-b + sqrt(disc)) / a2;
      let halfWN = hu.v[9].y;
      let uN = hu.v[9].z + t2 * du;
      let fp = max(t2 * pixelAngle, 1e-9);
      let cov = clamp((halfWN - abs(uN)) / fp + 0.5, 0.0, 1.0);
      if (cov > 0.0) {
        let phi = atan2(t2 * ds, rho + t2 * dn);
        let sNorm = hu.v[8].z + phi / HULL_TAU;
        // Footprint in noise cells round the ring: detail fades to its average past a cell.
        let cellsPerPx = fp * 1600.0 / HULL_TAU;
        col = mix(col, hullFarRing(sNorm, uN / max(halfWN, 1e-12), cellsPerPx), cov);
        nearest = t2 * rH;
      }
    }
  }

  // The rim walls, seen from past the band's edge: planes u = +-halfW from the deck to the tops.
  let edgePos = hu.v[46].x; // halfW - uCam
  let edgeNeg = hu.v[46].y; // halfW + uCam
  if (abs(du) > 1e-7) {
    for (var si = 0; si < 2; si++) {
      let side = select(-1.0, 1.0, si == 1);
      let toWall = select(-edgeNeg, edgePos, si == 1);
      let tm = toWall / du;
      if (tm > 0.0 && tm < nearest) {
        let tn = tm / rH;
        let x = tn * ds;
        let y = rho + tn * dn;
        let r = sqrt(x * x + y * y);
        // Depth inward from the eye's radius, without cancellation.
        let depth = -tn * (a2 * tn + 2.0 * rho * dn) / (rho + r);
        if (depth >= k && depth <= kTop) {
          // The face toward the eye: outward from the band when looking from past its edge.
          let n = vec3<f32>(0.0, select(side, -side, toWall > 0.0), 0.0);
          let fp = max(tm * pixelAngle, 1e-3);
          let ratioW = x / max(abs(y), 1e-6);
          let wallTheta = select(atan2(x, y), ratioW * (1.0 - ratioW * ratioW * (1.0 / 3.0)), abs(ratioW) < 1e-3);
          let wallS = hu.v[0].x + wallTheta * rH;
          let wallH = max(depth - k, 0.0) * rH;
          let wallSpan = max((kTop - k) * rH, 1.0);
          let wallFrac = clamp(wallH / wallSpan, 0.0, 1.0);

          // Multi-scale megastructure rim-wall plating matching TerrainPass & RimEdgeRenderer (#5487):
          // 256 m primary buttresses (aligned to hull deck 128 m rim roots), 64 m vertical ribs,
          // 96 m recessed service bands, 40 m horizontal courses, and chamfered parapet coping lip.
          let buttress = hullLines(wallS, 256.0, 28.0, fp);
          let rib = hullLines(wallS, 64.0, 5.0, fp);
          let serviceBand = hullLines(wallH + 24.0, 96.0, 10.0, fp) * (1.0 - buttress * 0.7);
          let course = hullLines(wallH, 40.0, 0.8, fp);
          let plateFade = 1.0 - smoothstep(14.0, 56.0, fp);
          let ph = hullHash3(floor(wallS / 32.0), floor(wallH / 40.0), 43.0);
          let plateTone = mix(1.0, 0.86 + 0.28 * ph, plateFade);

          var alb = vec3<f32>(0.175, 0.185, 0.202) * plateTone;
          alb = mix(alb, vec3<f32>(0.235, 0.242, 0.258), buttress * 0.72);
          alb = mix(alb, vec3<f32>(0.205, 0.212, 0.228), rib * (1.0 - buttress * 0.8) * 0.45);
          alb *= (1.0 - 0.35 * course) * (1.0 - 0.48 * serviceBand);
          // Darkened structural keel root near the hull deck, brighter chamfered parapet lip at top.
          let rootShade = 0.58 + 0.42 * smoothstep(0.0, 0.14, wallFrac);
          let lipGlint = smoothstep(0.96, 1.0, wallFrac) * 0.32;
          alb = alb * rootShade + vec3<f32>(0.22, 0.23, 0.25) * lipGlint;

          let lampI = hu.v[7].x / (tm * tm + 1.0);
          let ndl = max(dot(n, -rd), 0.0);
          let starL = max(dot(n, starDir), 0.0) * select(0.0, 1.0, hasStar);
          col = alb * (hu.v[7].z + lampI * ndl + starL * 2.5);
          nearest = tm;
        }
      }
    }
  }
  return col;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let fwd = hu.v[1].xyz;
  let tanHalf = hu.v[1].w;
  let right = hu.v[2].xyz;
  let aspect = hu.v[2].w;
  let up = hu.v[3].xyz;
  let rd = normalize(fwd + right * (in.ndc.x * tanHalf * aspect) + up * (in.ndc.y * tanHalf));

  let rH = hu.v[0].w;
  let k = hu.v[4].x;
  let pixelAngle = hu.v[7].w;
  let ds = rd.x;
  let du = rd.y;
  let dn = -rd.z; // outward
  let rho = 1.0 + k;
  let a2 = ds * ds + dn * dn;
  let b = rho * dn;

  // The hull deck: entering the deck's circle from outside, across the band. Computed for every
  // pixel (no branch) so the bump derivatives below sit in uniform control flow.
  let c = k * (rho + 1.0);
  let disc = b * b - a2 * c;
  let hits = dn < 0.0 && a2 > 0.0 && disc >= 0.0;
  let tn = select(0.0, c / max(-b + sqrt(max(disc, 0.0)), 1e-30), hits);
  let tm = tn * rH;
  let uRel = tm * du;
  // Arc along the deck from under the eye. The angle is tiny on a big ring, where a
  // fast-math atan2 has absolute error ~1e-7 rad (kilometres): use the ratio and its series.
  let px = tn * ds;
  let py = rho + tn * dn;
  let ratio = px / py;
  let theta = select(atan2(px, py), ratio * (1.0 - ratio * ratio * (1.0 / 3.0)), abs(ratio) < 1e-3);
  let n0 = normalize(vec3<f32>(px, 0.0, -py));
  let ts = vec3<f32>(-n0.z, 0.0, n0.x);
  let cosInc = max(abs(dot(rd, n0)), 0.02);
  let ps = dot(rd, ts);
  let pl = max(sqrt(ps * ps + du * du), 1e-6);
  let fp = tm * pixelAngle;
  let wx = fp * sqrt((ps / pl) * (ps / pl) / (cosInc * cosInc) + (du / pl) * (du / pl));
  let wu = fp * sqrt((du / pl) * (du / pl) / (cosInc * cosInc) + (ps / pl) * (ps / pl));
  let toEdge = min(hu.v[46].x - uRel, hu.v[46].y + uRel);
  let cov = select(0.0, clamp(toEdge / max(wu, 1e-3) + 0.5, 0.0, 1.0), hits);

  var relief = 0.0;
  var p0: HullPat;
  if (cov > 0.0) {
    let sOff = theta * rH;
    p0 = hullPattern(hu.v[0].x + sOff, sOff, hu.v[9].w + uRel, uRel, wx, wu);
    relief = p0.relief;
  }
  // Bump from screen-space derivatives of the one relief sample (surface-gradient form).
  let pos = rd * tm;
  let dPdx = dpdx(pos);
  let dPdy = dpdy(pos);
  let dHdx = dpdx(relief);
  let dHdy = dpdy(relief);

  var col = vec3<f32>(0.0);
  if (cov < 1.0) {
    col = hullBackground(rd, pixelAngle);
  }
  if (cov > 0.0) {
    let r1 = cross(dPdy, n0);
    let r2 = cross(n0, dPdx);
    let det = dot(dPdx, r1);
    let grad = sign(det) * (dHdx * r1 + dHdy * r2);
    var n = normalize(abs(det) * n0 - grad);
    if (!(abs(det) > 0.0) || !all(n == n)) {
      n = n0;
    }
    // Hard light: the suit lamp from the eye, the star if it is on the outward side.
    let starDir = hu.v[5].xyz;
    let hasStar = dot(hu.v[6].xyz, vec3<f32>(1.0)) > 0.0;
    let v = -rd;
    let cone = smoothstep(hu.v[7].y, 1.0 - (1.0 - hu.v[7].y) * 0.35, dot(rd, fwd));
    let lampI = hu.v[7].x * cone / (tm * tm + 1.0);
    let ndl = max(dot(n, v), 0.0);
    let spec = pow(ndl, 48.0) * p0.metal;
    // The deck faces outward: only a star outside the ring (orbital light) can reach it.
    let ndlS = select(0.0, max(dot(n, starDir), 0.0), hasStar && dot(n0, starDir) > 0.0);
    let hull = p0.albedo * (hu.v[7].z + lampI * ndl + ndlS * 3.0) + vec3<f32>(spec * lampI * 0.25) + p0.emit;
    col = mix(col, hull, cov);
  }

  // Keep the target finite whatever the inputs.
  let ok = abs(col) < vec3<f32>(6e4);
  return vec4<f32>(select(vec3<f32>(0.0), col, ok), 1.0);
}
