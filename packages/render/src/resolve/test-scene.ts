// A high-contrast test scene for the temporal resolve: everything that aliases
// (docs/tasks/render-taa.md, step 2). It is ray traced in the fragment shader with one
// sample at each pixel centre and no filtering at all, so every edge and pattern is as
// jagged as it can be, and it writes exactly what the real frame gives the resolve:
// HDR colour, reversed-Z depth and (optionally) motion vectors.
//
// What is in it, and what each thing is there to show:
//   - a black and white checker floor to the horizon: moire and shimmer in perspective;
//   - thin bright lines on the floor, 4 cm wide: sub-pixel lines that crawl;
//     (both fade to their mean where they are far finer than an output pixel, as a
//     mip-mapped texture does, so the reference image can resolve all there is)
//   - a zone plate on a wall: every spatial frequency up to far past the pixel grid;
//   - a row of poles 2.4 cm thick: sub-pixel geometry edges against the sky;
//   - a small very bright lamp and a star disc: HDR values that must not flicker or bleed;
//   - a red ball that moves by itself: needs motion vectors (camera reprojection from
//     depth is wrong for it), and uncovers the floor behind it as it goes.
//
// The same shader makes the reference image: with `flags.y` = n it averages n x n
// samples per pixel, which is what a perfect anti-aliasing filter would give.
//
// FRAME_UNIFORMS_WGSL goes in front (harness.ts). The camera is at the origin of the
// space the matrices work in; `scene.camera.xyz` is where that is in the scene.

export const TEST_SCENE_WGSL = /* wgsl */ `
struct SceneParams {
  camera: vec4<f32>,     // xyz: camera position in the scene (m); w: time (s)
  mover: vec4<f32>,      // xyz: centre of the moving ball now; w: its radius (m)
  moverPrev: vec4<f32>,  // xyz: its centre last frame
  // x: motion vectors: 0 = none (the "unwritten" marker everywhere), 1 = everything,
  //    2 = the moving ball only (what a frame looks like when static passes write none)
  // y: samples per side for the reference image (1 = one sample at the pixel centre)
  // z: target width (px); w: target height (px)
  flags: vec4<f32>,
  // x: the angle one pixel of the *output* covers (rad). Patterns fade to their mean
  //    where they get much finer than that, as a mip-mapped texture would, so that the
  //    scene holds nothing the reference image cannot resolve either.
  detail: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> scene: SceneParams;

const SUN_DIR: vec3<f32> = vec3<f32>(0.5121, 0.3841, 0.7682);
const MOTION_UNWRITTEN: f32 = 2.0;
const POLES: i32 = 14;

struct Hit {
  color: vec3<f32>,
  t: f32,        // distance along the ray (m); negative for the sky
  mover: f32,    // 1 when the moving ball was hit
};

struct SceneOut {
  @location(0) color: vec4<f32>,
  @location(1) motion: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

fn sky(rd: vec3<f32>) -> vec3<f32> {
  let up = clamp(rd.z, 0.0, 1.0);
  var c = mix(vec3<f32>(0.75, 0.86, 1.0) * 1.4, vec3<f32>(0.12, 0.28, 0.75), pow(up, 0.45));
  // The star: a hard-edged disc far brighter than anything else.
  if (dot(rd, SUN_DIR) > 0.99985) {
    c = vec3<f32>(3000.0, 2800.0, 2400.0);
  }
  return c;
}

fn lit(albedo: vec3<f32>, n: vec3<f32>) -> vec3<f32> {
  let sun = max(dot(n, SUN_DIR), 0.0) * 3.2;
  let amb = 0.35 + 0.25 * n.z;
  return albedo * (vec3<f32>(1.0, 0.96, 0.9) * sun + vec3<f32>(0.55, 0.7, 1.0) * amb);
}

// t is the distance to the point and h the camera's height over the floor.
fn floorColor(p: vec3<f32>, t: f32, h: f32) -> vec3<f32> {
  let px = scene.detail.x;
  let cell = floor(p.xy / 0.5);
  let check = abs(cell.x + cell.y) % 2.0;
  // The angle a 0.5 m square covers along the line of sight shrinks with distance
  // squared. Down to a quarter of an output pixel it is drawn as it is; below an eighth
  // it is its mean.
  let cellAngle = 0.5 * h / (t * t);
  let keep = smoothstep(0.125, 0.25, cellAngle / px);
  var c = lit(vec3<f32>(mix(0.465, mix(0.03, 0.9, check), keep)), vec3<f32>(0.0, 0.0, 1.0));
  // Bright lines every 8 m, 4 cm wide. Thinner than an eighth of a pixel they dim
  // instead of getting thinner.
  let g = abs(fract(p.xy / 8.0 + 0.5) - 0.5) * 8.0;
  let lineAngle = 0.04 / t;
  let halfWidth = max(0.02, 0.0625 * px * t);
  if (min(g.x, g.y) < halfWidth) {
    c = mix(c, vec3<f32>(9.0, 6.5, 1.5), clamp(lineAngle / (0.125 * px), 0.0, 1.0));
  }
  return c;
}

fn trace(ro: vec3<f32>, rd: vec3<f32>) -> Hit {
  var h = Hit(sky(rd), -1.0, 0.0);
  var best = 1e30;

  // Floor, z = 0.
  if (rd.z < -1e-6) {
    let t = -ro.z / rd.z;
    if (t > 0.0 && t < best) {
      best = t;
      h = Hit(floorColor(ro + rd * t, t, abs(ro.z)), t, 0.0);
    }
  }

  // Zone plate wall: the plane y = 14, x in -9..9, z in 0..10.
  if (abs(rd.y) > 1e-6) {
    let t = (14.0 - ro.y) / rd.y;
    let p = ro + rd * t;
    if (t > 0.0 && t < best && abs(p.x) < 9.0 && p.z > 0.0 && p.z < 10.0) {
      best = t;
      let q = vec2<f32>(p.x, p.z - 5.0);
      let v = 0.5 + 0.5 * cos(dot(q, q) * 9.0);
      h = Hit(lit(vec3<f32>(v), vec3<f32>(0.0, -1.0, 0.0)) + vec3<f32>(v * 0.6), t, 0.0);
    }
  }

  // Poles: vertical cylinders 1.2 cm in radius and 6 m tall, further and further away.
  let a = dot(rd.xy, rd.xy);
  if (a > 1e-9) {
    for (var i = 0; i < POLES; i++) {
      let c = vec2<f32>(5.0 + f32(i) * 3.5, -4.0 - f32(i) * 0.9);
      let oc = ro.xy - c;
      let b = dot(oc, rd.xy);
      let disc = b * b - a * (dot(oc, oc) - 0.012 * 0.012);
      if (disc > 0.0) {
        let t = (-b - sqrt(disc)) / a;
        let z = ro.z + rd.z * t;
        if (t > 0.0 && t < best && z > 0.0 && z < 6.0) {
          best = t;
          let n = vec3<f32>((oc + rd.xy * t) / 0.012, 0.0);
          h = Hit(lit(vec3<f32>(0.95), n) + vec3<f32>(0.4), t, 0.0);
        }
      }
    }
  }

  // The lamp: a 5 cm ball, very bright.
  {
    let oc = ro - vec3<f32>(9.0, 3.0, 1.6);
    let b = dot(oc, rd);
    let disc = b * b - (dot(oc, oc) - 0.05 * 0.05);
    if (disc > 0.0) {
      let t = -b - sqrt(disc);
      if (t > 0.0 && t < best) {
        best = t;
        h = Hit(vec3<f32>(500.0, 380.0, 160.0), t, 0.0);
      }
    }
  }

  // The moving ball: red, with a small bright highlight.
  {
    let r = scene.mover.w;
    let oc = ro - scene.mover.xyz;
    let b = dot(oc, rd);
    let disc = b * b - (dot(oc, oc) - r * r);
    if (disc > 0.0) {
      let t = -b - sqrt(disc);
      if (t > 0.0 && t < best) {
        best = t;
        let n = (oc + rd * t) / r;
        let spec = pow(max(dot(reflect(rd, n), SUN_DIR), 0.0), 300.0) * 120.0;
        // Stripes fixed to the ball, so its surface has detail to keep sharp.
        let stripe = step(0.5, fract(n.z * 6.0));
        h = Hit(lit(mix(vec3<f32>(0.8, 0.05, 0.03), vec3<f32>(0.95), stripe), n) + vec3<f32>(spec), t, 1.0);
      }
    }
  }
  return h;
}

// The ray through a pixel position (px, +y down) of the target being drawn. invViewProj
// has this frame's jitter in it, so the ray is the jittered one.
fn rayThrough(px: vec2<f32>) -> vec3<f32> {
  let ndc = vec2<f32>(px.x / scene.flags.z * 2.0 - 1.0, 1.0 - px.y / scene.flags.w * 2.0);
  let p = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  return normalize(p.xyz / p.w);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> SceneOut {
  let ro = scene.camera.xyz;
  let n = max(i32(scene.flags.y), 1);
  var out: SceneOut;

  if (n > 1) {
    // Reference: the mean of n x n samples across the pixel.
    var sum = vec3<f32>(0.0);
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        let o = (vec2<f32>(f32(x), f32(y)) + 0.5) / f32(n) - 0.5;
        sum += trace(ro, rayThrough(pos.xy + o)).color;
      }
    }
    out.color = vec4<f32>(sum / f32(n * n), 1.0);
    out.motion = vec4<f32>(MOTION_UNWRITTEN, MOTION_UNWRITTEN, 0.0, 0.0);
    out.depth = 0.0;
    return out;
  }

  let rd = rayThrough(pos.xy);
  let h = trace(ro, rd);
  out.color = vec4<f32>(h.color, 1.0);

  // Position relative to the camera, homogeneous: w 0 for the sky (a direction).
  var rel = vec4<f32>(rd, 0.0);
  out.depth = 0.0;
  if (h.t > 0.0) {
    rel = vec4<f32>(rd * h.t, 1.0);
    let clip = frame.viewProj * rel;
    out.depth = clamp(clip.z / clip.w, 0.0, 1.0);
  }

  out.motion = vec4<f32>(MOTION_UNWRITTEN, MOTION_UNWRITTEN, 0.0, 0.0);
  let mode = scene.flags.x;
  if (mode > 0.5 && (mode < 1.5 || h.mover > 0.5)) {
    // Where the point is now, without jitter, and where it was last frame. The ball's
    // points were further back by how far it moved.
    let clip = frame.viewProj * rel;
    let now = clip.xy / clip.w - frame.jitter.xy;
    let was = rel - vec4<f32>((scene.mover.xyz - scene.moverPrev.xyz) * h.mover, 0.0);
    let prevClip = frame.prevViewProj * was;
    let prev = prevClip.xy / prevClip.w;
    // NDC to uv: x halves, y halves and flips.
    out.motion = vec4<f32>((now.x - prev.x) * 0.5, (prev.y - now.y) * 0.5, 0.0, 0.0);
  }
  return out;
}
`;

/** Where the moving ball is at a time, in the scene (m): it swings from side to side over the floor. */
export function moverPosition(
  timeS: number,
  out: [number, number, number],
): [number, number, number] {
  out[0] = 7.5;
  out[1] = 2.2 * Math.sin(timeS * 1.7);
  out[2] = 0.6 + 0.25 * Math.sin(timeS * 3.1);
  return out;
}

export const MOVER_RADIUS_M = 0.45;
