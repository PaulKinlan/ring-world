// WGSL mirror of the cylinder light-source model in `../cylinder-sources/cylinder-sources.ts`
// (decision 2026-12-10-cylinder-light-sources). Each function takes one source's fields as scalar
// arguments, so the caller unpacks its own uniform layout and no struct or array is passed by value
// (Apple Metal 3 safe, like `artificial-wgsl.ts`). Constants and formulas match the CPU functions
// line for line; the browser parity test compares them in float32 against float64.
// `cylSourcesLight` is the shader twin of `cylinderSourcesLightInto` (`../cylinder-sources/frame-light.ts`)
// and backs the `LIGHT_KIND_CYLINDER_SOURCES` branch of `lightSampleAtVec4x4` (`./light-wgsl.ts`).

import {
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_NIGHT_DIRECTION_SHARE,
  CYLINDER_SKY_NIGHT_FLOOR,
} from '../cylinder-sources/frame-light.ts';

export const cylinderSourcesWgsl: string = /* wgsl */ `
const CYL_TWO_PI: f32 = 6.283185307179586;
const CYL_PI: f32 = 3.141592653589793;
const CYL_DAY_START: f32 = 0.25;
const CYL_DAY_END: f32 = 0.75;
const CYL_DAWN_FRACTION: f32 = 0.1;
const CYL_STRIP_EDGE_FRACTION: f32 = 0.05;
const CYL_LAMP_SMOOTH_HI: f32 = 0.4;
const CYL_SKY_NIGHT_FLOOR: f32 = ${CYLINDER_SKY_NIGHT_FLOOR.toFixed(4)};
const CYL_LAMP_DAYLIGHT_W_M2: f32 = ${CYLINDER_LAMP_DAYLIGHT_W_M2.toFixed(1)};
const CYL_NIGHT_DIRECTION_SHARE: f32 = ${CYLINDER_NIGHT_DIRECTION_SHARE.toFixed(4)};

fn cylDayFraction(timeS: f32, dayLengthS: f32, phase: f32) -> f32 {
  return fract(phase + timeS / dayLengthS);
}

// Signed difference a - b wrapped to (-pi, pi]; floor-based because WGSL % truncates.
fn cylAngleDelta(a: f32, b: f32) -> f32 {
  let x = a - b;
  let d = x - CYL_TWO_PI * floor(x / CYL_TWO_PI);
  return select(d, d - CYL_TWO_PI, d > CYL_PI);
}

// Mirror state of a window source: x = beam tilt in radians, y = how open the mirror is.
fn windowMirrorStateWgsl(dayLengthS: f32, phase: f32, maxTiltRad: f32, timeS: f32) -> vec2<f32> {
  let f = cylDayFraction(timeS, dayLengthS, phase);
  if (f <= CYL_DAY_START || f >= CYL_DAY_END) {
    return vec2<f32>(0.0, 0.0);
  }
  let u = (f - CYL_DAY_START) / (CYL_DAY_END - CYL_DAY_START);
  let open = smoothstep(0.0, CYL_DAWN_FRACTION, u) * smoothstep(0.0, CYL_DAWN_FRACTION, 1.0 - u);
  return vec2<f32>((2.0 * u - 1.0) * maxTiltRad, open);
}

// Landing-patch coverage at thetaRad times how open the mirror is (windowBeamCoverage): the strip loop.
fn cylWindowCoverageLoop(bands: f32, tiltRad: f32, open: f32, thetaRad: f32) -> f32 {
  if (open == 0.0) {
    return 0.0;
  }
  let stripArc = CYL_TWO_PI / bands;
  let half = stripArc / 2.0;
  let edge = stripArc * CYL_STRIP_EDGE_FRACTION;
  var sum = 0.0;
  let count = u32(round(bands));
  for (var j: u32 = 1u; j < count; j = j + 2u) {
    let centre = (f32(j) + 0.5) * stripArc;
    let landing = centre + CYL_PI - 2.0 * tiltRad;
    let off = abs(cylAngleDelta(thetaRad, landing));
    sum = sum + (1.0 - smoothstep(half - edge, half + edge, off));
  }
  return sum * open;
}

// The same coverage from the nearest landing patch only, in closed form: equal to the strip loop,
// because landing patches never overlap (each covers 1.1 strip arcs with its edge fades, and
// landings are 2 strip arcs apart), so at most one patch covers any theta. Constant work per call.
fn cylWindowCoverageNearest(bands: f32, tiltRad: f32, open: f32, thetaRad: f32) -> f32 {
  if (open == 0.0) {
    return 0.0;
  }
  let stripArc = CYL_TWO_PI / bands;
  let half = stripArc / 2.0;
  let edge = stripArc * CYL_STRIP_EDGE_FRACTION;
  let spacing = 2.0 * stripArc;
  // Landing of window j = 1 (centre 1.5 strips); the others follow every two strips.
  let x = thetaRad - (1.5 * stripArc + CYL_PI - 2.0 * tiltRad);
  let off = abs(x - spacing * round(x / spacing));
  return (1.0 - smoothstep(half - edge, half + edge, off)) * open;
}

// Floor irradiance at thetaRad from the star through the windows, as a fraction of the flux sent in.
fn sunThroughWindowsIrradianceWgsl(
  bands: f32,
  dayLengthS: f32,
  phase: f32,
  maxTiltRad: f32,
  thetaRad: f32,
  timeS: f32,
) -> f32 {
  let state = windowMirrorStateWgsl(dayLengthS, phase, maxTiltRad, timeS);
  return cylWindowCoverageLoop(bands, state.x, state.y, thetaRad) * cos(state.x);
}

// Irradiance in W/m^2 on a wall of radius radiusM from an axial line lamp.
fn axialLineIrradianceWgsl(
  powerWPerM: f32,
  dayLengthS: f32,
  phase: f32,
  radiusM: f32,
  timeS: f32,
) -> f32 {
  let f = cylDayFraction(timeS, dayLengthS, phase);
  let level = clamp(-cos(CYL_TWO_PI * f), 0.0, 1.0);
  return (powerWPerM / (CYL_TWO_PI * radiusM)) * smoothstep(0.0, CYL_LAMP_SMOOTH_HI, level);
}

// Lamp level in [0, 1]: wall irradiance over full daylight, from the packed lamp and clock rows.
fn cylLampLevel(lamp: vec4<f32>, clock: vec4<f32>) -> f32 {
  if (lamp.x <= 0.0) {
    return 0.0;
  }
  return min(axialLineIrradianceWgsl(lamp.x, lamp.y, lamp.z, lamp.w, clock.y) / CYL_LAMP_DAYLIGHT_W_M2, 1.0);
}

struct CylSourcesLight {
  sunDirLocal: vec3<f32>,
  sunVisible: f32,
  skyLight: f32,
};

// Twin of writeCylinderLightDirection: V / |V| at |V| >= CYL_NIGHT_DIRECTION_SHARE; below, the
// elevation angle moves from the lit one (straight up when |V| <= 1e-6) toward -pi/2 by
// 1 - smoothstep(0, 1, |V| / share), keeping the lit lean along x, exactly (0, 0, -1) at |V| = 0.
fn cylLightDirection(v: vec2<f32>, len: f32) -> vec3<f32> {
  if (len >= CYL_NIGHT_DIRECTION_SHARE) {
    return vec3<f32>(v.x / len, 0.0, v.y / len);
  }
  let share = smoothstep(0.0, 1.0, len / CYL_NIGHT_DIRECTION_SHARE);
  if (share == 0.0) {
    return vec3<f32>(0.0, 0.0, -1.0);
  }
  let lean = select(1.0, -1.0, v.x < 0.0);
  let litElev = select(0.5 * CYL_PI, atan2(v.y, abs(v.x)), len > 1e-6);
  let elev = -0.5 * CYL_PI + (litElev + 0.5 * CYL_PI) * share;
  return vec3<f32>(lean * cos(elev), 0.0, sin(elev));
}

// Shader twin of cylinderSourcesLightInto from the packed source rows (packCylinderSourceRows):
// the window beam from (-sin tilt, 0, cos tilt) with visibility = coverage * open, the lamp from
// overhead with visibility = lamp level, summed as vectors; sunVisible = min(|sum|, 1), the
// direction from cylLightDirection (below the horizon when the sources are dark). nearest
// selects the closed-form landing patch instead of the strip loop (the same value).
fn cylSourcesLight(win: vec4<f32>, lamp: vec4<f32>, clock: vec4<f32>, sNorm: f32, nearest: bool) -> CylSourcesLight {
  let theta = CYL_TWO_PI * sNorm;
  var v = vec2<f32>(0.0);
  var admitted = 0.0;
  if (win.x >= 2.0) {
    let state = windowMirrorStateWgsl(win.y, win.z, win.w, clock.x);
    var visibility = 0.0;
    if (nearest) {
      visibility = cylWindowCoverageNearest(win.x, state.x, state.y, theta);
    } else {
      visibility = cylWindowCoverageLoop(win.x, state.x, state.y, theta);
    }
    let cosTilt = cos(state.x);
    v = vec2<f32>(-sin(state.x) * visibility, cosTilt * visibility);
    admitted = state.y * cosTilt;
  }
  let level = cylLampLevel(lamp, clock);
  v.y = v.y + level;
  admitted = admitted + level;
  let len = length(v);
  let dir = cylLightDirection(v, len);
  return CylSourcesLight(
    dir,
    min(len, 1.0),
    CYL_SKY_NIGHT_FLOOR + (1.0 - CYL_SKY_NIGHT_FLOOR) * min(admitted, 1.0),
  );
}
`;
