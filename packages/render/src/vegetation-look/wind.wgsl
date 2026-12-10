// Shared periodic wind field for trees, ground cover, and future cloth/water ripples (#162).
// Replaces the neutral stub introduced by `render-hifi-integration` (#152), keeping `windOffset`'s
// exact signature. Zero extra bindings: driven entirely by `frame.wind` (`xy` = velocity along
// +s/+u in m/s, `z` = gust strength 0..1, `w` = wind time in seconds).
//
// Floating-origin precision: callers should add the float64-wrapped origin phase from CPU
// `wrapWindOriginSU(originS, originU)` (in [0, 1024)) to origin-relative `(ds, du)` so 1 km
// floating-origin rebases never cause wind phase jumps, even on great rings.

const WIND_PERIOD_M: f32 = 1024.0;
const INV_WIND_PERIOD_M: f32 = 1.0 / 1024.0;
const WIND_TAU: f32 = 6.283185307179586;

// Metal-3 fast-math-safe ordered finite sanitizers (zero self-equality idioms).
fn windSafeFinite(v: f32, limit: f32) -> f32 {
  let ok = v >= -1e20 && v <= 1e20;
  return select(0.0, clamp(v, -limit, limit), ok);
}

fn windSafeFinite2(v: vec2<f32>, limit: f32) -> vec2<f32> {
  let ok = (v >= vec2<f32>(-1e20)) & (v <= vec2<f32>(1e20));
  return select(vec2<f32>(0.0), clamp(v, vec2<f32>(-limit), vec2<f32>(limit)), ok);
}

fn windSafeUnit(v: f32) -> f32 {
  let ok = v >= 0.0 && v <= 1e20;
  return select(select(0.0, 1.0, v > 1e20), min(v, 1.0), ok);
}

fn windWrapPeriod(v: f32, period: f32, invPeriod: f32) -> f32 {
  let w = v - floor(v * invPeriod) * period;
  return select(0.0, w, w >= 0.0 && w < period);
}

fn windWrapPeriod2(v: vec2<f32>, period: f32, invPeriod: f32) -> vec2<f32> {
  let w = v - floor(v * invPeriod) * period;
  return select(vec2<f32>(0.0), w, (w >= vec2<f32>(0.0)) & (w < vec2<f32>(period)));
}

fn windWrapPeriod4(v: vec4<f32>, period: f32, invPeriod: f32) -> vec4<f32> {
  let w = v - floor(v * invPeriod) * period;
  return select(vec4<f32>(0.0), w, (w >= vec4<f32>(0.0)) & (w < vec4<f32>(period)));
}

fn windHash2Mixed(mixed: u32) -> f32 {
  var h = mixed;
  h ^= h >> 15u;
  h *= 0x85ebca6bu;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn windHash2(ix: u32, iy: u32, salt: u32) -> f32 {
  return windHash2Mixed((ix * 0x27d4eb2du) ^ (iy * 0x165667b1u) ^ salt);
}

// C2-continuous periodic 2D value noise on a power-of-two lattice cell grid, output in [0, 1].
fn windNoisePeriodic(coord: vec2<f32>, cellPeriod: f32, invPeriod: f32, mask: u32, salt: u32) -> f32 {
  let w = windWrapPeriod2(coord, cellPeriod, invPeriod);
  let f = floor(w);
  let t = w - f;
  let u = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  let i0 = vec2<u32>(f) & vec2<u32>(mask);
  let i1 = (i0 + vec2<u32>(1u)) & vec2<u32>(mask);
  let xm0 = i0.x * 0x27d4eb2du;
  let xm1 = i1.x * 0x27d4eb2du;
  let ym0 = (i0.y * 0x165667b1u) ^ salt;
  let ym1 = (i1.y * 0x165667b1u) ^ salt;
  let n00 = windHash2Mixed(xm0 ^ ym0);
  let n10 = windHash2Mixed(xm1 ^ ym0);
  let n01 = windHash2Mixed(xm0 ^ ym1);
  let n11 = windHash2Mixed(xm1 ^ ym1);
  let a = n00 + u.x * (n10 - n00);
  let b = n01 + u.x * (n11 - n01);
  return a + u.y * (b - a);
}

// Evaluates the shared travelling wind field at world tangent coordinates `worldSU` (m).
// Returns `vec3(velS, velU, gust01)`: horizontal wind velocity (m/s) and normalized gust 0..1.
// Returns strict `vec3(0.0)` in still air (`length(wind.xy) < 1e-4 && wind.z <= 0.0`).
fn windAt(worldSU: vec2<f32>, wind: vec4<f32>) -> vec3<f32> {
  let baseVel = windSafeFinite2(wind.xy, 1e4);
  let speed2 = dot(baseVel, baseVel);
  let gustStrength = windSafeUnit(wind.z);
  if (!(speed2 >= 1e-8 && speed2 <= 1e20) && gustStrength <= 0.0) {
    return vec3<f32>(0.0);
  }
  let invSpeed = inverseSqrt(max(speed2, 1e-8));
  let speed = speed2 * invSpeed;
  // Keep a deterministic drift axis when only ambient gust turbulence is active.
  let dir = select(vec2<f32>(0.8574929, 0.51449576), baseVel * invSpeed, speed >= 1e-4);
  let perp = vec2<f32>(-dir.y, dir.x);
  let t = windSafeFinite(wind.w, 1e12);

  // Advect two coherent gust octaves downwind (64 m macro fronts + 32 m rolling streaks).
  let advDist = max(speed * 1.25, 1.5 * gustStrength) * t;
  let detailDir = dir * 1.65 - perp * 0.25;
  let shifts = windWrapPeriod4(
    vec4<f32>(dir, detailDir) * advDist,
    WIND_PERIOD_M,
    INV_WIND_PERIOD_M,
  );

  let pMacro = (worldSU - shifts.xy) * (1.0 / 64.0);
  let pDetail = (worldSU - shifts.zw) * (1.0 / 32.0);
  let nMacro = windNoisePeriodic(pMacro, 16.0, 1.0 / 16.0, 15u, 0x574e4431u);
  let nDetail = windNoisePeriodic(pDetail, 32.0, 1.0 / 32.0, 31u, 0x574e4432u);
  let nCross = windNoisePeriodic(pDetail + vec2<f32>(5.3, 11.7), 32.0, 1.0 / 32.0, 31u, 0x574e4433u);

  let rawGust = clamp(nMacro * 0.68 + nDetail * 0.32, 0.0, 1.0);
  let gust01 = rawGust * gustStrength;
  let surgeScale = max(speed, 2.2) * gustStrength;
  let alongSurge = (rawGust - 0.35) * 1.35 * surgeScale;
  let crossSway = (nCross * 2.0 - 1.0) * 0.48 * surgeScale;
  let vel = baseVel + dir * alongSurge + perp * crossSway;
  return vec3<f32>(vel.x, vel.y, gust01);
}

// Primary hook contract shared with `render-hifi-integration` (#152).
// - `worldPos`: origin-wrapped ring tangent coordinates `(+s, +u, +h)` in metres.
// - `stiffness`: 1.0 = rigidly pinned root (`vec3(0.0)`), 0.0 = full wind flex.
// - `phase`: per-instance phase offset (radians) to break mechanical synchrony.
// - `wind`: `frame.wind` (`velS, velU, gustStrength, windTimeS`).
fn windOffsetFromSample(
  worldPos: vec3<f32>,
  flex: f32,
  phase: f32,
  wind: vec4<f32>,
  sample: vec3<f32>,
) -> vec3<f32> {
  let vel = windSafeFinite2(sample.xy, 1e4);
  let gust = windSafeUnit(sample.z);
  let velMag2 = dot(vel, vel);
  if (!(velMag2 >= 1e-8 && velMag2 <= 1e20) && gust <= 0.0) {
    return vec3<f32>(0.0);
  }

  let invSpeed = inverseSqrt(max(velMag2, 1e-8));
  let speed = velMag2 * invSpeed;
  let dir = select(vec2<f32>(0.8574929, 0.51449576), vel * invSpeed, speed >= 1e-4);
  let perp = vec2<f32>(-dir.y, dir.x);
  let t = windSafeFinite(wind.w, 1e12);

  // Use the spatially uniform base wind speed for frequency terms so phase gradients stay bounded
  // even at large `windTime`; local gust variations enter via bounded phase offset and amplitude.
  let meanSpeed = min(length(windSafeFinite2(wind.xy, 1e4)), 18.0);
  let wsu = windWrapPeriod2(worldPos.xy, WIND_PERIOD_M, INV_WIND_PERIOD_M);
  let safePhase = windSafeFinite(phase, 1e6);
  let safeZ = windSafeFinite(worldPos.z, 1e6);
  let spatialWave = wsu.x * 0.24543693 + wsu.y * 0.14726216; // exact integer cycles over 1024 m (40, 24)
  let freqs = vec2<f32>(1.35 + 0.14 * meanSpeed, 2.15 + 0.11 * meanSpeed);
  let wrappedT = windWrapPeriod2(t * freqs, WIND_TAU, 1.0 / WIND_TAU);
  let swayPhase = wrappedT.x + spatialWave + safePhase + gust * 1.6 + safeZ * 0.18;
  let crossPhase = wrappedT.y - spatialWave * 0.75 + safePhase * 1.37 + gust * 2.2;

  let leanAmp = min(speed * 0.055, 1.15);
  let oscAmp = (0.045 + 0.028 * min(speed, 14.0)) * (0.35 + 0.65 * gust);
  let along = (leanAmp + sin(swayPhase) * oscAmp) * flex;
  let lateral = cos(crossPhase) * (oscAmp * 0.45) * flex;
  let horiz = dir * along + perp * lateral;
  // Gentle arc-length vertical dip prevents obvious stretching on strong gusts.
  let hDrop = -min((along * along + lateral * lateral) * 0.28, 0.35 * flex);
  return vec3<f32>(horiz.x, horiz.y, hDrop);
}

fn windOffset(worldPos: vec3<f32>, stiffness: f32, phase: f32, wind: vec4<f32>) -> vec3<f32> {
  let stiffOk = stiffness >= -1e20 && stiffness <= 1e20;
  let flex = select(0.0, 1.0 - clamp(stiffness, 0.0, 1.0), stiffOk);
  if (flex <= 0.0) {
    return vec3<f32>(0.0);
  }
  return windOffsetFromSample(worldPos, flex, phase, wind, windAt(worldPos.xy, wind));
}

// Specialized helper for tree mesh vertices (trunk sway + high-frequency leaf flutter).
// Keeps `swayWeight <= 0.0` strictly pinned at `(0.0, 0.0, 0.0)`.
fn windTreeDisplacement(
  worldSU: vec2<f32>,
  localPos: vec3<f32>,
  swayWeight: f32,
  isLeaf: f32,
  phase: f32,
  wind: vec4<f32>,
) -> vec3<f32> {
  let sway = windSafeUnit(swayWeight);
  if (sway <= 0.0) {
    return vec3<f32>(0.0);
  }
  let bend = sway * sqrt(sway);
  let wSample = windAt(worldSU, wind);
  let safeLocalZ = windSafeFinite(localPos.z, 1e4);
  let baseDisp = windOffsetFromSample(vec3<f32>(worldSU.x, worldSU.y, safeLocalZ), bend, phase, wind, wSample);
  let leafMask = windSafeUnit(isLeaf);
  if (leafMask <= 0.0) {
    return baseDisp;
  }
  let speed = length(wSample.xy);
  if (speed < 1e-4 && wSample.z <= 0.0) {
    return baseDisp;
  }
  let t = windSafeFinite(wind.w, 1e12);
  let meanSpeed = min(length(windSafeFinite2(wind.xy, 1e4)), 16.0);
  let fFreq = 4.1 + 0.35 * meanSpeed;
  let safePhase = windSafeFinite(phase, 1e6);
  let safeLocalXY = windSafeFinite2(localPos.xy, 1e4);
  let localArg = safePhase * 2.7 + safeLocalXY.x * 1.9 + safeLocalXY.y * 2.3 + safeLocalZ * 1.3;
  // Wrap each channel independently modulo TAU so non-integer frequency ratios never jump at 2pi.
  let fAngleBase = windWrapPeriod4(
    vec4<f32>(t * fFreq, t * (fFreq * 1.13), t * (fFreq * 0.79), 0.0),
    WIND_TAU,
    1.0 / WIND_TAU,
  );
  let fAngleX = fAngleBase.x + localArg;
  let fAngleY = fAngleBase.y + localArg * 1.13 + 0.7;
  let fAngleZ = fAngleBase.z + localArg * 0.79;
  let fAmp = (0.018 + 0.052 * wSample.z + 0.004 * min(speed, 16.0)) * sway * leafMask;
  let flutter = vec3<f32>(sin(fAngleX) * fAmp, cos(fAngleY) * fAmp * 0.8, sin(fAngleZ) * fAmp * 0.35);
  return baseDisp + flutter;
}

// Specialized helper for ground-cover blades moving in phase with overhead canopy gusts,
// reusing an existing `windAt` sample so prepass shaders avoid sampling wind noise twice.
fn windBladeDisplacementFromSample(
  worldSU: vec2<f32>,
  bladeHeightM: f32,
  verticalFrac: f32,
  flexibility: f32,
  phase: f32,
  wind: vec4<f32>,
  sample: vec3<f32>,
) -> vec3<f32> {
  let lv = windSafeUnit(verticalFrac);
  let flex = windSafeUnit(flexibility) * lv * lv;
  if (flex <= 0.0 || !(bladeHeightM > 0.0 && bladeHeightM <= 1e4)) {
    return vec3<f32>(0.0);
  }
  let raw = windOffsetFromSample(
    vec3<f32>(worldSU.x, worldSU.y, lv * bladeHeightM),
    flex,
    phase,
    wind,
    sample,
  );
  let r2 = raw.x * raw.x + raw.y * raw.y;
  if (!(r2 > 0.0 && r2 <= 1e20)) {
    return vec3<f32>(0.0);
  }
  let scaleH = min(bladeHeightM * 0.85, 1.4);
  return vec3<f32>(raw.x * scaleH, raw.y * scaleH, -min(r2 * scaleH * 0.32, lv * bladeHeightM * 0.38));
}

// Specialized helper for ground-cover blades moving in phase with overhead canopy gusts.
// Keeps blade root (`verticalFrac <= 0.0`) strictly pinned at `(0.0, 0.0, 0.0)`.
fn windBladeDisplacement(
  worldSU: vec2<f32>,
  bladeHeightM: f32,
  verticalFrac: f32,
  flexibility: f32,
  phase: f32,
  wind: vec4<f32>,
) -> vec3<f32> {
  let lv = windSafeUnit(verticalFrac);
  let flex = windSafeUnit(flexibility) * lv * lv;
  if (flex <= 0.0 || !(bladeHeightM > 0.0 && bladeHeightM <= 1e4)) {
    return vec3<f32>(0.0);
  }
  return windBladeDisplacementFromSample(
    worldSU,
    bladeHeightM,
    lv,
    flexibility,
    phase,
    wind,
    windAt(worldSU, wind),
  );
}
