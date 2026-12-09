// Terminator storm-front atmospheric electrical arcs & upper-atmosphere red-violet sprite halos
// (`?flags=rim-lightning`, order 352). Strict WCAG 2.3.1 slow <= 0.22 Hz atmospheric bloom envelopes
// (steady calm horizon storm-sheet glow under reducedMotion). Prepended with FRAME_UNIFORMS_WGSL +
// CYLINDER_MATH_WGSL in pass.ts. Uses cylinderCamRelPos + reversed-Z depthTex occlusion.

const TL_TWO_PI: f32 = 6.283185307179586;

struct LightningUniforms {
  // x: active cell count, y: timeS, z: reducedMotion (0 or 1), w: bloomHz (<= 0.22 Hz)
  info: vec4<f32>,
  // rgb: tint, w: segment count
  tint: vec4<f32>,
  // x: stormActivity, y: elementsPerCell (2)
  storm: vec4<f32>,
};

struct LightningCellData {
  // x: ds, y: du, z: h, w: widthM
  base: vec4<f32>,
  // xyz: axis * heightM, w: intensity
  axis: vec4<f32>,
  // x: spriteOffsetM, y: phaseSeed, z: scale
  attrs: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> tl: LightningUniforms;
@group(0) @binding(2) var<storage, read> cells: array<LightningCellData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat) mode: f32, // 0=storm arc/sheet, 1=upper-atmosphere sprite halo
};

fn tlSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  if (len2 <= 1e-8) {
    return fallback;
  }
  return v * inverseSqrt(len2);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.mode = 0.0;

  let elems = max(u32(tl.storm.y + 0.5), 1u);
  let cellIdx = iid / elems;
  let subIdx = iid % elems;
  let activeCount = u32(max(tl.info.x, 0.0) + 0.5);
  if (cellIdx >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let c = cells[cellIdx];
  let intensity = clamp(c.axis.w, 0.0, 2.5);
  if (intensity <= 0.02) {
    return out;
  }

  let axisLen2 = dot(c.axis.xyz, c.axis.xyz);
  if (axisLen2 <= 1e-8) {
    return out;
  }
  let heightM = sqrt(axisLen2);
  let axisDir = c.axis.xyz / heightM;

  let reducedMotion = tl.info.z > 0.5;
  let bloomHz = select(clamp(tl.info.w, 0.0, 0.25), 0.0, reducedMotion);
  let phase = select(tl.info.y * bloomHz * TL_TWO_PI + c.attrs.y, c.attrs.y, reducedMotion);
  // Smooth continuous envelope strictly >= 0.42 so zero rapid flashing or strobing occurs.
  let bloom = select(0.42 + 0.58 * (0.5 + 0.5 * sin(phase)), 0.72, reducedMotion);

  let segCount = max(tl.tint.w, 1.0);
  let segIdx = f32(vid >> 1u);
  let vCoord = clamp(segIdx / segCount, 0.0, 1.0);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);

  if (subIdx == 1u) {
    // Upper-atmosphere crimson-violet red sprite halo above the storm cell.
    let spriteH = c.base.z + heightM + c.attrs.x;
    let spriteRel = cylinderCamRelPos(
      c.base.x,
      c.base.y,
      spriteH,
      frame.cameraRing.z,
      frame.ring.x,
    );
    let spriteLen2 = dot(spriteRel, spriteRel);
    if (spriteLen2 <= 1e-8) {
      return out;
    }
    let toCam = -spriteRel * inverseSqrt(spriteLen2);
    let upAxis = vec3<f32>(0.0, 0.0, 1.0);
    let right = tlSafeNorm3(cross(toCam, upAxis), vec3<f32>(0.0, 1.0, 0.0));
    let haloHalfW = clamp(c.base.w * 2.4, 220.0, 2800.0);
    let haloH = clamp(heightM * 0.75, 400.0, 4200.0);
    let worldPos = spriteRel + right * (uCoord * haloHalfW) + upAxis * ((vCoord - 0.5) * haloH);
    let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
    if (clip.w <= 1e-4) {
      return out;
    }

    let spriteCol = mix(
      vec3<f32>(0.68, 0.36, 1.00),
      vec3<f32>(1.00, 0.34, 0.50),
      vCoord,
    );
    out.pos = clip;
    out.uv = vec2<f32>(uCoord, vCoord * 2.0 - 1.0);
    out.color = spriteCol * tl.tint.rgb * (intensity * bloom * 0.65);
    out.mode = 1.0;
    return out;
  }

  // Storm-front electrical arc / calm horizon sheet (under reducedMotion).
  let jagAmp = select(c.base.w * 0.24, 0.0, reducedMotion);
  let jagWave = sin(vCoord * 12.56637 + c.attrs.y) * 0.6 + sin(vCoord * 25.13274 - c.attrs.y) * 0.4;
  let jagOffset = jagWave * jagAmp * sin(vCoord * 3.14159265);

  let pDs = c.base.x + axisDir.x * (vCoord * heightM);
  let pDu = c.base.y + axisDir.y * (vCoord * heightM) + jagOffset;
  let pH = c.base.z + axisDir.z * (vCoord * heightM);

  let axialRel = cylinderCamRelPos(pDs, pDu, pH, frame.cameraRing.z, frame.ring.x);
  let axialLen2 = dot(axialRel, axialRel);
  if (axialLen2 <= 1e-8) {
    return out;
  }
  let toCam = -axialRel * inverseSqrt(axialLen2);
  let fallbackAxis = select(
    vec3<f32>(0.0, 0.0, 1.0),
    vec3<f32>(0.0, 1.0, 0.0),
    abs(axisDir.z) > 0.92,
  );
  let fallbackSide = tlSafeNorm3(cross(axisDir, fallbackAxis), vec3<f32>(0.0, 1.0, 0.0));
  let side = tlSafeNorm3(cross(axisDir, toCam), fallbackSide);

  let widthScale = select(0.55, 1.35, reducedMotion);
  let halfW = max(c.base.w, 8.0) * 0.5 * widthScale;
  let worldPos = axialRel + side * (uCoord * halfW);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let arcCol = mix(
    vec3<f32>(0.62, 0.78, 1.00),
    vec3<f32>(0.94, 0.97, 1.00),
    1.0 - vCoord * 0.4,
  );
  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord);
  out.color = arcCol * tl.tint.rgb * (intensity * bloom * c.attrs.z);
  out.mode = 0.0;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  if (in.mode > 0.5) {
    // Upper-atmosphere mesospheric sprite halo: soft radial Gaussian-like lobe.
    let r2 = dot(in.uv, in.uv);
    if (r2 >= 1.0) {
      return vec4<f32>(0.0);
    }
    let lobe = (1.0 - r2) * (1.0 - r2);
    return vec4<f32>(in.color * (lobe * 0.75), 0.0);
  }

  let absU = abs(in.uv.x);
  if (absU >= 1.0) {
    return vec4<f32>(0.0);
  }
  let v = clamp(in.uv.y, 0.0, 1.0);
  let core = pow(1.0 - absU, 2.5);
  let outerSheet = (1.0 - absU * absU) * 0.32;
  let endFade = smoothstep(0.0, 0.08, v) * (1.0 - smoothstep(0.86, 1.0, v));

  return vec4<f32>(in.color * ((core + outerSheet) * endFade * 0.92), 0.0);
}
