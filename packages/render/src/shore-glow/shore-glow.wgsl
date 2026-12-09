// Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow (`?flags=shore-glow`).
// Prepended with FRAME_UNIFORMS_WGSL and DEPTH_RECONSTRUCT_WGSL in pass.ts.
// When the GPU supports `shader-f16`, `buildShoreGlowShaderWgsl(true)` activates half-precision
// mode and maps `sf16`/`svec2`/`svec3` to `f16` while keeping depth unprojection, world elevation,
// wave phase warp, and height band ramps in `f32`.
// Zero extra textures, zero fragment derivatives, dynamic-res safe via `textureDimensions(depthTex)`,
// and strict early-outs on sky, far (>700 m), and inland pixels.

alias sf16 = f32;
alias svec2 = vec2<f32>;
alias svec3 = vec3<f32>;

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

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

fn sgHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

// Row-wise vectorized 2x2 value noise (shares x-column hash terms across both rows, keeps f32
// interpolation for high-sensitivity wave-phase warp).
fn sgVnoise2(p: vec2<f32>, salt: u32) -> f32 {
  let f = floor(p);
  let ix = i32(f.x);
  let iy = i32(f.y);
  let u = p - f;
  let s = u * u * (vec2<f32>(3.0) - 2.0 * u);
  let ks = salt * 2246822519u;
  let xv = vec2<u32>(
    (bitcast<u32>(ix) * 374761393u) ^ ks,
    (bitcast<u32>(ix + 1) * 374761393u) ^ ks,
  );
  var h0 = xv ^ vec2<u32>(bitcast<u32>(iy) * 668265263u);
  h0 = (h0 ^ (h0 >> vec2<u32>(13u))) * 1274126177u;
  h0 = h0 ^ (h0 >> vec2<u32>(16u));
  let v0 = vec2<f32>(h0 & vec2<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
  var h1 = xv ^ vec2<u32>(bitcast<u32>(iy + 1) * 668265263u);
  h1 = (h1 ^ (h1 >> vec2<u32>(13u))) * 1274126177u;
  h1 = h1 ^ (h1 >> vec2<u32>(16u));
  let v1 = vec2<f32>(h1 & vec2<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
  return mix(mix(v0.x, v0.y, s.x), mix(v1.x, v1.y, s.x), s.y);
}

// Half-precision-interpolated variant for macro plankton patchiness (keeps lattice floor/hash in f32/u32).
fn sgVnoise2H(p: vec2<f32>, salt: u32) -> sf16 {
  let f = floor(p);
  let ix = i32(f.x);
  let iy = i32(f.y);
  let u = svec2(p - f);
  let s = u * u * (svec2(sf16(3.0)) - sf16(2.0) * u);
  let ks = salt * 2246822519u;
  let xv = vec2<u32>(
    (bitcast<u32>(ix) * 374761393u) ^ ks,
    (bitcast<u32>(ix + 1) * 374761393u) ^ ks,
  );
  var h0 = xv ^ vec2<u32>(bitcast<u32>(iy) * 668265263u);
  h0 = (h0 ^ (h0 >> vec2<u32>(13u))) * 1274126177u;
  h0 = h0 ^ (h0 >> vec2<u32>(16u));
  let v0 = svec2(vec2<f32>(h0 & vec2<u32>(0x00ffffffu)) * (1.0 / 16777216.0));
  var h1 = xv ^ vec2<u32>(bitcast<u32>(iy + 1) * 668265263u);
  h1 = (h1 ^ (h1 >> vec2<u32>(13u))) * 1274126177u;
  h1 = h1 ^ (h1 >> vec2<u32>(16u));
  let v1 = svec2(vec2<f32>(h1 & vec2<u32>(0x00ffffffu)) * (1.0 / 16777216.0));
  return mix(mix(v0.x, v0.y, s.x), mix(v1.x, v1.y, s.x), s.y);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  if (sg.params0.x <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let depth = textureLoad(depthTex, coord, 0);
  // Early-out sky pixels immediately before unprojection.
  if (depth <= 1e-6) {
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
  let inv2Radius = 0.5 / max(sg.env.z, 1000.0);
  let ringCurvH = (rel.x * rel.x) * inv2Radius;
  let worldH = sg.cam0.z + rel.z - ringCurvH;
  let minH = sg.params0.z;
  let maxH = sg.params0.w;
  // Early-out inland/highland and deep-basin pixels before any procedural noise ALU.
  if (worldH <= minH || worldH >= maxH) {
    return vec4<f32>(0.0);
  }

  let wPos = sg.cam0.xy + rel.xy;
  let t = sg.cam0.w;

  // Evaluate procedural noise & crests before materializing height/distance bands to minimize live
  // register count across both hash calls (keeping early-out occupancy high on Metal 3).
  let patchNoise = sgVnoise2H(
    wPos * 0.024 - sg.env.xy * (t * 0.021) + vec2<f32>(sg.env.w * 17.0, 4.3),
    19u,
  );
  let patchMask = smoothstep(sf16(0.24), sf16(0.78), patchNoise);

  let warp = sgVnoise2(wPos * 0.11 + vec2<f32>(t * 0.09, -t * 0.06), 47u);
  let wavePhaseA = worldH * 9.5 + warp * 3.8 - t * 0.85;
  let wavePhaseB = (wPos.x * 0.22 - wPos.y * 0.19) + warp * 2.4 - t * 0.55;
  let crestA = sf16(0.5 + 0.5 * sin(wavePhaseA));
  let crestB = sf16(0.5 + 0.5 * sin(wavePhaseB));
  let surfRibbon = (crestA * crestA) * (sf16(0.58) + sf16(0.42) * crestB);

  let distM = sqrt(dist2);
  let distFade = 1.0 - smoothstep(240.0, maxDistM, distM);
  if (distFade <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Coastal wave-break ribbon near h = 0 m and wet-sand tide zone slightly upslope (kept in f32
  // to preserve exact narrow-ramp precision before narrowing the combined glow to sf16).
  let surfBand = smoothstep(minH, -0.05, worldH) * (1.0 - smoothstep(0.28, maxH, worldH));

  // Fine wet-sand tide sparkle on damp shoreline sand (distance-faded so far shore stays silky smooth).
  var sandSparkle = sf16(0.0);
  if (dist2 < 44100.0 && worldH > 0.02) {
    let wetSandBand = sf16(smoothstep(0.02, 0.22, worldH) * (1.0 - smoothstep(0.45, maxH, worldH)));
    let nearFade = sf16(1.0 - smoothstep(35.0, 210.0, distM));
    if (nearFade > sf16(0.01) && wetSandBand > sf16(0.01)) {
      let spCell = vec2<i32>(floor(wPos * 3.2));
      let spR0 = sgHash21(spCell, 131u);
      if (spR0 > 0.78) {
        let spR1 = sgHash21(spCell, 257u);
        let pulse = sf16(0.55 + 0.45 * sin(t * 1.4 + spR1 * 6.2831853));
        sandSparkle = sf16((spR0 - 0.78) * (1.0 / 0.22)) * pulse * nearFade * wetSandBand;
      }
    }
  }

  let baseGlow = surfBand * (0.28 + 0.72 * f32(surfRibbon)) * (0.35 + 0.65 * f32(patchMask));
  let totalGlow = sf16((baseGlow + f32(sandSparkle) * 0.48) * distFade * sg.params0.x);
  if (totalGlow <= sf16(1e-4)) {
    return vec4<f32>(0.0);
  }

  // Calm HDR bioluminescent cyan-teal emission with luminous core shift on breaking crests.
  let crestLift = clamp(surfRibbon * sf16(0.35) + sandSparkle * sf16(0.5), sf16(0.0), sf16(0.5));
  let bioCol = mix(svec3(sg.accent.xyz), svec3(sf16(0.36), sf16(0.98), sf16(1.0)), crestLift);
  let maxLuma = sf16(sg.accent.w);
  let rgb = min(bioCol * (totalGlow * sf16(0.85)), svec3(maxLuma));
  return vec4<f32>(vec3<f32>(rgb), 0.0);
}
