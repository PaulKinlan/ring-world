// M2 edited terrain-volume shader (`docs/tasks/m2-digging-mesh.md`, behind `?flags=digging`).
// Composed in `pass.ts` after `FRAME_UNIFORMS_WGSL`, `CYLINDER_MATH_WGSL`, `OCTAHEDRAL_WGSL`,
// `ambient-at.wgsl`, and `shadow-at.wgsl`.
// Uses chunk-local float32 positions anchored to float64 camera-relative origins (`deltaPosS`)
// bent onto the inner cylinder via `cylinderCamRelPos`, periodic multi-octave analytic-gradient
// triplanar rock/strata micro-normal relief so vertical shaft walls and overhangs never stretch
// or show periodic sine plaid, and fwidth-anti-aliased machined bevelled panels for exposed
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
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) localNormal: vec3<f32>,
  @location(3) triCoord: vec3<f32>,
  @location(4) albedoRough: vec4<f32>,
  @location(5) foundationWeight: f32,
  @location(6) relS: f32,
};

struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) triCoord: vec3<f32>,
  @location(3) prevClip: vec4<f32>,
  @location(4) baseRough: f32,
  @location(5) foundationWeight: f32,
};

struct DigVertBase {
  clipPos: vec4<f32>,
  camRelPos: vec3<f32>,
  worldNormal: vec3<f32>,
  localNormal: vec3<f32>,
  triCoord: vec3<f32>,
  albedoRough: vec4<f32>,
  foundationWeight: f32,
  relS: f32,
};

// Shared vertex position & normal helper guarantees bit-exact @invariant clip depth
// between `vsPrepass` (depthCompare: greater) and `vs` (depthCompare: equal).
fn computeDigVert(in: VIn, instanceIndex: u32) -> DigVertBase {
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
  let rotN = cylinderRotateNormal(localN, ds, frame.ring.x);
  let rotNLen2 = dot(rotN, rotN);
  let worldN = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotN * inverseSqrt(max(rotNLen2, 1e-12)),
    rotNLen2 > 1e-8,
  );

  let matByte = in.packedMat & 0xffu;
  let matId = min(matByte & 0x7fu, 15u);
  let isFoundation = select(0.0, 1.0, (matByte & 0x80u) != 0u);

  var base: DigVertBase;
  base.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  base.camRelPos = camRelPos;
  base.worldNormal = worldN;
  base.localNormal = localN;
  base.triCoord = inst.worldMod.xyz + in.localPos;
  base.albedoRough = palette[matId];
  base.foundationWeight = isFoundation;
  base.relS = ds;
  return base;
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instanceIndex: u32) -> VOut {
  let b = computeDigVert(in, instanceIndex);
  var out: VOut;
  out.pos = b.clipPos;
  out.camRelPos = b.camRelPos;
  out.worldNormal = b.worldNormal;
  out.localNormal = b.localNormal;
  out.triCoord = b.triCoord;
  out.albedoRough = b.albedoRough;
  out.foundationWeight = b.foundationWeight;
  out.relS = b.relS;
  return out;
}

@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instanceIndex: u32) -> PrepassVOut {
  let b = computeDigVert(in, instanceIndex);
  var out: PrepassVOut;
  out.pos = b.clipPos;
  out.worldNormal = b.worldNormal;
  out.localNormal = b.localNormal;
  out.triCoord = b.triCoord;
  out.prevClip = frame.prevViewProj * vec4<f32>(b.camRelPos, 1.0);
  out.baseRough = b.albedoRough.a;
  out.foundationWeight = b.foundationWeight;
  return out;
}

// Fast 64-periodic 1D hash & C2 quintic value noise returning (value in [0,1], dValue/dx).
fn digHash11(i: f32) -> f32 {
  let w = i - floor(i * (1.0 / 64.0)) * 64.0;
  var p = fract(w * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

fn digNoise1Grad(x: f32) -> vec2<f32> {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = digHash11(i);
  let b = digHash11(i + 1.0);
  return vec2<f32>(a + (b - a) * u, (b - a) * du);
}

// Fast 64-periodic integer hash for seamless 256 m great-ring triplanar coordinates.
fn digHash21(i: vec2<f32>) -> f32 {
  let w = i - floor(i * (1.0 / 64.0)) * 64.0;
  var p3 = fract(vec3<f32>(w.x, w.y, w.x) * 0.1031);
  p3 += vec3<f32>(dot(p3, p3.yzx + vec3<f32>(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

// C1 cubic 2D value noise returning (value in [0,1], dValue/dx, dValue/dy) in one pass.
fn digNoise2Grad(p: vec2<f32>) -> vec3<f32> {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (vec2<f32>(3.0) - 2.0 * f);
  let du = 6.0 * f * (vec2<f32>(1.0) - f);

  let a = digHash21(i);
  let b = digHash21(i + vec2<f32>(1.0, 0.0));
  let c = digHash21(i + vec2<f32>(0.0, 1.0));
  let d = digHash21(i + vec2<f32>(1.0, 1.0));

  let k1 = b - a;
  let k2 = c - a;
  let k3 = a - b - c + d;
  return vec3<f32>(
    a + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    du.x * (k1 + k3 * u.y),
    du.y * (k2 + k3 * u.x),
  );
}

// 2-octave organic plane noise + analytic gradient; integer-scaled Pythagorean rotation
// ensures exact 64-periodicity across the 256 m worldMod wrap seam.
fn digPlaneBase(p: vec2<f32>, oct1Fade: f32) -> vec3<f32> {
  // Octave 0 (2 m organic variation, scale 0.5 -> 256 * 0.5 = 128 = 2 * 64)
  let n0 = digNoise2Grad(p * 0.5);
  var val = n0.x * 0.58;
  var grad = n0.yz * (0.58 * 0.5);
  // Octave 1 (Pythagorean 53.1 deg rotation, scale 1.25 -> exact 64-period over 256 m)
  if (oct1Fade > 0.01) {
    let p1 = vec2<f32>(p.x * 0.75 - p.y, p.x + p.y * 0.75);
    let n1 = digNoise2Grad(p1);
    let w1 = 0.42 * oct1Fade;
    val += mix(0.21, n1.x * 0.42, oct1Fade);
    grad += vec2<f32>(n1.y * 0.75 + n1.z, -n1.y + n1.z * 0.75) * w1;
  } else {
    val += 0.21;
  }
  return vec3<f32>(val, grad.x, grad.y);
}

struct DigSurfaceDetail {
  grain: f32,
  cavityAo: f32,
  strataWarmth: f32,
  localGrad: vec3<f32>,
};

fn digTriplanarDetail(
  coord: vec3<f32>,
  localN: vec3<f32>,
  oct1Fade: f32,
  microFade: f32,
) -> DigSurfaceDetail {
  // Tight pow-4 triplanar weights skip negligible axes on 80%+ of pixels while staying C1-smooth.
  let n2 = localN * localN;
  let w4 = n2 * n2;
  let w = w4 / max(w4.x + w4.y + w4.z, 1e-5);
  var grain = 0.0;
  var grad = vec3<f32>(0.0);

  if (w.x > 0.03) {
    let sx = digPlaneBase(coord.yz, oct1Fade);
    grain += sx.x * w.x;
    grad += vec3<f32>(0.0, sx.y, sx.z) * w.x;
  }
  if (w.y > 0.03) {
    let sy = digPlaneBase(coord.xz, oct1Fade);
    grain += sy.x * w.y;
    grad += vec3<f32>(sy.y, 0.0, sy.z) * w.y;
  }
  if (w.z > 0.03) {
    let sz = digPlaneBase(coord.xy, oct1Fade);
    grain += sz.x * w.z;
    grad += vec3<f32>(sz.y, sz.z, 0.0) * w.z;
  }

  // Close-up micro-grain octave evaluated on the single dominant triplanar plane (sharper & 3x faster),
  // smoothly attenuated across 45-degree creases by `domWeight`.
  if (microFade > 0.01) {
    let domW = max(w.z, max(w.x, w.y));
    let mFade = microFade * smoothstep(0.45, 0.75, domW);
    if (mFade > 0.01) {
      var domP: vec2<f32>;
      if (w.z >= w.x && w.z >= w.y) {
        domP = coord.xy;
      } else if (w.x >= w.y) {
        domP = coord.yz;
      } else {
        domP = coord.xz;
      }
      let p2 = vec2<f32>(domP.x * 3.0 + domP.y * 1.5, -domP.x * 1.5 + domP.y * 3.0);
      let n2g = digNoise2Grad(p2);
      let mg = vec2<f32>(n2g.y * 3.0 - n2g.z * 1.5, n2g.y * 1.5 + n2g.z * 3.0) * (0.14 * mFade);
      grain = mix(grain, grain * 0.86 + n2g.x * 0.14, mFade);
      if (w.z >= w.x && w.z >= w.y) {
        grad += vec3<f32>(mg.x, mg.y, 0.0);
      } else if (w.x >= w.y) {
        grad += vec3<f32>(0.0, mg.x, mg.y);
      } else {
        grad += vec3<f32>(mg.x, 0.0, mg.y);
      }
    }
  }

  var cavityAo = mix(0.84, 1.04, clamp(grain * 1.15, 0.0, 1.0));
  var strataWarmth = 0.0;

  // Steep sculpted walls & overhangs: 1D periodic sedimentary rock strata shelves & crevices.
  let wallMask = clamp(1.0 - n2.z, 0.0, 1.0);
  if (wallMask > 0.04) {
    let strataZ = coord.z * 2.0 + (grain - 0.5) * 1.45;
    let sBand = digNoise1Grad(strataZ);
    var strataVal = sBand.x * 0.68 + 0.16;
    var dStrataDz = sBand.y * 0.68 * 2.0;
    if (microFade > 0.01) {
      let sFine = digNoise1Grad(strataZ * 3.0 + 7.5);
      strataVal = sBand.x * 0.68 + mix(0.16, sFine.x * 0.32, microFade);
      dStrataDz += sFine.y * (0.96 * 2.0 * microFade);
    }

    // Emphasise recessed bedding joints between rock layers.
    let joint = smoothstep(0.24, 0.48, strataVal);
    grain = mix(grain, grain * 0.54 + strataVal * 0.46, wallMask * 0.85);
    cavityAo = mix(cavityAo, cavityAo * mix(0.68, 1.06, joint), wallMask);
    strataWarmth = (strataVal - 0.5) * wallMask;
    grad.z += dStrataDz * (0.28 * wallMask);
  }

  var out: DigSurfaceDetail;
  out.grain = clamp(grain, 0.0, 1.0);
  out.cavityAo = clamp(cavityAo, 0.58, 1.06);
  out.strataWarmth = strataWarmth;
  out.localGrad = grad;
  return out;
}

struct FoundationSample {
  albedo: vec3<f32>,
  roughness: f32,
  f0: f32,
  localGrad: vec3<f32>,
};

// Machined dark-alloy Ringworld structural foundation datum (`design 10`) with crisp
// fwidth-anti-aliased 4 m structural plate grooves, 1 m inspection seams, and bevel normals.
fn digFoundationDetail(coord: vec3<f32>, fwXY: vec2<f32>, microFade: f32) -> FoundationSample {
  let c4 = fract(coord.xy * 0.25) - vec2<f32>(0.5);
  let a4 = abs(c4);
  let fw4 = max(fwXY.x, fwXY.y) * 0.25;
  let edgeDist4 = max(a4.x, a4.y);
  let grooveW4 = max(0.012, fw4 * 1.4);
  let groove4 = smoothstep(0.492 - grooveW4, 0.498 + fw4 * 0.4, edgeDist4);
  let bevel4 = smoothstep(0.468 - grooveW4, 0.490, edgeDist4) * (1.0 - groove4);

  // Subtle 1 m sub-panel inspection seams.
  let c1 = fract(coord.xy) - vec2<f32>(0.5);
  let a1 = abs(c1);
  let fw1 = max(fwXY.x, fwXY.y);
  let edgeDist1 = max(a1.x, a1.y);
  let groove1 = smoothstep(0.492 - max(0.008, fw1 * 1.2), 0.499 + fw1 * 0.3, edgeDist1) * 0.45 * microFade;

  // Brushed dark-scrith alloy micro-grain.
  var brush = 0.5;
  if (microFade > 0.01) {
    brush = digNoise2Grad(vec2<f32>(coord.x * 4.0, coord.y * 0.5)).x;
  }
  let plateTint = mix(vec3<f32>(0.034, 0.041, 0.054), vec3<f32>(0.050, 0.060, 0.076), brush);
  let grooveCol = vec3<f32>(0.014, 0.018, 0.024);
  let bevelCol = vec3<f32>(0.074, 0.088, 0.110);

  let grooveMask = clamp(max(groove4, groove1), 0.0, 1.0);
  var albedo = mix(plateTint, bevelCol, bevel4 * 0.65);
  albedo = mix(albedo, grooveCol, grooveMask);

  // Analytic bevel normal tilt across recessed structural seams.
  let dominantX = a4.x >= a4.y;
  let bx = select(0.0, sign(c4.x) * bevel4 * 0.42, dominantX);
  let by = select(sign(c4.y) * bevel4 * 0.42, 0.0, dominantX);

  var out: FoundationSample;
  out.albedo = albedo;
  out.roughness = mix(mix(0.28, 0.22, bevel4), 0.46, grooveMask);
  out.f0 = mix(0.075, 0.035, grooveMask);
  out.localGrad = vec3<f32>(bx, by, 0.0);
  return out;
}

fn digSurfaceRoughness(baseRough: f32, foundationWeight: f32, triCoord: vec3<f32>, localN: vec3<f32>) -> f32 {
  let foundationMask = smoothstep(0.35, 0.65, foundationWeight);
  if (foundationMask >= 0.999) {
    return 0.28;
  }
  let n2 = localN * localN;
  var domP: vec2<f32>;
  if (n2.z >= n2.x && n2.z >= n2.y) {
    domP = triCoord.xy;
  } else if (n2.x >= n2.y) {
    domP = triCoord.yz;
  } else {
    domP = triCoord.xz;
  }
  let g = digNoise2Grad(domP * 0.5).x;
  let terrainRough = clamp(baseRough + (0.5 - g) * 0.16, 0.34, 0.98);
  return mix(terrainRough, 0.28, foundationMask);
}

fn shadeDigFragment(in: VOut) -> vec3<f32> {
  // Compute derivatives strictly in uniform control flow before any material branch.
  let fwXY = max(fwidth(in.triCoord.xy), vec2<f32>(1e-4));

  let baseWorldNLen2 = dot(in.worldNormal, in.worldNormal);
  let baseWorldN = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.worldNormal * inverseSqrt(max(baseWorldNLen2, 1e-12)),
    baseWorldNLen2 > 1e-8,
  );
  let baseLocalNLen2 = dot(in.localNormal, in.localNormal);
  let baseLocalN = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.localNormal * inverseSqrt(max(baseLocalNLen2, 1e-12)),
    baseLocalNLen2 > 1e-8,
  );
  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-10));
  let distM = distSq * invDist;
  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-12)),
    sunLen2 > 1e-8,
  );

  let microFade = 1.0 - smoothstep(14.0, 44.0, distM);
  let oct1Fade = 1.0 - smoothstep(24.0, 68.0, distM);
  let reliefFade = 1.0 - smoothstep(28.0, 110.0, distM);
  let foundationMask = smoothstep(0.35, 0.65, in.foundationWeight);

  var albedo: vec3<f32>;
  var roughness: f32;
  var f0: f32;
  var cavityAo: f32 = 1.0;
  var localGrad = vec3<f32>(0.0);

  if (foundationMask >= 0.999) {
    let fnd = digFoundationDetail(in.triCoord, fwXY, microFade);
    albedo = fnd.albedo;
    roughness = fnd.roughness;
    f0 = fnd.f0;
    localGrad = fnd.localGrad;
  } else {
    let det = digTriplanarDetail(in.triCoord, baseLocalN, oct1Fade, microFade);
    let wallFactor = clamp(1.0 - baseLocalN.z * baseLocalN.z, 0.0, 1.0);
    // Warm-cool sedimentary mineral shift on sculpted rock walls; organic mottling on top turf.
    let mineralShift = vec3<f32>(
      1.0 + det.strataWarmth * 0.14,
      1.0 + det.strataWarmth * 0.04,
      1.0 - det.strataWarmth * 0.12,
    );
    let contrast = mix(0.24, 0.42, wallFactor);
    let terrainAlbedo = in.albedoRough.rgb * (1.0 - contrast * 0.5 + det.grain * contrast) * mineralShift;
    let terrainRough = clamp(in.albedoRough.a + (0.5 - det.grain) * 0.18, 0.34, 0.98);
    let bumpScale = mix(0.26, 0.62, wallFactor) * reliefFade;

    if (foundationMask > 0.001) {
      let fnd = digFoundationDetail(in.triCoord, fwXY, microFade);
      albedo = mix(terrainAlbedo, fnd.albedo, foundationMask);
      roughness = mix(terrainRough, fnd.roughness, foundationMask);
      f0 = mix(0.028, fnd.f0, foundationMask);
      cavityAo = mix(det.cavityAo, 1.0, foundationMask);
      localGrad = mix(det.localGrad * bumpScale, fnd.localGrad, foundationMask);
    } else {
      albedo = terrainAlbedo;
      roughness = terrainRough;
      f0 = 0.028;
      cavityAo = det.cavityAo;
      localGrad = det.localGrad * bumpScale;
    }
  }

  // Project procedural gradient onto tangent plane and rotate into world frame.
  let tangGrad = localGrad - baseLocalN * dot(localGrad, baseLocalN);
  let pertRaw = baseLocalN - tangGrad;
  let pertRawLen2 = dot(pertRaw, pertRaw);
  let pertLocalN = select(
    baseLocalN,
    pertRaw * inverseSqrt(max(pertRawLen2, 1e-12)),
    pertRawLen2 > 1e-8,
  );
  let pertWorldRaw = cylinderRotateNormal(pertLocalN, in.relS, frame.ring.x);
  let pertWorldLen2 = dot(pertWorldRaw, pertWorldRaw);
  let pertWorldN = select(
    baseWorldN,
    pertWorldRaw * inverseSqrt(max(pertWorldLen2, 1e-12)),
    pertWorldLen2 > 1e-8,
  );
  let N = select(baseWorldN, pertWorldN, dot(tangGrad, tangGrad) > 1e-8);

  let ndl = max(dot(N, L), 0.0);
  let sunRad = frame.sunColor.rgb * frame.sunDir.w;
  var direct = vec3<f32>(0.0);
  if (ndl > 0.0 && frame.sunDir.w > 0.0) {
    let V = -in.camRelPos * invDist;
    let Hsum = L + V;
    let Hlen2 = dot(Hsum, Hsum);
    let H = select(N, Hsum * inverseSqrt(max(Hlen2, 1e-12)), Hlen2 > 1e-10);
    let ndh = max(dot(N, H), 0.0);
    let shininess = mix(64.0, 4.0, roughness * roughness);
    let specDenom = shininess - shininess * ndh + 1.0;
    let specLobe = ndh / (specDenom * specDenom);
    let specNorm = (shininess + 2.0) * (1.0 / 25.132741);
    let shadow = shadowAt(in.camRelPos, baseWorldN);
    direct = (albedo * ndl + vec3<f32>(f0 * specLobe * specNorm)) * sunRad * shadow;
  }

  let upFactor = N.z * 0.5 + 0.5;
  let skyFill = vec3<f32>(0.16, 0.22, 0.32);
  let groundBounce = vec3<f32>(0.052, 0.049, 0.045);
  let hemi = mix(groundBounce, skyFill, upFactor) * (0.35 + 0.65 * frame.sunDir.w);

  var ao = cavityAo;
  if (distM < 240.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.pos.xy * invSize;
    ao *= ambientAt(screenUv, 1.0, distM);
  }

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
fn fsPrepass(in: PrepassVOut) -> PrepassOut {
  let nLen2 = dot(in.worldNormal, in.worldNormal);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.worldNormal * inverseSqrt(max(nLen2, 1e-12)),
    nLen2 > 1e-8,
  );
  let roughness = digSurfaceRoughness(in.baseRough, in.foundationWeight, in.triCoord, in.localNormal);

  // Unjittered static motion vector using vertex-hoisted `prevClip` (matches `terrain.wgsl`).
  let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
  let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
  let curUv = in.pos.xy * invSize - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevClip.w > 1e-6) {
    let prevNdc = in.prevClip.xy / in.prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }

  var out: PrepassOut;
  // Flag byte 1 = opaque terrain land (shared convention with TerrainPass).
  out.normalRoughness = vec4<f32>(octEncode(N), roughness, 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}
