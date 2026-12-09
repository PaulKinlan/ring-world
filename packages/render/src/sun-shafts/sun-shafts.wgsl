// Dawn/Dusk crepuscular valley sun-shafts pass (`?flags=sun-shafts`, order 343).
// Screen-space radial reversed-Z depth occlusion march (12 IGN-jittered samples toward the
// projected sun) with forward Mie phase, warm amber-gold atmospheric scattering tint, smooth
// viewport edge vignette, WCAG-calm radiance cap, and reducedMotion spatial-only dither freeze.
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const SS_SAMPLES: u32 = 12u;
const SS_INV_SAMPLES: f32 = 1.0 / 12.0;

struct SunShaftsUniforms {
  // x: sunUvX, y: sunUvY, z: sunDotForward, w: edgeFade
  sunScreen: vec4<f32>,
  // xyz: normalized local sunDir, w: shaftStrength
  sunDir: vec4<f32>,
  // xyz: warm amber-gold tint, w: maxRadianceCap
  tint: vec4<f32>,
  // x: densityScale, y: decay, z: jitterPhase (0 when reducedMotion), w: reducedMotionFlag
  config: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ss: SunShaftsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = positions[min(vid, 2u)];
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  return out;
}

fn ssIgn(px: vec2<f32>, jitterPhase: f32) -> f32 {
  let p = px + vec2<f32>(jitterPhase * 5.588238, jitterPhase * 3.719123);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = ss.sunDir.w;
  if (strength <= 0.001) {
    return vec4<f32>(0.0);
  }

  let lenRay2 = dot(in.ray, in.ray);
  let viewDir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.ray * inverseSqrt(max(lenRay2, 1e-12)),
    lenRay2 > 1e-12,
  );
  let cosTheta = dot(viewDir, ss.sunDir.xyz);
  // Early-out before any depth texture taps when looking > ~81 deg away from the sun.
  if (cosTheta <= 0.15) {
    return vec4<f32>(0.0);
  }

  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x <= 0 || depthDimsI.y <= 0) {
    return vec4<f32>(0.0);
  }
  let depthDimsF = vec2<f32>(depthDimsI);
  let depthMaxI = depthDimsI - vec2<i32>(1);

  // Algebraic Henyey-Greenstein forward Mie phase (g = 0.72, pure sqrt without pow).
  let g = 0.72;
  let denom = max(1.0 + g * g - 2.0 * g * cosTheta, 0.045);
  let mieRaw = (1.0 - g * g) / (denom * sqrt(denom));
  let mie = clamp(mieRaw * 0.085, 0.0, 1.25) * smoothstep(0.15, 0.48, cosTheta);
  if (mie <= 0.001) {
    return vec4<f32>(0.0);
  }

  // Smooth screen-border fade so shafts never hard-clip when turning the camera.
  let edgeMargin = min(min(in.uv.x, 1.0 - in.uv.x), min(in.uv.y, 1.0 - in.uv.y));
  let viewportFade = smoothstep(0.0, 0.08, edgeMargin);
  if (viewportFade <= 0.001) {
    return vec4<f32>(0.0);
  }

  let sunUv = ss.sunScreen.xy;
  let toSun = sunUv - in.uv;
  let toSunLen = length(toSun);
  let clampedLen = min(toSunLen, 0.95);
  let rayDirUv = select(vec2<f32>(0.0), toSun * (clampedLen / max(toSunLen, 1e-5)), toSunLen > 1e-5);
  let stepUv = rayDirUv * (ss.config.x * SS_INV_SAMPLES);

  let jitter = ssIgn(in.pos.xy, ss.config.z);
  let decay = ss.config.y;
  var weight = 1.0;
  var accum = 0.0;
  var weightSum = 0.0;

  for (var i: u32 = 0u; i < SS_SAMPLES; i++) {
    let sUv = in.uv + stepUv * (f32(i) + jitter);
    let inBounds = sUv.x >= 0.0 && sUv.x <= 1.0 && sUv.y >= 0.0 && sUv.y <= 1.0;
    if (inBounds) {
      let px = clamp(vec2<i32>(sUv * depthDimsF), vec2<i32>(0), depthMaxI);
      let d = textureLoad(depthTex, px, 0);
      // Reversed-Z: 0.0 is open sky/horizon (passes sunlight); > 1e-5 is occluding ridge/tree/mullion.
      let skyOpen = select(0.0, 1.0, d <= 1e-5);
      accum += skyOpen * weight;
    }
    weightSum += weight;
    weight *= decay;
  }

  let occ = accum / max(weightSum, 1e-4);
  if (occ <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Softly attenuate shafts directly on close foreground occluders while letting shafts stream
  // gently across silhouette edges and valleys.
  let centerPx = clamp(vec2<i32>(in.uv * depthDimsF), vec2<i32>(0), depthMaxI);
  let centerDepth = textureLoad(depthTex, centerPx, 0);
  let fgScale = select(0.58, 1.0, centerDepth <= 1e-5);

  let scalar = min(occ * mie * strength * viewportFade * fgScale * 0.72, ss.tint.w);
  let col = min(ss.tint.xyz * scalar, vec3<f32>(ss.tint.w));
  return vec4<f32>(col, 0.0);
}
