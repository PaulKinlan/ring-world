// A flash of light that runs both ways round the ring (`?flags=ring-pulse`, design 82).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL and the PULSE_* constants in pass.ts.
// Each instance is one half of the ring, a strip of the floor from the origin to the far side.

struct PulseUniforms {
  // x: camera along the ring, metres from the origin; y: camera u; z: camera height; w: ring radius
  cam: vec4<f32>,
  // x: half the ring's width (m); y: fraction of the trip so far; z: trip on screen (s); w: 1 for reduced motion
  shape: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> pulse: PulseUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

const PI: f32 = 3.14159265;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) theta: f32,
  @location(1) side: f32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  // Cubed, so the quads are short near the camera, where perspective stretches them.
  let t = f32(vid >> 1u) / PULSE_SEGMENTS;
  let theta = PI * t * t * t;
  let side = select(-1.0, 1.0, (vid & 1u) != 0u);
  let dir = select(-1.0, 1.0, iid == 0u);
  let rel = cylinderCamRelPos(
    dir * theta * pulse.cam.w - pulse.cam.x,
    side * pulse.shape.x - pulse.cam.y,
    0.0,
    pulse.cam.z,
    pulse.cam.w,
  );
  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.theta = theta;
  out.side = side;
  return out;
}

// Same as `ringPulseSeenAt` in model.ts.
fn seenAt(theta: f32) -> f32 {
  return theta / (2.0 * PI) + sin(0.5 * theta) / PI;
}

// Light left behind `age` seconds after the front was seen here: white, then gold, rose and blue.
// A short glow runs just ahead of the front, so it has no hard edge.
fn glow(age: f32) -> vec3<f32> {
  if (age <= 0.0) {
    return vec3<f32>(0.5, 0.36, 0.22) * exp(5.0 * age);
  }
  let front = smoothstep(-0.12, 0.1, age) * exp(-4.0 * age);
  let warm = exp(-1.1 * age) * smoothstep(0.0, 0.25, age);
  let cool = exp(-0.42 * age) * smoothstep(0.2, 1.6, age);
  return vec3<f32>(1.0, 0.96, 0.88) * front
    + vec3<f32>(0.62, 0.34, 0.16) * warm
    + vec3<f32>(0.12, 0.12, 0.34) * cool;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Hidden by anything clearly nearer (reversed Z: nearer is larger; the sky is 0).
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let scene = textureLoad(depthTex, px, 0);

  let x = pulse.shape.y;
  let playS = pulse.shape.z;
  var light: vec3<f32>;
  if (pulse.shape.w > 0.5) {
    // Reduced motion: the whole arch brightens and fades once, and nothing travels.
    let swell = sin(PI * clamp(x, 0.0, 1.0));
    light = vec3<f32>(0.62, 0.48, 0.34) * swell * swell;
  } else {
    light = glow((x - seenAt(in.theta)) * playS) + glow((x - seenAt(2.0 * PI - in.theta)) * playS);
  }

  let radiusM = pulse.cam.w;
  let near = smoothstep(0.0, min(4000.0, 0.12 * radiusM), in.theta * radiusM);
  let edge = 1.0 - 0.5 * smoothstep(0.8, 1.0, abs(in.side));
  let visible = select(1.0, 0.0, scene > in.pos.z * 1.25 + 1e-12);
  // A fixed brightness on screen whatever the exposure: divide the exposure back out.
  let exposure = select(1.0, frame.exposure.x, frame.exposure.x > 1e-6 && frame.exposure.x <= 1e20);
  let sun = clamp(frame.sunDir.w, 0.0, 1.0);
  let gain = PULSE_PEAK * near * edge * visible;
  // At night the light is only added. By day the haze is already near white, so the pulse also
  // takes some of it away, and its gold shows.
  let cover = PULSE_DAY_COVER * sun * min(1.0, gain * max(light.r, light.b));
  return vec4<f32>(light * (gain * mix(1.0, PULSE_DAY_GAIN, sun) / exposure), cover);
}
