// Screen-space M5-C Gear Survey Lens visor pass (`?flags=gear`, #1616).
// Prepended with `FRAME_UNIFORMS_WGSL` and `DEPTH_RECONSTRUCT_WGSL` in `pass.ts`.
// Uses 3 depth fetches (center + 1-pixel X/Y step), zero fragment derivatives
// (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe `textureDimensions(depthTex, 0)`,
// and guarded `inverseSqrt`/`div` for Metal 3 & WebGPU safety.

struct SurveyLensUniforms {
  // x: intensity [0,1], y: rangeM, z: contourStepM, w: scanPhase [0,1]
  config: vec4<f32>,
  // x: contourWeight, y: hydroWeight, z: ruinWeight, w: camHeightM
  weights: vec4<f32>,
  // x: pulseAmp (0 under reduced motion), y: modeCode (0..3), z: markerCount, w: vignetteWeight
  pulseMeta: vec4<f32>,
  // xyz: mode accent tint, w: edgeHighlightWeight
  accentTint: vec4<f32>,
  // xyz: camera-relative marker position (m), w: effective radius (m)
  markers: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> lens: SurveyLensUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

fn loadLensDepth(coord: vec2<i32>, dims: vec2<i32>) -> f32 {
  if (coord.x < 0 || coord.x >= dims.x || coord.y < 0 || coord.y >= dims.y) {
    return 0.0;
  }
  return textureLoad(depthTex, coord, 0);
}

// Fast 2-tap finite-difference world normal + relative edge discontinuity (3 total depth fetches).
fn reconstructLensNormalFast(
  px: vec2<i32>,
  dims: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  pC: vec3<f32>,
) -> vec4<f32> {
  let stepX = select(1, -1, px.x + 1 >= dims.x);
  let stepY = select(1, -1, px.y + 1 >= dims.y);
  let dX = loadLensDepth(vec2<i32>(px.x + stepX, px.y), dims);
  let dY = loadLensDepth(vec2<i32>(px.x, px.y + stepY), dims);
  if (dX <= 0.0 || dY <= 0.0) {
    return vec4<f32>(0.0, 0.0, 1.0, 0.0);
  }

  let offX = vec2<f32>(f32(px.x + stepX) + 0.5, f32(px.y) + 0.5);
  let offY = vec2<f32>(f32(px.x) + 0.5, f32(px.y + stepY) + 0.5);
  let pX = unprojectReversedZ(pixelToNdc(offX, invDims), dX, frame.invViewProj);
  let pY = unprojectReversedZ(pixelToNdc(offY, invDims), dY, frame.invViewProj);

  let vX = select(pC - pX, pX - pC, stepX > 0);
  let vY = select(pY - pC, pC - pY, stepY > 0);
  let tX = vX * inverseSqrt(max(dot(vX, vX), 1e-8));
  let tY = vY * inverseSqrt(max(dot(vY, vY), 1e-8));

  let nRaw = cross(tX, tY);
  var n = nRaw * inverseSqrt(max(dot(nRaw, nRaw), 1e-8));
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }

  let relJump = max(abs(dX - depthC), abs(dY - depthC)) / max(depthC, 1e-6);
  return vec4<f32>(n, relJump);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let intensity = clamp(lens.config.x, 0.0, 1.0);
  if (intensity <= 1e-4) {
    discard;
  }

  let dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1));
  let invDims = 1.0 / vec2<f32>(dims);
  let px = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let fragCenter = vec2<f32>(px) + 0.5;
  let uv = fragCenter * invDims;
  let screenR = length((uv - 0.5) * vec2<f32>(f32(dims.x) * invDims.y, 1.0));

  let vig = smoothstep(0.42, 0.92, screenR) * lens.pulseMeta.w;
  let reticleRing = 1.0 - smoothstep(0.0, 0.004, abs(screenR - 0.032));
  var overlayCol = lens.accentTint.xyz * (reticleRing * 0.28 + vig * 0.14);
  var overlayAlpha = reticleRing * 0.24 + vig * 0.22;

  let depthC = loadLensDepth(px, dims);
  if (depthC > 0.0) {
    let pC = unprojectReversedZ(pixelToNdc(fragCenter, invDims), depthC, frame.invViewProj);
    let distM = length(pC);
    let rangeM = max(lens.config.y, 10.0);
    let rangeFade = 1.0 - smoothstep(rangeM * 0.68, rangeM, distM);

    if (rangeFade > 0.005) {
      let nJump = reconstructLensNormalFast(px, dims, invDims, depthC, pC);
      let n = nJump.xyz;
      let absNz = abs(n.z);
      let slope = 1.0 - clamp(absNz, 0.0, 1.0);
      let pulseAmp = lens.pulseMeta.x;
      let scanPhase = lens.config.w;

      // 1. Geological elevation contours (+Z is up toward ring axis in Arcward local space).
      let stepM = max(lens.config.z, 2.0);
      let worldElevM = lens.weights.w + pC.z;
      let minorBand = abs(fract(worldElevM / stepM - 0.5) - 0.5);
      let majorBand = abs(fract(worldElevM / (stepM * 5.0) - 0.5) - 0.5);
      let lineWidth = clamp(0.045 + distM * 0.00018, 0.03, 0.16);
      let minorLine = (1.0 - smoothstep(0.0, lineWidth, minorBand)) * 0.38;
      let majorLine = (1.0 - smoothstep(0.0, lineWidth * 1.15, majorBand)) * 0.85;
      let contourSig = (max(minorLine, majorLine) * (0.45 + 0.55 * slope)) * lens.weights.x;
      let contourCol = mix(vec3<f32>(0.18, 0.88, 0.68), lens.accentTint.xyz, 0.45);

      // 2. Hydrological basin & channel vein detection on low-slope valley beds (trig-free wave).
      let flatBasin = smoothstep(0.88, 0.985, absNz);
      let flowCoord = pC.xy * 0.085;
      let triWave = abs(fract(flowCoord.y * 0.25) - 0.5) * 1.4 - 0.35;
      let veinWave = 1.0 - smoothstep(0.0, 0.18, abs(fract(flowCoord.x + triWave - 0.5) - 0.5));
      let flowPulseTri = 1.0 - abs(fract(scanPhase + distM * 0.01) - 0.5) * 2.0;
      let flowPulse = mix(0.86, 0.72 + 0.28 * flowPulseTri, pulseAmp);
      let hydroSig = (flatBasin * (0.22 + 0.58 * veinWave) * flowPulse) * lens.weights.y;
      let hydroCol = vec3<f32>(0.12, 0.74, 1.0);

      // 3. Ruin / structural resonance edges & beacon spheres.
      let edgeSig = (smoothstep(0.018, 0.095, nJump.w) * lens.accentTint.w + smoothstep(0.42, 0.78, slope) * 0.22) * lens.weights.z;
      var markerSig = 0.0;
      let markerCount = min(i32(lens.pulseMeta.z + 0.5), 4);
      if (markerCount > 0) {
        for (var m = 0; m < 4; m++) {
          if (m >= markerCount) {
            break;
          }
          let mk = lens.markers[m];
          let mkR = max(mk.w, 1.0);
          let dMk = length(pC - mk.xyz);
          if (dMk <= mkR * 1.2) {
            let ringPhase = fract(dMk / max(mkR * 0.35, 1.0) - scanPhase * pulseAmp);
            let mkRing = (1.0 - smoothstep(0.0, 0.14, abs(ringPhase - 0.5))) * (1.0 - smoothstep(0.0, mkR, dMk));
            let mkCore = (1.0 - smoothstep(0.0, mkR * 0.45, dMk)) * 0.55;
            markerSig = max(markerSig, mkRing + mkCore);
          }
        }
      }
      let ruinSig = edgeSig + markerSig * lens.weights.z;
      let ruinCol = mix(vec3<f32>(1.0, 0.76, 0.28), lens.accentTint.xyz, 0.35);

      // Gentle radial scan sweep shell when animated (frozen cleanly under reduced motion).
      let sweepFreq = max(rangeM * 0.3, 12.0);
      let sweepFrac = fract(distM / sweepFreq - scanPhase * pulseAmp);
      let sweepBand = (1.0 - smoothstep(0.0, 0.1, abs(sweepFrac - 0.5))) * 0.32 * pulseAmp;

      let fieldCol =
        contourCol * contourSig +
        hydroCol * hydroSig +
        ruinCol * ruinSig +
        lens.accentTint.xyz * sweepBand;
      let fieldAlpha = clamp((contourSig * 0.42 + hydroSig * 0.36 + ruinSig * 0.55 + sweepBand * 0.3) * rangeFade, 0.0, 0.72);

      overlayCol += fieldCol * rangeFade;
      overlayAlpha = max(overlayAlpha, fieldAlpha);
    }
  }

  return vec4<f32>(overlayCol, clamp(overlayAlpha * intensity, 0.0, 0.85));
}
