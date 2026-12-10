// Resonance Echo-Stones shader (`?flags=echo-stones`, Refs #193).
// Composed after FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, shadowAtWgsl(1), and ambientSampleWgsl(2).
// Renders faceted monoliths + brass tuning collars + crystal resonator bands (`vsMonolith` / `fsMonolith`)
// and WCAG-safe (`< 1 Hz`) additive HDR harmonic pulse rings (`vsPulseRing` / `fsPulseRing`).

struct EchoParams {
  // x: drawDistanceM, y: fadeStartM, z: timeS, w: motionScale (0 when reduced-motion)
  config: vec4<f32>,
  // x: visibleCount, y: reserved, z: reserved, w: reserved
  counts: vec4<f32>,
};

struct EchoStoneInstance {
  // x: ds (m), y: du (m), z: absH (m), w: scale
  relOriginScale: vec4<f32>,
  // xyz: unit surface up normal, w: patina [0..1]
  upAndPatina: vec4<f32>,
  // rgb: stone base albedo, w: camera distance (m)
  baseColorDist: vec4<f32>,
  // rgb: resonant crystal/pulse glow HDR color, w: activation [0..1]
  glowColorAct: vec4<f32>,
  // x: timbreIdx, y: cadenceHz, z: seedPhase [0..1], w: pulseRadiusM
  pulseInfo: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> echoParams: EchoParams;
@group(0) @binding(2) var<storage, read> stones: array<EchoStoneInstance>;

struct MonoVIn {
  // xyz: local monolith pos (m), w: accent (0 = stone, 0.55 = brass collar, 1.0 = crystal prism)
  @location(0) posAccent: vec4<f32>,
  // xyz: outward unit normal, w: roughness [0..1]
  @location(1) normRough: vec4<f32>,
};

struct MonoVOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) camRelPos: vec3<f32>,
  @location(2) @interpolate(flat) albedo: vec3<f32>,
  @location(3) @interpolate(flat) emissive: vec3<f32>,
  // x: specPow, y: specScale
  @location(4) @interpolate(flat) specParams: vec2<f32>,
};

// Pipeline specialization flags set by EchoStonesPass (keeps f32 path identical with zero shader variants).
override ECHO_AMBIENT_SAMPLE: bool = true;
override ECHO_REDUCED_MOTION: bool = false;

// Clip position outside the view volume (x > w): every triangle of a culled instance is rejected before rasterization.
const ECHO_CULLED_CLIP: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);
const ECHO_HDR_CAP: f32 = 2.4;

// Metal-3 fast-math-safe ordered finite sanitizers (avoid self-equality idioms).
fn clampEchoHdr(rawCol: vec3<f32>) -> vec3<f32> {
  let inRange = (rawCol >= vec3<f32>(0.0)) & (rawCol <= vec3<f32>(1e20));
  let safe = select(
    select(vec3<f32>(0.0), vec3<f32>(ECHO_HDR_CAP), rawCol > vec3<f32>(1e20)),
    rawCol,
    inRange,
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  if (peak <= ECHO_HDR_CAP) {
    return safe;
  }
  return safe * (ECHO_HDR_CAP / peak);
}

fn echoSafeF16Vec3(v: vec3<f32>) -> es_v3 {
  let ok = (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1024.0));
  let clamped = select(
    select(vec3<f32>(0.0), vec3<f32>(1024.0), v > vec3<f32>(1024.0)),
    v,
    ok,
  );
  return es_v3(es_f(clamped.r), es_f(clamped.g), es_f(clamped.b));
}

fn echoSafeF16Scalar(v: f32, hi: f32) -> es_f {
  let ok = v >= 0.0 && v <= 1e20;
  return es_f(select(select(0.0, hi, v > 1e20), min(v, hi), ok));
}

struct StoneBasis {
  tangentAxis: vec3<f32>,
  bitangentAxis: vec3<f32>,
  upAxis: vec3<f32>,
};

fn buildStoneBasis(rawUp: vec3<f32>, seedPhase: f32) -> StoneBasis {
  let upLen2 = dot(rawUp, rawUp);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawUp * inverseSqrt(max(upLen2, 1e-8)),
    upLen2 > 1e-8 && upLen2 <= 1e20,
  );
  let refAxis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(N.x) > 0.9);
  let rawT = cross(refAxis, N);
  let tLen2 = dot(rawT, rawT);
  let baseT = select(
    vec3<f32>(1.0, 0.0, 0.0),
    rawT * inverseSqrt(max(tLen2, 1e-8)),
    tLen2 > 1e-8 && tLen2 <= 1e20,
  );
  let baseB = cross(N, baseT);
  let yaw = seedPhase * 6.2831853;
  let cy = cos(yaw);
  let sy = sin(yaw);
  var out: StoneBasis;
  out.tangentAxis = baseT * cy - baseB * sy;
  out.bitangentAxis = baseT * sy + baseB * cy;
  out.upAxis = N;
  return out;
}

@vertex
fn vsMonolith(in: MonoVIn, @builtin(instance_index) instIdx: u32) -> MonoVOut {
  let inst = stones[instIdx];
  let drawDist = max(40.0, echoParams.config.x);
  let fadeStart = min(max(20.0, echoParams.config.y), drawDist - 1.0);
  let distM = inst.baseColorDist.w;
  let distOk = distM >= 0.0 && distM <= 1e20;
  let distFade = select(0.0, 1.0 - smoothstep(fadeStart, drawDist, distM), distOk);
  // Instances faded to 1% or less are culled here rather than discarded per fragment, so fsMonolith
  // contains no `discard` and Apple TBDR hidden-surface removal / early depth stay enabled.
  if (distFade <= 0.01) {
    var culled = MonoVOut(
      ECHO_CULLED_CLIP,
      vec3<f32>(0.0, 0.0, 1.0),
      vec3<f32>(0.0),
      vec3<f32>(0.0),
      vec3<f32>(0.0),
      vec2<f32>(0.0),
    );
    culled.clipPos = ECHO_CULLED_CLIP;
    return culled;
  }

  let basis = buildStoneBasis(inst.upAndPatina.xyz, inst.pulseInfo.z);
  let scale = max(0.5, inst.relOriginScale.w) * distFade;
  let lp = in.posAccent.xyz * scale;
  let worldOff =
    basis.tangentAxis * lp.x +
    basis.bitangentAxis * lp.y +
    basis.upAxis * lp.z;

  let worldDs = inst.relOriginScale.x + worldOff.x;
  let worldDu = inst.relOriginScale.y + worldOff.y;
  let worldH = inst.relOriginScale.z + worldOff.z;
  let camRelPos = cylinderCamRelPos(worldDs, worldDu, worldH, frame.cameraRing.z, frame.ring.x);

  let ln = in.normRough.xyz;
  let worldLocalN =
    basis.tangentAxis * ln.x +
    basis.bitangentAxis * ln.y +
    basis.upAxis * ln.z;
  let rotN = cylinderRotateNormal(worldLocalN, worldDs, frame.ring.x);
  let rotLen2 = dot(rotN, rotN);
  let worldNormal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotN * inverseSqrt(max(rotLen2, 1e-8)),
    rotLen2 > 1e-8,
  );

  let motionScale = clamp(echoParams.config.w, 0.0, 1.0);
  let animTime = select(
    select(0.25, echoParams.config.z, motionScale > 0.5),
    0.25,
    ECHO_REDUCED_MOTION,
  );
  let phase = fract(animTime * inst.pulseInfo.y + inst.pulseInfo.z);
  let wave = 0.55 + 0.45 * sin(phase * 6.2831853);
  let act = clamp(inst.glowColorAct.w, 0.0, 1.0);

  let rough = clamp(in.normRough.w, 0.15, 0.95);
  let patina = clamp(inst.upAndPatina.w, 0.0, 1.0);
  let accent = in.posAccent.w;
  let brassColor = mix(vec3<f32>(0.54, 0.40, 0.18), vec3<f32>(0.24, 0.30, 0.22), patina);
  let baseAlbedo = inst.baseColorDist.rgb;
  let crystalDark = baseAlbedo * 0.65;
  let isCollar = step(0.35, accent) * (1.0 - step(0.8, accent));
  let isCrystal = step(0.8, accent);
  var albedo = baseAlbedo * (1.0 - patina * 0.26);
  albedo = mix(albedo, brassColor, isCollar);
  albedo = mix(albedo, crystalDark, isCrystal);
  let pulseMul = (0.32 + 0.68 * act) * wave;
  let emissive = inst.glowColorAct.rgb * (isCrystal * pulseMul * (1.0 - 0.38 * patina) * 1.45);
  let oneMinusRough = 1.0 - rough;

  var out: MonoVOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = worldNormal;
  out.camRelPos = camRelPos;
  out.albedo = albedo;
  out.emissive = emissive;
  out.specParams = vec2<f32>(mix(6.0, 56.0, oneMinusRough), oneMinusRough * 0.35);
  return out;
}

@fragment
fn fsMonolith(in: MonoVOut) -> @location(0) vec4<f32> {
  let nLen2 = dot(in.worldNormal, in.worldNormal);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.worldNormal * inverseSqrt(max(nLen2, 1e-8)),
    nLen2 > 1e-8 && nLen2 <= 1e20,
  );
  let distSq = dot(in.camRelPos, in.camRelPos);

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8 && sunLen2 <= 1e20,
  );
  let sunVis = select(0.0, clamp(frame.sunDir.w, 0.0, 1.0), frame.sunDir.w >= 0.0 && frame.sunDir.w <= 1e20);
  let sunCol = frame.sunColor.rgb;

  var ao = 1.0;
  if (ECHO_AMBIENT_SAMPLE && distSq >= 0.0 && distSq < 32400.0) {
    let distM = sqrt(distSq);
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }

  let albedo = echoSafeF16Vec3(in.albedo);
  let sunCol16 = echoSafeF16Vec3(sunCol);
  let ndotl = max(dot(N, L), 0.0);
  let V = select(
    vec3<f32>(0.0, 0.0, 1.0),
    -in.camRelPos * inverseSqrt(max(distSq, 1e-8)),
    distSq > 1e-8 && distSq <= 1e20,
  );
  let ndotv = max(dot(N, V), 0.0);
  var direct = es_v3(es_f(0.0));
  var specAmt: f32 = 0.0;
  var rimAmt: f32 = 0.0;
  if (ndotl > 0.0 && sunVis > 1e-5) {
    let sh = shadowAt(in.camRelPos, N);
    direct = albedo * sunCol16 * echoSafeF16Scalar(ndotl * 1.85 * sunVis * sh, 64.0);
    let hv = L + V;
    let hvLen2 = dot(hv, hv);
    let H = select(N, hv * inverseSqrt(max(hvLen2, 1e-8)), hvLen2 > 1e-8 && hvLen2 <= 1e20);
    let ndoth = max(dot(N, H), 0.0);
    // Power-free Blinn-Phong lobe matching smooth/rough brass & basalt finishes.
    let ndh2 = ndoth * ndoth;
    let ndh4 = ndh2 * ndh2;
    let ndh8 = ndh4 * ndh4;
    let ndh16 = ndh8 * ndh8;
    let ndh32 = ndh16 * ndh16;
    let specTight = clamp((in.specParams.x - 6.0) / 50.0, 0.0, 1.0);
    let specLobe = mix(ndh8, ndh32, specTight);
    specAmt = specLobe * in.specParams.y * sunVis * sh;
    // Grazing star-tinted silhouette rim highlight on monolith & brass collar edges.
    let f1 = 1.0 - ndotv;
    rimAmt = f1 * f1 * f1 * sunVis * sh * 0.22;
  }

  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol16 * es_f(0.28 * sunVis), es_v3(es_f(0.035), es_f(0.048), es_f(0.072)));
  let groundBounce = es_v3(es_f(0.06), es_f(0.055), es_f(0.045)) * es_f(0.3 + 0.7 * sunVis);
  let hemi = mix(groundBounce, skyCol, es_f(upFactor));
  let emissive16 = echoSafeF16Vec3(in.emissive);

  let rawColor = vec3<f32>(
    albedo * hemi * echoSafeF16Scalar(ao, 2.0) +
      direct +
      sunCol16 * echoSafeF16Scalar(specAmt + rimAmt, 64.0) +
      emissive16,
  );
  return vec4<f32>(clampEchoHdr(rawColor), 1.0);
}

struct RingVOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localUv: vec2<f32>,
  @location(1) @interpolate(flat) preGlow: vec3<f32>,
  // x: p1, y: p2, z: band1Scale, w: band2Scale
  @location(2) @interpolate(flat) ringParams: vec4<f32>,
};

@vertex
fn vsPulseRing(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) instIdx: u32,
) -> RingVOut {
  let inst = stones[instIdx];
  let drawDist = max(40.0, echoParams.config.x);
  let fadeStart = min(max(20.0, echoParams.config.y), drawDist - 1.0);
  let distM = inst.baseColorDist.w;
  let distOk = distM >= 0.0 && distM <= 1e20;
  let distFade = select(0.0, 1.0 - smoothstep(fadeStart, drawDist, distM), distOk);
  // fsPulseRing adds nothing when distFade <= 0.01, so skip rasterizing the quad entirely.
  if (distFade <= 0.01) {
    var culled = RingVOut(
      ECHO_CULLED_CLIP,
      vec2<f32>(0.0),
      vec3<f32>(0.0),
      vec4<f32>(0.0),
    );
    culled.clipPos = ECHO_CULLED_CLIP;
    return culled;
  }

  var corners = array<vec2<f32>, 4>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(-1.0, 1.0),
    vec2<f32>(1.0, 1.0),
  );
  let uv = corners[min(vid, 3u)];
  let radiusM = max(0.8, inst.pulseInfo.w) * distFade;
  let basis = buildStoneBasis(inst.upAndPatina.xyz, inst.pulseInfo.z);
  let worldOff =
    basis.tangentAxis * (uv.x * radiusM) +
    basis.bitangentAxis * (uv.y * radiusM) +
    basis.upAxis * 0.14;

  let worldDs = inst.relOriginScale.x + worldOff.x;
  let worldDu = inst.relOriginScale.y + worldOff.y;
  let worldH = inst.relOriginScale.z + worldOff.z;
  let camRelPos = cylinderCamRelPos(worldDs, worldDu, worldH, frame.cameraRing.z, frame.ring.x);

  let motionScale = clamp(echoParams.config.w, 0.0, 1.0);
  let animTime = select(
    select(0.25, echoParams.config.z, motionScale > 0.5),
    0.25,
    ECHO_REDUCED_MOTION,
  );
  let phase = fract(animTime * inst.pulseInfo.y + inst.pulseInfo.z);
  let p1 = mix(0.24, 0.92, phase);
  let p2 = mix(0.24, 0.92, fract(phase + 0.5));
  let band1Scale = 1.0 - smoothstep(0.55, 0.96, p1);
  let band2Scale = 0.72 * (1.0 - smoothstep(0.55, 0.96, p2));
  let actBoost = 0.35 + 0.95 * clamp(inst.glowColorAct.w, 0.0, 1.0);
  let patinaFade = 1.0 - 0.40 * clamp(inst.upAndPatina.w, 0.0, 1.0);
  let glowScale = actBoost * patinaFade * distFade;

  var out: RingVOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.localUv = uv;
  out.preGlow = max(inst.glowColorAct.rgb * glowScale, vec3<f32>(0.0));
  out.ringParams = vec4<f32>(p1, p2, band1Scale, band2Scale);
  return out;
}

@fragment
fn fsPulseRing(in: RingVOut) -> @location(0) vec4<f32> {
  let rawR2 = dot(in.localUv, in.localUv);
  let r2 = select(2.0, rawR2, rawR2 >= 0.0 && rawR2 <= 1e20);
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let r = sqrt(r2);
  let d1 = (r - in.ringParams.x) * 18.0;
  let d2 = (r - in.ringParams.y) * 18.0;
  let band1 = exp(-(d1 * d1)) * in.ringParams.z;
  let band2 = exp(-(d2 * d2)) * in.ringParams.w;
  let baseHalo = exp(r2 * -11.56) * 0.28;
  let edgeFade = 1.0 - smoothstep(0.75, 1.0, r);
  let intensity = (band1 + band2 + baseHalo) * edgeFade;
  let glow16 = echoSafeF16Vec3(in.preGlow) * echoSafeF16Scalar(intensity, 64.0);
  return vec4<f32>(clampEchoHdr(vec3<f32>(glow16)), 0.0);
}
