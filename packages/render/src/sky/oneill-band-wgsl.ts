// Split land-strip and window-strip WGSL evaluators for HifiSkyPass (#6262), interpolated into
// `SKY_ENDCAP_WGSL` so land pixels skip mirror intersection trig and live registers.
export const ONEILL_BAND_STRIP_WGSL = /* wgsl */ `
// Fast land-strip evaluation for HifiSkyPass: only the structural retaining collar and opposite
// mirror bounce apply when phase < 0.5 (avoids mirror raytrace and mullion setup on land pixels).
fn evalOneillLandBand(
  tRing: f32,
  phase: f32,
  bandPairs: f32,
  pixAng: f32,
  skyLight: f32,
  starCol: vec3<f32>,
  landCol: vec3<f32>,
  sourcesLit: bool,
) -> vec3<f32> {
  let dp = clamp(tRing * pixAng * bandPairs * 0.16, 0.002, 0.08);
  let borderDist = min(phase, 0.5 - phase);
  let borderRib = 1.0 - smoothstep(0.015, 0.015 + dp, borderDist);
  let ribLight = select(0.38 + 0.62 * skyLight, skyLight, sourcesLit);
  let ribCol = vec3<f32>(0.34, 0.38, 0.44) * (starCol * ribLight + vec3<f32>(0.04, 0.05, 0.065));
  let oppositeBounce = landCol * (1.0 + 0.12 * skyLight) + starCol * (0.012 * skyLight);
  return mix(oppositeBounce, ribCol, borderRib);
}

// Fast window-strip evaluation for HifiSkyPass (phase >= 0.5): uses frame-precomputed mirror
// state when sourcesLit is a specialized constant and skips mirror intersection when closed.
fn evalOneillWindowStrip(
  dir: vec3<f32>,
  rc: f32,
  u0OverR: f32,
  halfWOverR: f32,
  camSNorm: f32,
  tRing: f32,
  ringUNorm: f32,
  scaled: f32,
  phase: f32,
  bandPairs: f32,
  pixAng: f32,
  skyLight: f32,
  starCol: vec3<f32>,
  tintRGB: vec3<f32>,
  sourcesLit: bool,
  mirrorOpen: f32,
  mirrorCosTilt: f32,
  mirrorHalfW: f32,
) -> OneillWindowEval {
  let dp = clamp(tRing * pixAng * bandPairs * 0.16, 0.002, 0.08);
  let du = clamp(tRing * pixAng / max(halfWOverR, 1e-3), 0.002, 0.08);

  let borderDist = min(1.0 - phase, phase - 0.5);
  let borderRib = 1.0 - smoothstep(0.015, 0.015 + dp, borderDist);
  let ribLight = select(0.38 + 0.62 * skyLight, skyLight, sourcesLit);
  let ribCol = vec3<f32>(0.34, 0.38, 0.44) * (starCol * ribLight + vec3<f32>(0.04, 0.05, 0.065));

  let winU = clamp((phase - 0.5) * 2.0, 0.0, 1.0);
  let subS = abs(fract(winU * 6.0) - 0.5);
  let subU = abs(fract((ringUNorm * 0.5 + 0.5) * 14.0) - 0.5);
  let mullionS = (1.0 - smoothstep(0.025, 0.025 + dp * 4.0, subS)) * 0.72;
  let mullionU = (1.0 - smoothstep(0.022, 0.022 + du * 7.0, subU)) * 0.58;
  let frameCov = clamp(max(borderRib, max(mullionS, mullionU)), 0.0, 1.0);

  var mirrorCov: f32 = 0.0;
  var mirrorCol = vec3<f32>(0.0);
  if (!sourcesLit || mirrorOpen > 0.001) {
    let stripIdx = floor(scaled);
    let sCenter = (stripIdx + 0.75) / bandPairs;
    let phiCenter = (sCenter - camSNorm) * 6.2831853;
    let winOutX = sin(phiCenter);
    let winOutZ = -cos(phiCenter);
    let winTangX = cos(phiCenter);
    let winTangZ = sin(phiCenter);

    let invSqrt2: f32 = 0.70710678;
    let mN = vec3<f32>(-winOutX * invSqrt2, -invSqrt2, -winOutZ * invSqrt2);
    let denom = dot(dir, mN);
    if (denom < -1e-5) {
      let hPt = vec3<f32>(winOutX, halfWOverR, winOutZ);
      let camPt = vec3<f32>(0.0, u0OverR, -rc);
      let tMirror = dot(hPt - camPt, mN) / denom;
      if (tMirror > tRing) {
        let dPt = camPt + dir * tMirror - hPt;
        let tAlong = vec3<f32>(winOutX * invSqrt2, -invSqrt2, winOutZ * invSqrt2);
        let mirrorLen = max(2.0 * halfWOverR, 1e-4);
        let uPanel = dot(dPt, tAlong) / mirrorLen;
        let halfWBase = select(
          max(tan(3.14159265 / (2.0 * bandPairs)), 0.12),
          mirrorHalfW,
          sourcesLit,
        );
        let halfW = halfWBase * (1.0 + 0.55 * max(uPanel, 0.0));
        let vPanel = dot(dPt, vec3<f32>(winTangX, 0.0, winTangZ)) / halfW;
        let mAA = clamp(tMirror * pixAng * 0.65, 0.004, 0.06);
        let inU = smoothstep(0.0, mAA, uPanel) * (1.0 - smoothstep(1.0 - mAA, 1.0, uPanel));
        let inV = 1.0 - smoothstep(1.0 - mAA, 1.0 + mAA, abs(vPanel));
        let panelCov = clamp(inU * inV, 0.0, 1.0);
        mirrorCov = select(panelCov, panelCov * mirrorOpen, sourcesLit);
        if (mirrorCov > 0.001) {
          let seamU = 1.0 - smoothstep(0.012, 0.012 + mAA * 2.0, abs(fract(uPanel * 10.0) - 0.5));
          let seamV = 1.0 - smoothstep(
            0.015,
            0.015 + mAA * 2.0,
            abs(fract((vPanel * 0.5 + 0.5) * 4.0) - 0.5),
          );
          let panelGrid = max(seamU, seamV) * 0.42;
          let mirrorSpec = clamp(0.50 + 0.50 * (-denom), 0.35, 1.0);
          let dayBoost = select(
            0.28 + 0.72 * clamp(skyLight, 0.0, 1.0),
            mirrorOpen * mirrorCosTilt,
            sourcesLit,
          );
          let metalTint = mix(vec3<f32>(0.94, 0.96, 1.0), starCol, 0.52);
          mirrorCol = metalTint * (2.15 * mirrorSpec * dayBoost * (1.0 - panelGrid)) +
            vec3<f32>(0.12, 0.15, 0.20) * panelGrid;
        }
      }
    }
  }

  let glassTint = mix(vec3<f32>(0.08, 0.14, 0.22), tintRGB * 0.28, 0.5) * (0.35 + 0.65 * skyLight);
  let glassCov: f32 = 0.09;
  var col = mix(glassTint, mirrorCol, mirrorCov);
  var cov = max(glassCov, mirrorCov);
  col = mix(col, ribCol, frameCov);
  cov = max(cov, frameCov);
  return OneillWindowEval(clamp(cov, 0.0, 1.0), col, true);
}
`;
