// Signal fires seen from far away: warm points on the arch (`?flags=signal-fires`, design 52).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL and the FIRE_* constants in pass.ts.
// Near fires are not drawn here: the pass hands them to the hearth effect.

struct FireUniforms {
  // x, y: camera along and across the ring, metres from the anchor; z: camera height; w: ring radius
  cam: vec4<f32>,
  // x: point radius in pixels; yzw: unused
  look: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fires: FireUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

// Deep orange firelight (1.0, 0.38, 0.08), scaled so its luminance is 1.
const FIRE_COLOUR: vec3<f32> = vec3<f32>(2.04, 0.775, 0.163);

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) q: vec2<f32>,
  @location(1) @interpolate(flat, either) brightness: f32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @location(0) inst: vec4<f32>) -> VOut {
  var out: VOut;
  // Outside the clip volume: the point is dropped unless everything below holds.
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.q = vec2<f32>(0.0);
  out.brightness = 0.0;

  let brightness = clamp(inst.w, 0.0, 1.0);
  if (!(brightness > 0.0)) {
    return out;
  }
  // The flame sits a little above the ground.
  let rel = cylinderCamRelPos(
    inst.x - fires.cam.x,
    inst.y - fires.cam.y,
    inst.z + 1.0,
    fires.cam.z,
    fires.cam.w,
  );
  let centre = frame.viewProj * vec4<f32>(rel, 1.0);
  if (!(centre.w > 1e-6 && centre.w <= 1e20)) {
    return out;
  }
  let ndc = centre.xyz / centre.w;
  if (!(abs(ndc.x) <= 1.02 && abs(ndc.y) <= 1.02)) {
    return out;
  }

  // Hidden when something clearly nearer was drawn at that pixel (reversed Z: nearer is larger;
  // the sky is 0). The margin keeps the ground the fire stands on from hiding it.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x > 0 && dims.y > 0) {
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    let px = clamp(vec2<i32>(uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
    if (textureLoad(depthTex, px, 0) > ndc.z * 1.25 + 1e-12) {
      return out;
    }
  }

  let q = vec2<f32>(select(-1.0, 1.0, (vid & 1u) != 0u), select(-1.0, 1.0, (vid & 2u) != 0u));
  let radiusPx = max(fires.look.x, 1.0) * (1.0 + 0.6 * brightness);
  let offset = q * radiusPx * 2.0 * frame.viewport.zw;
  out.pos = vec4<f32>((ndc.xy + offset) * centre.w, centre.z, centre.w);
  out.q = q;
  out.brightness = brightness;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.q, in.q);
  let falloff = exp(-3.5 * r2) * (1.0 - smoothstep(0.7, 1.0, r2));
  // A fixed brightness on screen whatever the exposure: divide the exposure back out.
  let exposure = select(1.0, frame.exposure.x, frame.exposure.x > 1e-6 && frame.exposure.x <= 1e20);
  // Full at night (and in an eclipse), faint in daylight.
  let day = mix(1.0, FIRE_DAY_FAINT, clamp(frame.sunDir.w, 0.0, 1.0));
  let luminance = FIRE_PEAK * in.brightness * falloff * day / exposure;
  // Alpha 0 with premultiplied blending: light is added, nothing is covered.
  return vec4<f32>(FIRE_COLOUR * luminance, 0.0);
}
