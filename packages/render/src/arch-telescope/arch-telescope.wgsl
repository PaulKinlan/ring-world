// The arch telescope eyepiece (idea G4, design 54). One triangle over the eyepiece's square;
// everything outside the circle is discarded. Behind: the scene itself, magnified. In the
// middle: the far place's patch, lit by the light at that place and seen through the air.

struct Telescope {
  // xy: eyepiece centre (px), z: radius (px), w: zoom
  inset: vec4<f32>,
  // xy: where the aim is in the scene copy (px), z: 1 / copy size, w: 1 when there is a copy
  copy: vec4<f32>,
  // Patch texture coordinates per radian of aim: xy for a step right, zw for a step up.
  footprint: vec4<f32>,
  // xy: patch texture coordinates of the aim, z: 1 when there is a patch, w: radians from
  // the middle of the eyepiece to its edge
  aim: vec4<f32>,
  // xyz: direction to the star at the far place, in its own (s, u, h) frame; w: star visible 0..1
  farSun: vec4<f32>,
  // x: sky light at the far place 0..1, y: haze 0..1, z: slope range, w: unused
  farLight: vec4<f32>,
  // rgb: atmosphere tint
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> scope: Telescope;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var sceneCopy: texture_2d<f32>;
@group(0) @binding(4) var patchAlbedo: texture_2d<f32>;
@group(0) @binding(5) var patchAux: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

// The far arch's own shading terms (sky.wgsl), so the patch joins the arch round it.
const AMBIENT_FLOOR: f32 = 0.06;
const SUN_SCALE: f32 = 2.55;
const SKY_BOUNCE: f32 = 0.07;
const NIGHT_FILL: vec3<f32> = vec3<f32>(0.008, 0.011, 0.018);

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let d = (pos.xy - scope.inset.xy) / max(scope.inset.z, 1.0);
  let r2 = dot(d, d);
  if (r2 > 1.0) {
    discard;
  }

  // The scene behind, magnified round the aim. Without a copy of the scene (the lighter
  // graphics levels keep none) the picture itself shows through, unmagnified, and only
  // the far place and the rim are drawn over it.
  let tint = scope.tint.rgb;
  let hasScene = scope.copy.w > 0.5;
  var backdrop = tint * 0.05 * (0.2 + scope.farLight.x) + NIGHT_FILL;
  if (hasScene) {
    let px = scope.copy.xy + d * scope.inset.z / max(scope.inset.w, 1.0);
    backdrop = textureSampleLevel(sceneCopy, linearSampler, px * scope.copy.z, 0.0).rgb;
  }
  var airlight = backdrop;
  if (hasScene) {
    airlight = textureSampleLevel(sceneCopy, linearSampler, scope.copy.xy * scope.copy.z, 0.0).rgb;
  }
  var col = backdrop;
  var cover = select(0.0, 1.0, hasScene);

  if (scope.aim.z > 0.5) {
    // Screen y runs down; aim "up" is up.
    let a = vec2<f32>(d.x, -d.y) * scope.aim.w;
    let uv = scope.aim.xy + scope.footprint.xy * a.x + scope.footprint.zw * a.y;
    let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    if (edge > 0.0) {
      // A patch smaller than the texture fills its corner (farLight.w of it each way).
      let tuv = uv * scope.farLight.w;
      let albedo = textureSampleLevel(patchAlbedo, linearSampler, tuv, 0.0);
      let aux = textureSampleLevel(patchAux, linearSampler, tuv, 0.0);
      let slope = (aux.rg * 255.0 - 128.0) / 127.0 * scope.farLight.z;
      let n = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));
      let sunDir = scope.farSun.xyz;
      let sunVisible = scope.farSun.w;
      let skyLight = scope.farLight.x;
      let star = frame.sunColor.rgb;
      let ndl = max(dot(n, sunDir), 0.0);
      let diffuse = sunVisible * (AMBIENT_FLOOR + (1.0 - AMBIENT_FLOOR) * ndl);
      let bounce = skyLight * SKY_BOUNCE * mix(vec3<f32>(0.55, 0.72, 1.0), tint, 0.5);
      var ground = albedo.rgb * (star * diffuse * SUN_SCALE + star * bounce + NIGHT_FILL);
      // Cloud over the place: lit from above by the same star, grey at night.
      let cloudLit = star * (sunVisible * max(sunDir.z, 0.0) * 1.9 + skyLight * 0.12) + NIGHT_FILL * 2.0;
      ground = mix(ground, cloudLit * 0.82, aux.b * 0.85);
      // The air between: toward the colour the sky shows at the centre of the eyepiece.
      // One even colour, not the magnified scene, which at high zoom is a few big pixels.
      ground = mix(ground, airlight, scope.farLight.y);
      // Fade into the arch at the patch's edge and where the ring ends.
      let join = smoothstep(0.0, 0.07, edge) * aux.a;
      col = mix(backdrop, ground, join);
      cover = max(cover, join);
    }
  }

  // The eyepiece: a soft dark rim.
  let rim = smoothstep(0.80, 1.0, r2);
  col = col * (1.0 - 0.92 * rim);
  cover = max(cover, rim);
  // Premultiplied: where nothing covers, the picture underneath stays.
  return vec4<f32>(col * cover, cover);
}
