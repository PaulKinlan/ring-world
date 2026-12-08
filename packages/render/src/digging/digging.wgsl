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
  @location(6) @interpolate(flat) debugGrid: f32,
};

@vertex
fn vs(in: VIn, @builtin(instance_index) instanceIndex: u32) -> VOut {
  let inst = chunks[instanceIndex];
  let ds = inst.relOrigin.x + in.localPos.x;
  let du = inst.relOrigin.y + in.localPos.y;
  let h = inst.relOrigin.z + in.localPos.z;
  let localLen = length(in.localNormal.xyz);
  let localN = select(vec3<f32>(0.0, 0.0, 1.0), in.localNormal.xyz / localLen, localLen > 1e-5);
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
  out.debugGrid = inst.relOrigin.w;
  return out;
}

fn digHash2(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(0.1031, 0.1030));
  let d = dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * d);
}

fn digValueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = digHash2(i);
  let b = digHash2(i + vec2<f32>(1.0, 0.0));
  let c = digHash2(i + vec2<f32>(0.0, 1.0));
  let d = digHash2(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn digTriplanarGrain(coord: vec3<f32>, localN: vec3<f32>) -> f32 {
  let an = abs(localN);
  let w0 = an * an * an * an;
  let w = w0 / max(w0.x + w0.y + w0.z, 1e-5);
  let nX = digValueNoise(coord.yz * 1.15) * 0.65 + digValueNoise(coord.yz * 4.3) * 0.35;
  let nY = digValueNoise(coord.xz * 1.15) * 0.65 + digValueNoise(coord.xz * 4.3) * 0.35;
  let nZ = digValueNoise(coord.xy * 1.15) * 0.65 + digValueNoise(coord.xy * 4.3) * 0.35;
  let strata = sin(coord.z * 2.4 + (nX + nY) * 1.3) * 0.5 + 0.5;
  let grain = nX * w.x + nY * w.y + nZ * w.z;
  return mix(grain, grain * 0.72 + strata * 0.28, 1.0 - w.z);
}

fn digSurfaceRoughness(in: VOut) -> f32 {
  let grain = digTriplanarGrain(in.triCoord, normalize(in.localNormal));
  let terrainRough = clamp(in.albedoRough.a + (grain - 0.5) * 0.14, 0.28, 0.98);
  let foundationMask = smoothstep(0.35, 0.65, in.foundationWeight);
  return mix(terrainRough, 0.24, foundationMask);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldNormal);
  let localN = normalize(in.localNormal);
  let distM = length(in.camRelPos);
  let V = select(vec3<f32>(0.0, 0.0, 1.0), -in.camRelPos / distM, distM > 1e-5);
  let L = normalize(frame.sunDir.xyz);

  let grain = digTriplanarGrain(in.triCoord, localN);
  let terrainAlbedo = in.albedoRough.rgb * (0.86 + grain * 0.28);
  let terrainRough = clamp(in.albedoRough.a + (grain - 0.5) * 0.14, 0.28, 0.98);

  // Dark, smooth unbreakable structural foundation datum (design 10).
  let seamCell = abs(fract(in.triCoord.xy * 0.25) - 0.5);
  let panelEdge = smoothstep(0.45, 0.495, max(seamCell.x, seamCell.y));
  let foundationAlbedo = mix(vec3<f32>(0.042, 0.049, 0.062), vec3<f32>(0.072, 0.084, 0.104), panelEdge);
  let foundationMask = smoothstep(0.35, 0.65, in.foundationWeight);

  let albedo = mix(terrainAlbedo, foundationAlbedo, foundationMask);
  let roughness = mix(terrainRough, 0.24, foundationMask);
  let f0 = mix(0.03, 0.09, foundationMask);

  let ndl = max(dot(N, L), 0.0);
  let H = normalize(L + V);
  let ndh = max(dot(N, H), 0.0);
  let shininess = mix(96.0, 6.0, roughness * roughness);
  let specNorm = (shininess + 2.0) * (1.0 / 25.132741);
  let sunRad = frame.sunColor.rgb * frame.sunDir.w;

  let upFactor = clamp(N.z * 0.5 + 0.5, 0.0, 1.0);
  let skyFill = vec3<f32>(0.18, 0.24, 0.34);
  let groundBounce = vec3<f32>(0.07, 0.065, 0.06);
  let hemi = mix(groundBounce, skyFill, upFactor) * (0.35 + 0.65 * frame.sunDir.w);

  let screenUv = in.pos.xy * frame.internalSize.zw;
  let ao = ambientAt(screenUv, 1.0, distM);
  let shadow = shadowAt(in.camRelPos, N);

  let diffuse = albedo * sunRad * ndl;
  let spec = vec3<f32>(f0) * sunRad * pow(ndh, shininess) * specNorm * select(0.0, 1.0, ndl > 0.0);
  var color = albedo * hemi * ao + (diffuse + spec) * shadow;
  let fw1 = max(fwidth(in.triCoord), vec3<f32>(1e-4));
  let fw16 = max(fwidth(in.triCoord.xy * (1.0 / 16.0)), vec2<f32>(1e-4));
  if (in.debugGrid > 0.5) {
    let g1 = abs(fract(in.triCoord - 0.5) - 0.5);
    let vLine = 1.0 - min(min(min(g1.x / fw1.x, g1.y / fw1.y), g1.z / fw1.z), 1.0);
    let g16 = abs(fract(in.triCoord.xy * (1.0 / 16.0) - 0.5) - 0.5);
    let cLine = 1.0 - min(min(g16.x / fw16.x, g16.y / fw16.y), 1.0);
    color = mix(color, vec3<f32>(0.25, 0.78, 0.92), vLine * 0.45);
    color = mix(color, vec3<f32>(1.0, 0.72, 0.18), cLine * 0.85);
  }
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
