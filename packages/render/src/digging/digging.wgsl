// M2 edited terrain-volume shader (`docs/tasks/m2-digging-mesh.md`, behind `?flags=digging`).
// Composed in `pass.ts` after `FRAME_UNIFORMS_WGSL`, `CYLINDER_MATH_WGSL`, `OCTAHEDRAL_WGSL`,
// `ambient-at.wgsl`, and `shadow-at.wgsl`.
// Uses chunk-local float32 positions anchored to float64 camera-relative origins (`deltaPosS`)
// bent onto the inner cylinder via `cylinderCamRelPos`, triplanar micro-detail so vertical
// shaft walls and overhangs never stretch, and a smooth dark low-roughness look for exposed
// unbreakable foundation substrate (`DIG_FOUNDATION_FLAG = 0x80u`).

struct ChunkInstance {
  // xyz: chunk origin relative to camera in (ds, du) and absolute elevation h (m); w: > 0 enables seam-grid overlay.
  relOrigin: vec4<f32>,
  // xyz: chunk origin wrapped modulo 256 m in (s, u, h) for seamless great-ring triplanar coords.
  worldMod: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> palette: array<vec4<f32>, 16>;
@group(0) @binding(2) var<storage, read> chunks: array<ChunkInstance>;

struct VIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec4<f32>,
  @location(2) packedMat: u32,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) localNormal: vec3<f32>,
  @location(3) triCoord: vec3<f32>,
  @location(4) albedoRough: vec4<f32>,
  @location(5) foundationWeight: f32,
};

@vertex
fn vs(in: VIn, @builtin(instance_index) instanceIndex: u32) -> VOut {
  let inst = chunks[instanceIndex];
  let ds = inst.relOrigin.x + in.localPos.x;
  let du = inst.relOrigin.y + in.localPos.y;
  let h = inst.relOrigin.z + in.localPos.z;
  let localLen2 = dot(in.localNormal.xyz, in.localNormal.xyz);
  let localN = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.localNormal.xyz * inverseSqrt(max(localLen2, 1e-12)),
    localLen2 > 1e-10,
  );
  let camRelPos = cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);
  let worldN = normalize(cylinderRotateNormal(localN, ds, frame.ring.x));

  let matByte = in.packedMat & 0xffu;
  let matId = min(matByte & 0x7fu, 15u);
  let isFoundation = select(0.0, 1.0, (matByte & 0x80u) != 0u);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.worldNormal = worldN;
  out.localNormal = localN;
  out.triCoord = inst.worldMod.xyz + in.localPos;
  out.albedoRough = palette[matId];
  out.foundationWeight = isFoundation;
  return out;
}

// Fast branchless parabolic sine approximation in [-1, 1] (zero hardware trig instructions).
fn fastSin(x: f32) -> f32 {
  let u = fract(x * 0.15915494) * 2.0 - 1.0;
  return 4.0 * u * (1.0 - abs(u));
}

fn digPlaneGrain(p: vec2<f32>) -> f32 {
  let a = fastSin(p.x * 1.73 + p.y * 1.19);
  let b = fastSin(p.x * 2.87 - p.y * 3.41 + a * 0.85 + 1.5707963);
  return 0.5 + 0.28 * a + 0.22 * b;
}

fn digTriplanarGrain(coord: vec3<f32>, localN: vec3<f32>) -> f32 {
  let w2 = localN * localN;
  let w = w2 / max(w2.x + w2.y + w2.z, 1e-5);
  var grain = 0.0;
  if (w.x > 0.02) {
    grain += digPlaneGrain(coord.yz) * w.x;
  }
  if (w.y > 0.02) {
    grain += digPlaneGrain(coord.xz) * w.y;
  }
  if (w.z > 0.02) {
    grain += digPlaneGrain(coord.xy) * w.z;
  }
  if (w.z < 0.98) {
    let strata = fastSin(coord.z * 2.9 + grain * 2.1) * 0.5 + 0.5;
    return mix(grain, grain * 0.56 + strata * 0.44, 1.0 - w.z);
  }
  return grain;
}

fn digSurfaceRoughness(in: VOut) -> f32 {
  let foundationMask = smoothstep(0.35, 0.65, in.foundationWeight);
  if (foundationMask >= 0.999) {
    return 0.30;
  }
  let grain = digTriplanarGrain(in.triCoord, in.localNormal);
  let terrainRough = clamp(in.albedoRough.a + (grain - 0.5) * 0.14, 0.32, 0.98);
  return mix(terrainRough, 0.30, foundationMask);
}

fn shadeDigFragment(in: VOut) -> vec3<f32> {
  let N = normalize(in.worldNormal);
  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-10));
  let distM = distSq * invDist;
  let L = frame.sunDir.xyz;

  // Dark, smooth unbreakable structural foundation datum (design 10): skip rock grain / panel
  // math on pure pixels to avoid wasted triplanar work in exposed craters.
  let foundationMask = smoothstep(0.35, 0.65, in.foundationWeight);
  var albedo: vec3<f32>;
  var roughness: f32;
  var f0: f32;
  if (foundationMask >= 0.999) {
    let seamCell = abs(fract(in.triCoord.xy * 0.25) - 0.5);
    let panelEdge = smoothstep(0.455, 0.495, max(seamCell.x, seamCell.y));
    albedo = mix(vec3<f32>(0.042, 0.050, 0.064), vec3<f32>(0.088, 0.104, 0.128), panelEdge);
    roughness = 0.30;
    f0 = 0.065;
  } else {
    let grain = digTriplanarGrain(in.triCoord, in.localNormal);
    let terrainAlbedo = in.albedoRough.rgb * (0.82 + grain * 0.30);
    let terrainRough = clamp(in.albedoRough.a + (grain - 0.5) * 0.12, 0.32, 0.98);
    if (foundationMask > 0.001) {
      let seamCell = abs(fract(in.triCoord.xy * 0.25) - 0.5);
      let panelEdge = smoothstep(0.455, 0.495, max(seamCell.x, seamCell.y));
      let foundationAlbedo = mix(vec3<f32>(0.042, 0.050, 0.064), vec3<f32>(0.088, 0.104, 0.128), panelEdge);
      albedo = mix(terrainAlbedo, foundationAlbedo, foundationMask);
      roughness = mix(terrainRough, 0.30, foundationMask);
      f0 = mix(0.025, 0.065, foundationMask);
    } else {
      albedo = terrainAlbedo;
      roughness = terrainRough;
      f0 = 0.025;
    }
  }

  let ndl = max(dot(N, L), 0.0);
  let sunRad = frame.sunColor.rgb * frame.sunDir.w;
  var direct = vec3<f32>(0.0);
  if (ndl > 0.0 && frame.sunDir.w > 0.0) {
    let V = -in.camRelPos * invDist;
    let Hsum = L + V;
    let Hlen2 = dot(Hsum, Hsum);
    let H = select(N, Hsum * inverseSqrt(max(Hlen2, 1e-12)), Hlen2 > 1e-10);
    let ndh = max(dot(N, H), 0.0);
    let shininess = mix(48.0, 4.0, roughness * roughness);
    let specDenom = shininess - shininess * ndh + 1.0;
    let specLobe = ndh / (specDenom * specDenom);
    let specNorm = (shininess + 2.0) * (1.0 / 25.132741);
    let shadow = shadowAt(in.camRelPos, N);
    direct = (albedo * ndl + vec3<f32>(f0 * specLobe * specNorm)) * sunRad * shadow;
  }

  let upFactor = N.z * 0.5 + 0.5;
  let skyFill = vec3<f32>(0.16, 0.22, 0.32);
  let groundBounce = vec3<f32>(0.055, 0.052, 0.048);
  let hemi = mix(groundBounce, skyFill, upFactor) * (0.35 + 0.65 * frame.sunDir.w);

  let screenUv = in.pos.xy * frame.internalSize.zw;
  let ao = ambientAt(screenUv, 1.0, distM);

  return albedo * hemi * ao + direct;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  return vec4<f32>(shadeDigFragment(in), 1.0);
}

@fragment
fn fsDebug(in: VOut) -> @location(0) vec4<f32> {
  var color = shadeDigFragment(in);
  let fw1 = max(fwidth(in.triCoord), vec3<f32>(1e-4));
  let g1 = abs(fract(in.triCoord - 0.5) - 0.5);
  let vLine = 1.0 - min(min(min(g1.x / fw1.x, g1.y / fw1.y), g1.z / fw1.z), 1.0);
  let g16 = abs(fract(in.triCoord.xy * (1.0 / 16.0) - 0.5) - 0.5);
  let fw16 = fw1.xy * (1.0 / 16.0);
  let cLine = 1.0 - min(min(g16.x / fw16.x, g16.y / fw16.y), 1.0);
  color = mix(color, vec3<f32>(0.25, 0.78, 0.92), vLine * 0.45);
  color = mix(color, vec3<f32>(1.0, 0.72, 0.18), cLine * 0.85);
  return vec4<f32>(color, 1.0);
}

struct PrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@fragment
fn fsPrepass(in: VOut) -> PrepassOut {
  let N = normalize(in.worldNormal);
  let roughness = digSurfaceRoughness(in);

  // Unjittered static motion vector matching `packages/render/src/terrain/pass.ts`.
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  let prevClip = frame.prevViewProj * vec4<f32>(in.camRelPos, 1.0);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (prevClip.w > 1e-6) {
    let prevNdc = prevClip.xy / prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }

  var out: PrepassOut;
  // Flag byte 1 = opaque terrain land (shared convention with TerrainPass).
  out.normalRoughness = vec4<f32>(octEncode(N), roughness, 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}
