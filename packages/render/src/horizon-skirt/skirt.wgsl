// Procedural exponential polar horizon skirt displaced by OverviewData heights and curved onto
// the inner ring cylinder using the same cancellation-free sinc formula as terrain.wgsl.
// Expected prepends: FRAME_UNIFORMS_WGSL.

struct SkirtUniforms {
  // x: camSNorm [0, 1), y: camH (m), z: uMinRel (m), w: uMaxRel (m)
  cam: vec4<f32>,
  // x: invCircumferenceM, y: invHalfWidthM, z: camUNorm, w: waterLevelM
  ring: vec4<f32>,
  // x: innerM, y: logRatio, z: biasBaseM, w: biasSlope
  radial: vec4<f32>,
  // x: invWidth, y: invHeight, z: maxMip, w: hasAir
  tex: vec4<f32>,
  // xyz: atmosphere tintRGB, w: invOuterM
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> skirt: SkirtUniforms;
@group(0) @binding(2) var overviewAlbedo: texture_2d<f32>;
@group(0) @binding(3) var overviewHeights: texture_2d<f32>;
@group(0) @binding(4) var overviewSampler: sampler;

override ANGULAR_SEGS: u32 = 96u;
override RADIAL_RINGS: u32 = 24u;

const SKIRT_TWO_PI: f32 = 6.283185307179586;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) distNorm: f32,
};

fn skirtSincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let quad = vid / 6u;
  let corner = vid - quad * 6u;
  let ai0 = quad % ANGULAR_SEGS;
  let ri0 = quad / ANGULAR_SEGS;

  // Two CCW triangles per polar cell: (0,0)-(1,0)-(1,1) and (0,0)-(1,1)-(0,1) in (dr, da).
  var dr: u32 = 0u;
  var da: u32 = 0u;
  if (corner == 1u || corner == 2u || corner == 4u) {
    dr = 1u;
  }
  if (corner == 2u || corner == 4u || corner == 5u) {
    da = 1u;
  }

  let t = f32(ri0 + dr) / f32(RADIAL_RINGS);
  let r = skirt.radial.x * exp(t * skirt.radial.y);
  let angle = (f32(ai0 + da) / f32(ANGULAR_SEGS)) * SKIRT_TWO_PI;
  let ds = cos(angle) * r;
  let du = clamp(sin(angle) * r, skirt.cam.z, skirt.cam.w);

  let sNorm = fract(skirt.cam.x + ds * skirt.ring.x);
  let uNorm = clamp(skirt.ring.z + du * skirt.ring.y, -1.0, 1.0);
  let uv = vec2<f32>(sNorm, uNorm * 0.5 + 0.5);

  let rawH = textureSampleLevel(overviewHeights, overviewSampler, uv, 0.0).r;
  let waterMask = textureSampleLevel(overviewAlbedo, overviewSampler, uv, 0.0).a;
  let surfH = select(rawH, max(rawH, skirt.ring.w), waterMask > 0.5);
  let biasM = skirt.radial.z + r * skirt.radial.w;
  let finalH = surfH - biasM;

  let ringR = max(1000.0, frame.ring.x);
  let theta = ds / ringR;
  let halfTheta = 0.5 * theta;
  let s1 = skirtSincSafe(theta);
  let s2 = skirtSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let camH = skirt.cam.y;

  let camRelPos = vec3<f32>(
    ds * s1 - finalH * sinTheta,
    du,
    (finalH - camH) + ds * (s2 * sinHalf) - 2.0 * finalH * (sinHalf * sinHalf),
  );

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.uv = uv;
  out.distNorm = clamp(r * skirt.tint.w, 0.0, 1.0);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let lod = clamp(in.distNorm * skirt.tex.z * 0.75, 0.0, skirt.tex.z);
  let ov = textureSampleLevel(overviewAlbedo, overviewSampler, in.uv, lod);
  let albedo = ov.rgb;
  let waterMask = ov.a;

  // Approximate relief normal from overview height neighbours; fades smoothly over water.
  var slopeS: f32 = 0.0;
  var slopeU: f32 = 0.0;
  let reliefScale = 1.0 - waterMask;
  if (reliefScale > 0.01) {
    let invW = skirt.tex.x;
    let invH = skirt.tex.y;
    let hL = textureSampleLevel(overviewHeights, overviewSampler, in.uv - vec2<f32>(invW, 0.0), 0.0).r;
    let hR = textureSampleLevel(overviewHeights, overviewSampler, in.uv + vec2<f32>(invW, 0.0), 0.0).r;
    let hD = textureSampleLevel(overviewHeights, overviewSampler, in.uv - vec2<f32>(0.0, invH), 0.0).r;
    let hU = textureSampleLevel(overviewHeights, overviewSampler, in.uv + vec2<f32>(0.0, invH), 0.0).r;
    slopeS = clamp((hL - hR) * 0.00022, -0.45, 0.45) * reliefScale;
    slopeU = clamp((hD - hU) * 0.00022, -0.45, 0.45) * reliefScale;
  }

  let n = normalize(vec3<f32>(slopeS, slopeU, 1.0));
  let sunDir = frame.sunDir.xyz;
  let sunVis = max(frame.sunDir.w, 0.0);
  let ndl = max(dot(n, sunDir), 0.0);
  let skyLight = clamp(sunDir.z * 2.5 + 0.18, 0.0, 1.0) * sunVis;
  let sunTerm = frame.sunColor.rgb * (sunVis * (0.16 + 0.84 * ndl) * 1.1);
  let skyBounce = skirt.tint.xyz * (skyLight * 0.14 * skirt.tex.w);
  let nightFill = vec3<f32>(0.008, 0.011, 0.018);

  // Output un-hazed linear scene radiance matching TerrainPass so AtmospherePass applies haze once.
  let colour = albedo * (sunTerm + skyBounce + nightFill);
  return vec4<f32>(colour, 1.0);
}
