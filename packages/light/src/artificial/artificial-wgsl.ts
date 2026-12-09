// WGSL functions for Scheme C artificial lighting (axis-line and track-sun).
// Kept beside its line-for-line float32 TypeScript mirror in `./artificial-mirror.ts`.
// Takes individual vec4<f32> rows (Apple Metal 3 safe: avoids array-by-value MTLCompiler crash).

export const artificialLightWgsl: string = /* wgsl */ `
const ART_TWO_PI: f32 = 6.283185307179586;
const ART_SEG_FEATHER: f32 = 0.1;
const ART_AXIS_LO: f32 = -0.35;
const ART_AXIS_HI: f32 = 0.45;
const ART_TRACK_LO: f32 = -0.15;
const ART_TRACK_HI: f32 = 0.65;
const ART_DEAD_RAIL_EMBER: f32 = 0.08;

fn artificialSegValueWgsl(idx: u32, deadMask: u32, dimMask: u32, dimGain: f32) -> f32 {
  if (idx < 32u) {
    if (((deadMask >> idx) & 1u) != 0u) {
      return 0.0;
    }
    if (((dimMask >> idx) & 1u) != 0u) {
      return dimGain;
    }
  }
  return 1.0;
}

fn artificialSegmentHealthWgsl(
  sNorm: f32,
  segCountF: f32,
  deadMaskF: f32,
  dimMaskF: f32,
  dimGain: f32,
) -> f32 {
  let segCount = max(u32(max(round(segCountF), 1.0)), 1u);
  let deadMask = u32(round(max(deadMaskF, 0.0)));
  let dimMask = u32(round(max(dimMaskF, 0.0)));
  let scaled = fract(sNorm) * f32(segCount);
  let idx = u32(floor(scaled)) % segCount;
  let local = fract(scaled);
  let cur = artificialSegValueWgsl(idx, deadMask, dimMask, dimGain);

  if (local < ART_SEG_FEATHER) {
    let prevIdx = (idx + segCount - 1u) % segCount;
    let prev = artificialSegValueWgsl(prevIdx, deadMask, dimMask, dimGain);
    let t = smoothstep(0.0, 1.0, 0.5 + 0.5 * (local / ART_SEG_FEATHER));
    return prev + (cur - prev) * t;
  }
  if (local > 1.0 - ART_SEG_FEATHER) {
    let nextIdx = (idx + 1u) % segCount;
    let next = artificialSegValueWgsl(nextIdx, deadMask, dimMask, dimGain);
    let t = smoothstep(0.0, 1.0, 0.5 + 0.5 * ((1.0 - local) / ART_SEG_FEATHER));
    return next + (cur - next) * t;
  }
  return cur;
}

// Evaluates Scheme C artificial lighting at (sNorm in [0, 1), uNorm in [-1, 1]) from the
// 4 vec4 rows of FrameUniforms.light packed by artificialPackUniforms().
fn artificialLightSampleAtVec4(
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
  sNorm: f32,
  uNorm: f32,
) -> LightSampleWgsl {
  let halfWidthOverR = l0.z;
  let nightFloor = l0.w;

  let artKind = l1.x;
  let dayPhase = l1.y;
  let q = l1.w;

  let globalFlicker = l2.x;
  let segCountF = max(l2.y, 1.0);
  let deadMaskF = l2.z;
  let dimMaskF = l2.w;
  let dimGain = l3.x;

  if (artKind < 0.5) {
    // Axis-line: cycles brightness over dayLengthS, light straight overhead.
    let cycle = smoothstep(ART_AXIS_LO, ART_AXIS_HI, -cos(ART_TWO_PI * dayPhase));
    let segHealth = artificialSegmentHealthWgsl(sNorm, segCountF, deadMaskF, dimMaskF, dimGain);
    let sunVisible = clamp(cycle * segHealth * globalFlicker, 0.0, 1.0);

    let invSeg = 1.0 / segCountF;
    let nLeft = artificialSegmentHealthWgsl(fract(sNorm - invSeg), segCountF, deadMaskF, dimMaskF, dimGain);
    let nRight = artificialSegmentHealthWgsl(fract(sNorm + invSeg), segCountF, deadMaskF, dimMaskF, dimGain);
    let spill = (nLeft + nRight) * 0.5 * cycle * globalFlicker;
    let skyLight = nightFloor + (1.0 - nightFloor) * clamp(0.85 * sunVisible + 0.15 * spill, 0.0, 1.0);
    return LightSampleWgsl(vec3<f32>(0.0, 0.0, 1.0), sunVisible, skyLight);
  }

  // Track-sun: moving shrouded sun on inner track at radius q * R.
  let localFrac = fract(dayPhase - sNorm);
  let delta = (localFrac - 0.5) * ART_TWO_PI;
  let uOverR = uNorm * halfWidthOverR;
  let vx = q * sin(delta);
  let vy = -uOverR;
  let vz = 1.0 - q * cos(delta);
  let v = vec3<f32>(vx, vy, vz);
  let vLen2 = dot(v, v);
  let sunDirLocal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    v * inverseSqrt(max(vLen2, 1e-12)),
    vLen2 > 1e-12,
  );

  let cosD = cos(delta);
  let beam = smoothstep(ART_TRACK_LO, ART_TRACK_HI, cosD);
  let sunSNorm = fract(dayPhase + 0.5);
  let rawRailHealth = artificialSegmentHealthWgsl(sunSNorm, segCountF, deadMaskF, dimMaskF, dimGain);
  let railHealth = ART_DEAD_RAIL_EMBER + (1.0 - ART_DEAD_RAIL_EMBER) * rawRailHealth;
  let sunVisible = clamp(beam * railHealth * globalFlicker, 0.0, 1.0);

  let tw = smoothstep(-0.35, 0.35, cosD) * railHealth * globalFlicker;
  let skyLight = nightFloor + (1.0 - nightFloor) * clamp(0.75 * sunVisible + 0.25 * tw, 0.0, 1.0);
  return LightSampleWgsl(sunDirLocal, sunVisible, skyLight);
}
`;
