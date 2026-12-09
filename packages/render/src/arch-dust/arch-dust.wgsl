// Niven Ringworld High-Altitude Lit Arch Dust-Lane Scatter Veils (`?flags=arch-dust`, order 392).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(84, visible)` = 14 curved filament segments x 6 verts),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// strict f32 trig evaluation in VS -> bounded [0, 1] / [-1, +1] scalars into FS,
// zero unsupported math, zero screen derivatives, zero barriers, smoothstep(lo < hi).

struct ArchDustUniforms {
  // x: animTimeS (0 under reducedMotion, wrapped mod 4096), y: maxAlpha (<= 0.28),
  // z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: sunlit daytime mineral ivory-gold stratospheric scatter, w: sunGain (0..1)
  dayDustColor: vec4<f32>,
  // rgb: twilight warm apricot-rose arch veil belt, w: hazeScaleDial
  twilightDustColor: vec4<f32>,
  // rgb: cool sapphire-silver night archlight scatter veil, w: densityGain (0..1)
  coolScatterColor: vec4<f32>,
};

struct ArchDustInstance {
  // x: centerDs, y: centerDu, z: altM, w: veilLenM
  centerAndLen: vec4<f32>,
  // x: dirS, y: dirU, z: halfWidthM, w: thetaRad
  dirAndWidth: vec4<f32>,
  // x: phase01, y: wispFreq, z: dustWarmth, w: density
  veilParams: vec4<f32>,
  // x: arcDistM, y: yawShear, z: lane, w: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: along-veil t (0..1), y: across-veil v (-1..+1),
  // z: wispWave (bounded 0..1), w: filamentRipple (bounded 0..1)
  @location(0) waveAndUv: ad_vec4,
  // x: density (0..1), y: dustWarmth (0..1), z: archScatter (0..1), w: scatterFade (0..1)
  @location(1) @interpolate(flat) veilMeta: ad_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ad: ArchDustUniforms;
@group(0) @binding(2) var<storage, read> veils: array<ArchDustInstance>;

const AD_TAU: f32 = 6.28318530718;
const AD_SEGMENTS: u32 = 14u;
const AD_INV_SEGMENTS: f32 = 1.0 / 14.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let dv = veils[iid];
  let seg = min(vid / 6u, AD_SEGMENTS - 1u);
  let corner = vid - seg * 6u;

  var tStep = 0.0;
  var acrossSign = -1.0;
  if (corner == 1u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    acrossSign = 1.0;
  }

  let t = (f32(seg) + tStep) * AD_INV_SEGMENTS;
  let centeredT = t - 0.5;
  let dirS = dv.dirAndWidth.x;
  let dirU = dv.dirAndWidth.y;
  let perpS = -dirU;
  let perpU = dirS;

  let veilLenM = dv.centerAndLen.w;
  let halfWidthM = dv.dirAndWidth.z;
  let thetaRad = dv.dirAndWidth.w;
  let phase01 = dv.veilParams.x;
  let wispFreq = dv.veilParams.y;
  let dustWarmth = dv.veilParams.z;
  let density = dv.veilParams.w;
  let animTimeS = ad.params.x;

  // Compute all shear sway and multi-wisp atmospheric scatter phases strictly in f32 in @vertex.
  let taper = max(0.14, 1.0 - 2.6 * centeredT * centeredT);
  let windSway = sin((t * 1.4 + phase01) * AD_TAU + animTimeS * 0.12) * (halfWidthM * 0.24);
  let halfWHere = halfWidthM * taper;

  let alongOffset = centeredT * veilLenM;
  let ds = dv.centerAndLen.x + dirS * alongOffset + perpS * (acrossSign * halfWHere + windSway);
  let du = dv.centerAndLen.y + dirU * alongOffset + perpU * (acrossSign * halfWHere + windSway);
  let altWave = dv.centerAndLen.z + cos((t + phase01) * AD_TAU + animTimeS * 0.09) * 140.0;

  // Inner-cylinder placement bends long stratospheric veil belts seamlessly along Ringworld R.
  let worldRelPos = cylinderCamRelPos(ds, du, altWave, frame.cameraRing.z, frame.ring.x);

  let driftPhase = animTimeS * 0.28 + phase01 * AD_TAU;
  let wispRaw = 0.5 + 0.5 * sin(t * AD_TAU * wispFreq - driftPhase + acrossSign * 0.55);
  let rippleRaw = 0.5 + 0.5 * cos(t * AD_TAU * (wispFreq * 1.6 + 0.5) + driftPhase * 0.65);

  let archScatter = clamp(0.5 + 0.5 * sin(thetaRad * 2.4 - animTimeS * 0.05 + phase01 * 3.1), 0.25, 1.0);
  let scatterFade = smoothstep(0.015, 0.14, thetaRad) * (1.0 - smoothstep(1.85, 2.65, thetaRad));

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
  out.waveAndUv = ad_vec4(
    ad_f16(t),
    ad_f16(acrossSign),
    ad_f16(clamp(wispRaw, 0.0, 1.0)),
    ad_f16(clamp(rippleRaw, 0.0, 1.0)),
  );
  out.veilMeta = ad_vec4(
    ad_f16(clamp(density, 0.0, 1.0)),
    ad_f16(clamp(dustWarmth, 0.0, 1.0)),
    ad_f16(archScatter),
    ad_f16(clamp(scatterFade, 0.16, 1.0)),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = clamp(f32(in.waveAndUv.x), 0.0, 1.0);
  let v = abs(f32(in.waveAndUv.y));
  let wisp = clamp(f32(in.waveAndUv.z), 0.0, 1.0);
  let ripple = clamp(f32(in.waveAndUv.w), 0.0, 1.0);

  let density = clamp(f32(in.veilMeta.x), 0.0, 1.0);
  let dustWarmth = clamp(f32(in.veilMeta.y), 0.0, 1.0);
  let archScatter = clamp(f32(in.veilMeta.z), 0.0, 1.0);
  let scatterFade = clamp(f32(in.veilMeta.w), 0.0, 1.0);

  // Feathery stratospheric scatter profile without derivatives or unsupported curves.
  let crossInv = clamp(1.0 - v, 0.0, 1.0);
  let plumeEnvelope = smoothstep(0.0, 0.92, crossInv);
  let denseSpine = plumeEnvelope * plumeEnvelope;
  let outerMist = smoothstep(0.0, 0.72, crossInv);

  let alongFade = smoothstep(0.0, 0.22, t) * smoothstep(0.0, 0.24, 1.0 - t);

  let wispTexture = 0.56 + 0.44 * (wisp * 0.62 + ripple * 0.38);
  let veilMask = clamp(outerMist * 0.48 + denseSpine * wispTexture * 0.65, 0.0, 1.0);

  let rawAlpha =
    veilMask * alongFade * density * archScatter * scatterFade * ad.coolScatterColor.w * ad.params.w * ad.params.y;
  let alpha = clamp(rawAlpha, 0.0, ad.params.y);
  if (alpha <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let dayMix = mix(ad.coolScatterColor.rgb, ad.dayDustColor.rgb, 0.38 + 0.62 * dustWarmth);
  let sunlitRgb = mix(dayMix, ad.twilightDustColor.rgb, clamp(ad.params.z, 0.0, 1.0));
  let finalRgb = mix(ad.coolScatterColor.rgb, sunlitRgb, clamp(ad.dayDustColor.w, 0.0, 1.0));
  let litRgb = finalRgb * (0.9 + 0.28 * denseSpine) * clamp(ad.twilightDustColor.w, 0.5, 1.8);
  return vec4<f32>(litRgb * alpha, alpha);
}
