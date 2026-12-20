// Instanced tree mesh shader for Band 0 (LOD 0 full) and Band 1 (LOD 1 simplified).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and TREE_LIGHTING_WGSL.

const BASE_OFFSET: u32 = 640u;

struct TreeParams {
  // x: wrapped simulation time (s), y: wind amplitude multiplier, zw: reserved
  wind: vec4<f32>,
};

struct SpeciesColor {
  bark: vec4<f32>,
  leafA: vec4<f32>,
  leafB: vec4<f32>,
  // rgb: autumn colour (linear RGB), a: 1.0 deciduous / 0.0 evergreen
  autumn: vec4<f32>,
};

struct SpeciesPalette {
  entries: array<SpeciesColor, 64>,
};

struct VisibleTree {
  posScale: vec4<f32>,
  yawTintFadePhase: vec4<f32>,
};

struct DrawBucket {
  // x: bucketIndex (0..255; bit 6 set for LOD 1 simplified buckets), y: speciesIndex (0..63), z: variantSlot (0..63), w: reserved
  ids: vec4<u32>,
  // x: heightM, y: radiusM, z: boundHalfExtentM, w: reserved
  dims: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> treeParams: TreeParams;
@group(0) @binding(2) var<uniform> palette: SpeciesPalette;
@group(0) @binding(3) var<storage, read> counters: array<u32>;
@group(0) @binding(4) var<storage, read> visibleInstances: array<VisibleTree>;
@group(0) @binding(5) var<storage, read> visibleAux: array<vec4<f32>>;

@group(1) @binding(0) var<uniform> bucket: DrawBucket;

struct VIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  // x: 0 bark / 1 leaf, y: sway weight 0..1 (0 locked at trunk base)
  @location(2) attrs: vec2<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) shadedAlbedo: vec3<f32>,
  // x: isLeaf, y: precomputed backScatter
  @location(2) shadeData: vec2<f32>,
  @location(4) @interpolate(flat, either) fadeCode: f32,
  // xyz: object-space leaf tuft cell coord, w: leaf retention threshold (1.0 = keep all)
  @location(5) leafCellAndKeep: vec4<f32>,
  // xyz: unit vector toward camera, w: distance in metres
  @location(6) viewDirDist: vec4<f32>,
};

struct TreeMeshGeom {
  inst: VisibleTree,
  aux0: vec4<f32>,
  aux1: vec4<f32>,
  camRelPos: vec3<f32>,
  worldNormal: vec3<f32>,
  baseLs: f32,
  baseLu: f32,
  lh: f32,
  sway: f32,
};

fn computeTreeMeshGeom(in: VIn, instIdx: u32) -> TreeMeshGeom {
  let base = counters[BASE_OFFSET + bucket.ids.x];
  let absIdx = base + instIdx;
  let inst = visibleInstances[absIdx];
  let aux0 = visibleAux[absIdx * 2u];
  let aux1 = visibleAux[absIdx * 2u + 1u];
  let scale = inst.posScale.w;
  let phase = inst.yawTintFadePhase.w;

  // Orientation-preserving map (det = +1) from TreeMesh Y-up to ring tangent Z-up, then yaw.
  let hx = in.position.x * scale;
  let hy = -in.position.z * scale;
  let lh = in.position.y * scale;
  let cy = aux0.x;
  let sy = aux0.y;
  let baseLs = hx * cy - hy * sy;
  let baseLu = hx * sy + hy * cy;
  var ls = baseLs;
  var lu = baseLu;

  // Wind sway driven strictly by attrs.y (trunk base stays pinned at attrs.y = 0).
  // Skip sub-pixel leaf flutter on Band 1 (LOD 1 distant simplified meshes: bit 6 set).
  let sway = clamp(in.attrs.y, 0.0, 1.0);
  if (sway > 0.0 && treeParams.wind.y > 0.0) {
    let t = treeParams.wind.x;
    let amp = treeParams.wind.y * max(0.4, scale * (bucket.dims.x * 0.06));
    let bend = sway * sqrt(sway);
    let primary = aux0.z * bend;
    let secondary = cos(t * 1.87 + phase * 1.7 + lh * 0.22) * (0.13 * amp * sway * sway);
    var flutter = 0.0;
    if ((bucket.ids.x & 64u) == 0u && in.attrs.x > 0.0) {
      flutter = sin(t * 4.3 + phase * 3.1 + in.position.x * 1.9 + in.position.z * 2.3) *
        (0.06 * treeParams.wind.y * sway * in.attrs.x);
    }
    ls += primary * 0.84 - secondary * 0.54 + flutter;
    lu += primary * 0.54 + secondary * 0.84 - flutter * 0.6;
  }

  let ds = inst.posScale.x + ls;
  let du = inst.posScale.y + lu;
  let h = inst.posScale.z + lh;

  // Share cylinder trig once across both position placement and normal rotation.
  let R = max(1000.0, frame.ring.x);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = treeSincSafe(theta);
  let s2 = treeSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let twoSinHalfSq = 2.0 * sinHalf * sinHalf;
  let cosTheta = 1.0 - twoSinHalfSq;
  let camRelPos = vec3<f32>(
    ds * s1 - h * sinTheta,
    du,
    (h - frame.cameraRing.z) + ds * (s2 * sinHalf) - h * twoSinHalfSq,
  );

  let nhx = in.normal.x;
  let nhy = -in.normal.z;
  let nTanX = nhx * cy - nhy * sy;
  let nTanY = nhx * sy + nhy * cy;
  let worldNormal = vec3<f32>(
    nTanX * cosTheta - in.normal.y * sinTheta,
    nTanY,
    nTanX * sinTheta + in.normal.y * cosTheta,
  );

  var geom: TreeMeshGeom;
  geom.inst = inst;
  geom.aux0 = aux0;
  geom.aux1 = aux1;
  geom.camRelPos = camRelPos;
  geom.worldNormal = worldNormal;
  geom.baseLs = baseLs;
  geom.baseLu = baseLu;
  geom.lh = lh;
  geom.sway = sway;
  return geom;
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  // Leaf membership is constant per triangle. Match vsPrepass before fetching an
  // instance or computing wind, cylinder position, lighting and seasonal colour.
  let spIdx = min(bucket.ids.y, 63u);
  let colors = palette.entries[spIdx];
  let isLeaf = clamp(in.attrs.x, 0.0, 1.0);
  let isDeciduous = colors.autumn.a;
  let leafKeepThresh = select(1.0, seasonLeaf(), isDeciduous > 0.5 && isLeaf > 0.5);
  var out: VOut;
  if (leafKeepThresh <= 0.01) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let g = computeTreeMeshGeom(in, instIdx);
  let inst = g.inst;
  let camRelPos = g.camRelPos;
  let worldNormal = g.worldNormal;
  var leafA = colors.leafA.rgb;
  var leafB = colors.leafB.rgb;
  if (isLeaf > 0.0 && (frame.season.y > 0.0 || frame.season.x < 1.0)) {
    if (isDeciduous > 0.5) {
      if (frame.season.y > 0.0) {
        let autA = colors.autumn.rgb * 0.88;
        let autB = min(colors.autumn.rgb * 1.12, vec3<f32>(1.0));
        leafA = seasonTurnTint(leafA, autA);
        leafB = seasonTurnTint(leafB, autB);
      }
    } else if (frame.season.x < 1.0) {
      // Evergreens keep their leaves and darken slightly as winter deepens (62).
      let winterDark = mix(1.0, 0.82, 1.0 - seasonLeaf());
      leafA *= winterDark;
      leafB *= winterDark;
    }
  }
  var albedo = shadeTreeVertexAlbedo(
    in.position,
    in.normal.y,
    bucket.dims.x,
    bucket.dims.y,
    isLeaf,
    clamp(inst.yawTintFadePhase.y, 0.0, 1.0),
    colors.bark.rgb,
    leafA,
    leafB,
  );
  if (frame.season.z > 0.0) {
    let normalUp = clamp(in.normal.y, 0.0, 1.0);
    let snowCover = seasonSnowOnFlat(normalUp, 1.0 - normalUp);
    let rootSnowCollar =
      (1.0 - smoothstep(-0.04, 0.35, g.lh)) *
      clamp(frame.season.z, 0.0, 1.0) *
      (1.0 - isLeaf) *
      0.75;
    let totalSnowW = max(snowCover * (0.85 * isLeaf + 0.35 * (1.0 - isLeaf)), rootSnowCollar);
    if (totalSnowW > 0.0) {
      albedo = mix(albedo, vec3<f32>(0.88, 0.91, 0.96), totalSnowW);
    }
  }
  let rawLuma = dot(albedo, vec3<f32>(0.2126, 0.7152, 0.0722));
  let distM = length(camRelPos);
  let distCalm = clamp((distM - 500.0) * (1.0 / 3500.0), 0.0, 0.22);
  let calmedAlbedo = mix(albedo, vec3<f32>(rawLuma), distCalm);
  let brightTrim = mix(1.0, 0.72, smoothstep(0.28, 0.52, rawLuma));
  let shadedAlbedo = calmedAlbedo * brightTrim;

  let viewDir = -camRelPos / max(distM, 1e-4);
  var backScatter = 0.0;
  if (isLeaf > 0.0) {
    let sunLen = length(frame.sunDir.xyz);
    let L = select(vec3<f32>(0.0, 0.0, 1.0), frame.sunDir.xyz / max(sunLen, 1e-6), sunLen > 1e-6);
    let bs = clamp(dot(viewDir, -L), 0.0, 1.0);
    backScatter = (bs * bs * bs) * isLeaf * 0.28;
  }

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = worldNormal;
  out.shadedAlbedo = shadedAlbedo;
  out.shadeData = vec2<f32>(isLeaf, backScatter);
  out.fadeCode = inst.yawTintFadePhase.z;
  out.leafCellAndKeep = vec4<f32>(
    in.position * 2.2 + vec3<f32>(inst.yawTintFadePhase.w * 7.13),
    leafKeepThresh,
  );
  out.viewDirDist = vec4<f32>(viewDir, distM);
  return out;
}

// Discard-free entry point for non-fading trees so hardware HSR and early-Z stay enabled.
@fragment
fn fsOpaque(in: VOut) -> @location(0) vec4<f32> {
  var frondN = in.worldNormal;
  var frondBack = in.shadeData.y;
  var frondTrans = 0.0;
  var duskBoost = vec3<f32>(0.0);
  let isLod0 = (bucket.ids.x & 64u) == 0u;
  if (isLod0) {
    let fm = frondMeta.entries[min(bucket.ids.y, 63u)];
    let fr = sampleFrondCardLod0(
      in.leafCellAndKeep.xy * 0.45,
      u32(clamp(fm.x + 0.5, 0.0, 3.0)),
      in.worldNormal,
      fm.y,
      fm.z,
      in.shadeData.x,
    );
    frondN = fr.normalPerturbed;
    frondBack += fr.transmission * 0.25;
    frondTrans = fr.transmission;
    duskBoost = in.shadedAlbedo * (fm.w * in.shadeData.x * mix(0.95, 0.22, clamp(frame.sunDir.w, 0.0, 1.0)));
  }
  duskBoost += shadeTreeCrownDetail(frondN, in.viewDirDist, in.shadeData.x, isLod0, frondTrans);
  return vec4<f32>(shadeTreeLit(in.shadedAlbedo, frondN, in.shadeData.x, frondBack) + duskBoost, 1.0);
}

// Dithered cross-fade & seasonal leaf-thinning entry point.
@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  var frondN = in.worldNormal;
  var frondBack = in.shadeData.y;
  var frondTrans = 0.0;
  var frondKeep = true;
  var duskBoost = vec3<f32>(0.0);
  let isLod0 = (bucket.ids.x & 64u) == 0u;
  if (isLod0) {
    let fm = frondMeta.entries[min(bucket.ids.y, 63u)];
    let fr = sampleFrondCardLod0(
      in.leafCellAndKeep.xy * 0.45,
      u32(clamp(fm.x + 0.5, 0.0, 3.0)),
      in.worldNormal,
      fm.y,
      fm.z,
      in.shadeData.x,
    );
    frondN = fr.normalPerturbed;
    frondBack += fr.transmission * 0.25;
    frondTrans = fr.transmission;
    frondKeep = fr.keep;
    duskBoost = in.shadedAlbedo * (fm.w * in.shadeData.x * mix(0.95, 0.22, clamp(frame.sunDir.w, 0.0, 1.0)));
  }
  if (!frondKeep || !treeDitherKeep(in.clipPos.xy, in.fadeCode)) {
    discard;
  }
  if (!treeLeafThinKeep(in.leafCellAndKeep.xyz, in.leafCellAndKeep.w)) {
    discard;
  }
  duskBoost += shadeTreeCrownDetail(frondN, in.viewDirDist, in.shadeData.x, isLod0, frondTrans);
  return vec4<f32>(shadeTreeLit(in.shadedAlbedo, frondN, in.shadeData.x, frondBack) + duskBoost, 1.0);
}
