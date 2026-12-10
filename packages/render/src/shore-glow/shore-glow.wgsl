// Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow (`?flags=shore-glow`).
// Prepended with FRAME_UNIFORMS_WGSL and DEPTH_RECONSTRUCT_WGSL in pass.ts.
// Zero extra textures, zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe via
// `textureDimensions(depthTex)`, and strict early-outs on sky, far (>700 m), and inland pixels.

struct ShoreGlowUniforms {
  // x: wrappedCamS, y: wrappedCamU, z: camH, w: wrappedAnimTimeS
  cam0: vec4<f32>,
  // x: nightStrength [0,1], y: maxDistM (700), z: minH (-0.5), w: maxH (+0.9)
  params0: vec4<f32>,
  // xyz: ring-seeded cyan-teal-emerald accent, w: maxLuma (WCAG calm cap)
  accent: vec4<f32>,
  // x: windS, y: windU, z: radiusM, w: seedUnit
  env: vec4<f32>,
  // x: reducedMotion (0/1), y: invMaxDistM, z: unused, w: unused
  flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sg: ShoreGlowUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct SgVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(flat) farZ: f32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> SgVOut {
  var out: SgVOut;
  let row3Fwd = vec3<f32>(frame.viewProj[0].w, frame.viewProj[1].w, frame.viewProj[2].w);
  let fwdLen = length(row3Fwd);
  var minNdc = vec2<f32>(-1.0, -1.0);
  var maxNdc = vec2<f32>(1.0, 1.0);
  var zFar = 0.0;

  let R = max(sg.params0.y, 1.0);
  if (fwdLen > 1e-6 && fwdLen <= 1e20) {
    let pFar = (row3Fwd * inverseSqrt(max(dot(row3Fwd, row3Fwd), 1e-12))) * R;
    let clipFar = frame.viewProj * vec4<f32>(pFar, 1.0);
    if (clipFar.w > 1e-6 && clipFar.w <= 1e20) {
      zFar = clamp((clipFar.z / clipFar.w) * 0.99, 1e-7, 1.0);
    }
    let sagMax = (R * R) / (2.0 * max(sg.env.z, 1000.0));
    let zMin = sg.params0.z - sg.cam0.z;
    let zMax = sg.params0.w + sagMax - sg.cam0.z;

    let vx = frame.viewProj[0] * R;
    let vy = frame.viewProj[1] * R;
    let base0 = frame.viewProj[2] * zMin + frame.viewProj[3];
    let base1 = frame.viewProj[2] * zMax + frame.viewProj[3];

    var c: array<vec4<f32>, 8>;
    c[0] = base0 - vx - vy;
    c[1] = base0 + vx - vy;
    c[2] = base0 - vx + vy;
    c[3] = base0 + vx + vy;
    c[4] = base1 - vx - vy;
    c[5] = base1 + vx - vy;
    c[6] = base1 - vx + vy;
    c[7] = base1 + vx + vy;

    let wMin = 0.01;
    var lo = vec2<f32>(1e9, 1e9);
    var hi = vec2<f32>(-1e9, -1e9);
    var anyFront = false;
    for (var i = 0u; i < 8u; i++) {
      if (c[i].w >= wMin) {
        let p = c[i].xy / c[i].w;
        lo = min(lo, p);
        hi = max(hi, p);
        anyFront = true;
      }
    }
    let edges = array<vec2<u32>, 12>(
      vec2<u32>(0u, 1u), vec2<u32>(2u, 3u), vec2<u32>(4u, 5u), vec2<u32>(6u, 7u),
      vec2<u32>(0u, 2u), vec2<u32>(1u, 3u), vec2<u32>(4u, 6u), vec2<u32>(5u, 7u),
      vec2<u32>(0u, 4u), vec2<u32>(1u, 5u), vec2<u32>(2u, 6u), vec2<u32>(3u, 7u),
    );
    for (var e = 0u; e < 12u; e++) {
      let a = c[edges[e].x];
      let b = c[edges[e].y];
      if ((a.w >= wMin) != (b.w >= wMin)) {
        let denom = b.w - a.w;
        if (abs(denom) > 1e-8) {
          let t = clamp((wMin - a.w) / denom, 0.0, 1.0);
          let p = mix(a.xy, b.xy, t) / wMin;
          lo = min(lo, p);
          hi = max(hi, p);
          anyFront = true;
        }
      }
    }
    if (!anyFront) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      out.farZ = zFar;
      return out;
    }
    let pad = max(frame.viewport.zw * 4.0, vec2<f32>(2e-3));
    minNdc = max(lo - pad, vec2<f32>(-1.0));
    maxNdc = min(hi + pad, vec2<f32>(1.0));
    if (maxNdc.x <= minNdc.x || maxNdc.y <= minNdc.y) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      out.farZ = zFar;
      return out;
    }
  }

  var x = minNdc.x;
  var y = minNdc.y;
  if (vid == 1u || vid == 3u || vid == 4u) { x = maxNdc.x; }
  if (vid == 2u || vid == 4u || vid == 5u) { y = maxNdc.y; }
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.farZ = zFar;
  return out;
}

fn sgHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn sgVnoise2(p: vec2<f32>, salt: u32) -> f32 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = fract(p);
  let s = u * u * (vec2<f32>(3.0) - 2.0 * u);
  let a = sgHash21(i, salt);
  let b = sgHash21(i + vec2<i32>(1, 0), salt);
  let c = sgHash21(i + vec2<i32>(0, 1), salt);
  let d = sgHash21(i + vec2<i32>(1, 1), salt);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn sgFinitePos(v: f32) -> f32 {
  return select(0.0, v, v >= 0.0 && v <= 1e20);
}

fn sgSafeF16Vec3(v: vec3<f32>) -> sgvec3 {
  let clean = clamp(
    vec3<f32>(sgFinitePos(v.x), sgFinitePos(v.y), sgFinitePos(v.z)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  return sgvec3(clean);
}

fn sgClampHdr(rawCol: sgvec3, cap: sgf16) -> sgvec3 {
  let raw32 = vec3<f32>(rawCol);
  let clean = vec3<f32>(sgFinitePos(raw32.x), sgFinitePos(raw32.y), sgFinitePos(raw32.z));
  let cap32 = f32(cap);
  let safeCap = select(1.25, cap32, cap32 > 0.0 && cap32 <= 64.0);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  let clamped = clamp(clean * scale, vec3<f32>(0.0), vec3<f32>(64.0));
  return sgvec3(clamped);
}

@fragment
fn fs(in: SgVOut) -> @location(0) vec4<f32> {
  let fragPos = in.pos;
  let nightStrength = sg.params0.x;
  if (nightStrength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let depth = textureLoad(depthTex, coord, 0);
  // Early-out sky and >700 m pixels immediately before unprojection.
  if (depth <= max(in.farZ, 1e-6)) {
    return vec4<f32>(0.0);
  }

  let invDims = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let uv = fragPos.xy * invDims;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let rel = unprojectReversedZ(ndc, depth, frame.invViewProj);

  let maxDistM = sg.params0.y;
  let dist2 = dot(rel, rel);
  if (dist2 >= maxDistM * maxDistM || dist2 <= 0.04) {
    return vec4<f32>(0.0);
  }

  // Reconstruct ring-curvature-corrected elevation above sea/lagoon datum (Z-up: +X=+s, +Y=+u, +Z=+h).
  let ringCurvH = (rel.x * rel.x) / (2.0 * max(sg.env.z, 1000.0));
  let worldH = sg.cam0.z + rel.z - ringCurvH;
  let minH = sg.params0.z;
  let maxH = sg.params0.w;
  // Early-out inland/highland and deep-basin pixels before any procedural noise ALU.
  if (worldH <= minH || worldH >= maxH) {
    return vec4<f32>(0.0);
  }

  let distM = sqrt(dist2);
  let distFade = 1.0 - smoothstep(240.0, max(maxDistM, 241.0), distM);
  if (distFade <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Coastal wave-break ribbon near h = 0 m and wet-sand tide zone slightly upslope.
  let surfBand = smoothstep(min(minH, -0.06), -0.05, worldH) * (1.0 - smoothstep(0.28, max(maxH, 0.46), worldH));
  let wetSandBand = smoothstep(0.02, 0.22, worldH) * (1.0 - smoothstep(0.45, max(maxH, 0.46), worldH));

  let t = sg.cam0.w;
  let wx = sg.cam0.x + rel.x;
  let wy = sg.cam0.y + rel.y;
  let drift = vec2<f32>(sg.env.x, sg.env.y) * (t * 0.06);

  // Organic macro plankton patchiness & slow drifting coastal wave-break bands (WCAG-calm cadence).
  let patchNoise = sgVnoise2(vec2<f32>(wx, wy) * 0.024 - drift * 0.35 + vec2<f32>(sg.env.w * 17.0, 4.3), 19u);
  let patchMask = smoothstep(0.24, 0.78, patchNoise);

  let warp = sgVnoise2(vec2<f32>(wx, wy) * 0.11 + vec2<f32>(t * 0.09, -t * 0.06), 47u);
  let wavePhaseA = worldH * 9.5 + warp * 3.8 - t * 0.85;
  let wavePhaseB = (wx * 0.22 - wy * 0.19) + warp * 2.4 - t * 0.55;
  let crestA = 0.5 + 0.5 * sin(wavePhaseA);
  let crestB = 0.5 + 0.5 * sin(wavePhaseB);
  let surfRibbon = (crestA * crestA) * (0.58 + 0.42 * crestB);

  // Fine wet-sand tide sparkle on damp shoreline sand (distance-faded so far shore stays silky smooth).
  let nearFade = 1.0 - smoothstep(35.0, 210.0, distM);
  var sandSparkle: f32 = 0.0;
  if (nearFade > 0.01 && wetSandBand > 0.01) {
    let spCell = vec2<i32>(floor(vec2<f32>(wx, wy) * 3.2));
    let spR0 = sgHash21(spCell, 131u);
    if (spR0 > 0.78) {
      let spR1 = sgHash21(spCell, 257u);
      let pulse = 0.55 + 0.45 * sin(t * 1.4 + spR1 * 6.2831853);
      sandSparkle = ((spR0 - 0.78) / 0.22) * pulse * nearFade * wetSandBand;
    }
  }

  let baseGlow = surfBand * (0.28 + 0.72 * surfRibbon) * (0.35 + 0.65 * patchMask);
  let totalGlow = (baseGlow + sandSparkle * 0.48) * distFade * nightStrength;
  if (totalGlow <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Calm HDR bioluminescent cyan-teal emission with luminous core shift and hue-preserving cap.
  let crestLift = sgf16(clamp(surfRibbon * 0.35 + sandSparkle * 0.5, 0.0, 0.5));
  let bioCol = mix(
    sgSafeF16Vec3(sg.accent.xyz),
    sgvec3(sgf16(0.36), sgf16(0.98), sgf16(1.0)),
    crestLift,
  );
  let maxLuma = sgf16(clamp(select(1.25, sg.accent.w, sg.accent.w > 0.0 && sg.accent.w <= 64.0), 0.0, 64.0));
  let rawRgb = bioCol * sgf16(clamp(totalGlow * 0.85, 0.0, 64.0));
  let rgb = sgClampHdr(rawRgb, maxLuma);
  return vec4<f32>(vec3<f32>(rgb), 0.0);
}
