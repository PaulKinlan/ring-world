// Screen-space M5-C Gear Survey Lens visor pass (`?flags=gear`, #1616).
// Prepended with `FRAME_UNIFORMS_WGSL` and `DEPTH_RECONSTRUCT_WGSL` in `pass.ts`.
// Uses 3 depth fetches (center + 1-pixel X/Y step), zero fragment derivatives
// (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe `textureDimensions(depthTex, 0)`,
// and guarded `inverseSqrt`/`div` for Metal 3 & WebGPU safety.

const SL_HDR_CAP: f32 = 2.4;

override SL_USE_SPEC: bool = false;
override SL_MARKER_COUNT: u32 = 4u;
override SL_HAS_PULSE: bool = true;
override SL_HAS_CONTOUR: bool = true;
override SL_HAS_HYDRO: bool = true;
override SL_HAS_RUIN: bool = true;

// Metal-3 fast-math-safe ordered finite bounds (never use self-inequality).
fn clampSurveyLensHdr(rgb: vec3<f32>) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x >= 0.0 && rgb.x <= 1e20),
    select(0.0, rgb.y, rgb.y >= 0.0 && rgb.y <= 1e20),
    select(0.0, rgb.z, rgb.z >= 0.0 && rgb.z <= 1e20),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (SL_HDR_CAP / max(peak, 1e-6)), peak > SL_HDR_CAP);
}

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

// Fast 2-tap finite-difference world normal + max depth jump (3 depth fetches, 0 extra mat4/divisions).
fn reconstructLensNormalFast(
  px: vec2<i32>,
  maxPx: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  invDepthC: f32,
  pC: vec3<f32>,
  rawRay: vec3<f32>,
) -> vec4<f32> {
  let stepX = select(1, -1, px.x >= maxPx.x);
  let stepY = select(1, -1, px.y >= maxPx.y);
  let pxX = clamp(px.x + stepX, 0, maxPx.x);
  let pxY = clamp(px.y + stepY, 0, maxPx.y);
  let dX = textureLoad(depthTex, vec2<i32>(pxX, px.y), 0);
  let dY = textureLoad(depthTex, vec2<i32>(px.x, pxY), 0);
  if (!(dX > 0.0 && dX <= 1.0 && dY > 0.0 && dY <= 1.0)) {
    return vec4<f32>(0.0, 0.0, 1.0, 0.0);
  }

  let stepXVec = frame.invViewProj[0].xyz * (f32(pxX - px.x) * (2.0 * invDims.x));
  let stepYVec = frame.invViewProj[1].xyz * (-f32(pxY - px.y) * (2.0 * invDims.y));
  // Depth-normalized tangent scaling avoids horizon depth^4 underflow while matching cross(vX, vY).
  let rawX = rawRay * (1.0 - dX * invDepthC) + stepXVec;
  let rawY = rawRay * (1.0 - dY * invDepthC) + stepYVec;
  let vX = select(-rawX, rawX, stepX > 0);
  let vY = select(rawY, -rawY, stepY > 0);
  let nRaw = cross(vX, vY);
  let nLen2 = dot(nRaw, nRaw);
  var n = select(
    vec3<f32>(0.0, 0.0, 1.0),
    nRaw * inverseSqrt(max(nLen2, 1e-24)),
    nLen2 > 1e-24 && nLen2 <= 1e20,
  );
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }

  let rawDelta = max(abs(dX - depthC), abs(dY - depthC));
  let maxDelta = select(0.0, rawDelta, rawDelta >= 0.0 && rawDelta <= 1.0);
  return vec4<f32>(n, maxDelta);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let intensity = clamp(lens.config.x, 0.0, 1.0);
  if (intensity <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1));
  let invDims = 1.0 / vec2<f32>(dims);
  let maxPx = dims - vec2<i32>(1);
  let px = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), maxPx);
  let fragCenter = vec2<f32>(px) + 0.5;
  let uv = fragCenter * invDims;
  let screenR = length((uv - 0.5) * vec2<f32>(f32(dims.x) * invDims.y, 1.0));

  let vig = smoothstep(0.42, 0.92, screenR) * lens.pulseMeta.w;
  let reticleRing = 1.0 - smoothstep(0.0, 0.004, abs(screenR - 0.032));
  var overlayCol = lens.accentTint.xyz * (reticleRing * 0.28 + vig * 0.14);
  var overlayAlpha = reticleRing * 0.24 + vig * 0.22;

  let depthC = textureLoad(depthTex, px, 0);
  if (depthC > 0.0 && depthC <= 1.0) {
    let ndcC = pixelToNdc(fragCenter, invDims);
    let rawRay = frame.invViewProj[0].xyz * ndcC.x + frame.invViewProj[1].xyz * ndcC.y + frame.invViewProj[3].xyz;
    let c2w = frame.invViewProj[2].w;
    let invCw = select(0.0, 1.0 / c2w, abs(c2w) > 1e-12 && abs(c2w) <= 1e20);
    let invDepthC = 1.0 / max(depthC, 1e-30);
    let pC = rawRay * (invDepthC * invCw);
    let rawDistSq = dot(pC, pC);
    let distValid = rawDistSq >= 0.0 && rawDistSq <= 1e20;
    let distM = select(1e9, sqrt(max(rawDistSq, 0.0)), distValid);
    let rangeM = max(lens.config.y, 10.0);
    let rangeFade = select(0.0, 1.0 - smoothstep(rangeM * 0.68, rangeM, distM), distValid);

    if (rangeFade > 0.005) {
      let nJump = reconstructLensNormalFast(px, maxPx, invDims, depthC, invDepthC, pC, rawRay);
      let absNz = abs(nJump.z);
      let slope = 1.0 - clamp(absNz, 0.0, 1.0);
      let pulseAmp = select(0.0, lens.pulseMeta.x, !SL_USE_SPEC || SL_HAS_PULSE);
      let scanPhase = lens.config.w;

      // 1. Geological elevation contours (+Z is up toward ring axis in Arcward local space).
      var contourSig = 0.0;
      if (!SL_USE_SPEC || SL_HAS_CONTOUR) {
        let invStepM = 1.0 / max(lens.config.z, 2.0);
        let worldElevM = lens.weights.w + pC.z;
        let minorBand = abs(fract(worldElevM * invStepM - 0.5) - 0.5);
        let majorBand = abs(fract(worldElevM * (invStepM * 0.2) - 0.5) - 0.5);
        let lineWidth = clamp(0.045 + distM * 0.00018, 0.03, 0.16);
        let minorLine = (1.0 - smoothstep(0.0, lineWidth, minorBand)) * 0.38;
        let majorLine = (1.0 - smoothstep(0.0, lineWidth * 1.15, majorBand)) * 0.85;
        contourSig = (max(minorLine, majorLine) * (0.45 + 0.55 * slope)) * lens.weights.x;
      }
      let contourCol = mix(vec3<f32>(0.18, 0.88, 0.68), lens.accentTint.xyz, 0.45);

      // 2. Hydrological basin & channel vein detection on low-slope valley beds (trig-free wave).
      var hydroSig = 0.0;
      if (!SL_USE_SPEC || SL_HAS_HYDRO) {
        let flatBasin = smoothstep(0.88, 0.985, absNz);
        let flowCoord = pC.xy * 0.085;
        let triWave = abs(fract(flowCoord.y * 0.25) - 0.5) * 1.4 - 0.35;
        let veinWave = 1.0 - smoothstep(0.0, 0.18, abs(fract(flowCoord.x + triWave - 0.5) - 0.5));
        let flowPulseTri = 1.0 - abs(fract(scanPhase + distM * 0.01) - 0.5) * 2.0;
        let flowPulse = mix(0.86, 0.72 + 0.28 * flowPulseTri, pulseAmp);
        hydroSig = (flatBasin * (0.22 + 0.58 * veinWave) * flowPulse) * lens.weights.y;
      }
      let hydroCol = vec3<f32>(0.12, 0.74, 1.0);

      // 3. Ruin / structural resonance edges & beacon spheres (squared-radius pre-cull).
      var ruinSig = 0.0;
      if (!SL_USE_SPEC || SL_HAS_RUIN) {
        let safeDepthC = max(depthC, 1e-6);
        let edgeSig =
          smoothstep(0.018 * safeDepthC, 0.095 * safeDepthC, nJump.w) * lens.accentTint.w +
          smoothstep(0.42, 0.78, slope) * 0.22;
        var markerSig = 0.0;
        let markerCount = select(min(i32(lens.pulseMeta.z + 0.5), 4), i32(SL_MARKER_COUNT), SL_USE_SPEC);
        if (markerCount > 0) {
          for (var m = 0; m < 4; m++) {
            if (m >= markerCount) {
              break;
            }
            let mk = lens.markers[m];
            let mkR = max(mk.w, 1.0);
            let dVec = pC - mk.xyz;
            let dSq = dot(dVec, dVec);
            let maxR = mkR * 1.2;
            if (dSq >= 0.0 && dSq <= maxR * maxR) {
              let dMk = sqrt(dSq);
              let ringPhase = fract(dMk / max(mkR * 0.35, 1.0) - scanPhase * pulseAmp);
              let mkRing = (1.0 - smoothstep(0.0, 0.14, abs(ringPhase - 0.5))) * (1.0 - smoothstep(0.0, mkR, dMk));
              let mkCore = (1.0 - smoothstep(0.0, mkR * 0.45, dMk)) * 0.55;
              markerSig = max(markerSig, mkRing + mkCore);
            }
          }
        }
        ruinSig = (edgeSig + markerSig) * lens.weights.z;
      }
      let ruinCol = mix(vec3<f32>(1.0, 0.76, 0.28), lens.accentTint.xyz, 0.35);

      // Gentle radial scan sweep shell when animated (frozen cleanly under reduced motion).
      var sweepBand = 0.0;
      if (!SL_USE_SPEC || SL_HAS_PULSE) {
        let invSweepFreq = 1.0 / max(rangeM * 0.3, 12.0);
        let sweepFrac = fract(distM * invSweepFreq - scanPhase * pulseAmp);
        sweepBand = (1.0 - smoothstep(0.0, 0.1, abs(sweepFrac - 0.5))) * 0.32 * pulseAmp;
      }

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

  let safeRgb = clampSurveyLensHdr(overlayCol);
  let rawOutAlpha = overlayAlpha * intensity;
  let safeAlpha = select(0.0, clamp(rawOutAlpha, 0.0, 0.85), rawOutAlpha >= 0.0 && rawOutAlpha <= 1e20);
  return vec4<f32>(safeRgb, safeAlpha);
}
