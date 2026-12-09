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

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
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
  let ringCurvH = (rel.x * rel.x) / (2.0 * max(sg.env.z, 1000.0));
  let worldH = sg.cam0.z + rel.z - ringCurvH;
  let minH = sg.params0.z;
  let maxH = sg.params0.w;
  // Early-out inland/highland and deep-basin pixels before any procedural noise ALU.
  if (worldH <= minH || worldH >= maxH) {
    return vec4<f32>(0.0);
  }

  let distM = sqrt(dist2);
  let distFade = 1.0 - smoothstep(240.0, maxDistM, distM);
  if (distFade <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Coastal wave-break ribbon near h = 0 m and wet-sand tide zone slightly upslope.
  let surfBand = smoothstep(minH, -0.05, worldH) * (1.0 - smoothstep(0.28, maxH, worldH));
  let wetSandBand = smoothstep(0.02, 0.22, worldH) * (1.0 - smoothstep(0.45, maxH, worldH));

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

  // Calm HDR bioluminescent cyan-teal emission with luminous core shift on breaking crests.
  let crestLift = clamp(surfRibbon * 0.35 + sandSparkle * 0.5, 0.0, 0.5);
  let bioCol = mix(sg.accent.xyz, vec3<f32>(0.36, 0.98, 1.0), crestLift);
  let maxLuma = sg.accent.w;
  let rgb = min(bioCol * (totalGlow * 0.85), vec3<f32>(maxLuma));
  return vec4<f32>(rgb, 0.0);
}
