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
  @location(2) baseAlbedo: vec3<f32>,
  @location(3) glowColor: vec3<f32>,
  // x: roughness, y: patina [0..1], z: accent, w: pulseEnvelope * activation
  @location(4) matData: vec4<f32>,
};

// Clip position outside the view volume (x > w): every triangle of a culled instance is rejected before rasterization.
const ECHO_CULLED_CLIP: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);

struct StoneBasis {
  tangentAxis: vec3<f32>,
  bitangentAxis: vec3<f32>,
  upAxis: vec3<f32>,
};

fn buildStoneBasis(rawUp: vec3<f32>, seedPhase: f32) -> StoneBasis {
  let upLen2 = dot(rawUp, rawUp);
  let N = select(vec3<f32>(0.0, 0.0, 1.0), rawUp * inverseSqrt(max(upLen2, 1e-8)), upLen2 > 1e-8);
  let refAxis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(N.x) > 0.9);
  let rawT = cross(refAxis, N);
  let tLen2 = dot(rawT, rawT);
  let baseT = select(vec3<f32>(1.0, 0.0, 0.0), rawT * inverseSqrt(max(tLen2, 1e-8)), tLen2 > 1e-8);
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
  let distFade = 1.0 - smoothstep(fadeStart, drawDist, distM);
  // Instances faded to 1% or less are culled here rather than discarded per fragment, so fsMonolith
  // contains no `discard` and Apple TBDR hidden-surface removal / early depth stay enabled.
  if (distFade <= 0.01) {
    var culled: MonoVOut;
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
  let animTime = select(0.25, echoParams.config.z, motionScale > 0.5);
  let phase = fract(animTime * inst.pulseInfo.y + inst.pulseInfo.z);
  let wave = 0.55 + 0.45 * sin(phase * 6.2831853);
  let act = clamp(inst.glowColorAct.w, 0.0, 1.0);

  var out: MonoVOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = worldNormal;
  out.camRelPos = camRelPos;
  out.baseAlbedo = inst.baseColorDist.rgb;
  out.glowColor = inst.glowColorAct.rgb;
  out.matData = vec4<f32>(
    clamp(in.normRough.w, 0.15, 0.95),
    clamp(inst.upAndPatina.w, 0.0, 1.0),
    in.posAccent.w,
    (0.32 + 0.68 * act) * wave,
  );
  return out;
}

@fragment
fn fsMonolith(in: MonoVOut) -> @location(0) vec4<f32> {
  let nLen2 = dot(in.worldNormal, in.worldNormal);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.worldNormal * inverseSqrt(max(nLen2, 1e-8)),
    nLen2 > 1e-8,
  );
  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  let V = -in.camRelPos * invDist;

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  var ao = 1.0;
  if (distM < 180.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }

  let patina = in.matData.y;
  let accent = in.matData.z;
  let brassColor = mix(vec3<f32>(0.54, 0.40, 0.18), vec3<f32>(0.24, 0.30, 0.22), patina);
  let crystalDark = in.baseAlbedo * 0.65;
  let isCollar = step(0.35, accent) * (1.0 - step(0.8, accent));
  let isCrystal = step(0.8, accent);

  var albedo = in.baseAlbedo * (1.0 - patina * 0.26);
  albedo = mix(albedo, brassColor, isCollar);
  albedo = mix(albedo, crystalDark, isCrystal);

  let ndotl = max(dot(N, L), 0.0);
  var direct = vec3<f32>(0.0);
  var specAmt = 0.0;
  if (ndotl > 0.0 && sunVis > 1e-5) {
    let sh = shadowAt(in.camRelPos, N);
    direct = albedo * sunCol * (ndotl * 1.85 * sunVis * sh);
    let hv = L + V;
    let hvLen2 = dot(hv, hv);
    let H = select(N, hv * inverseSqrt(max(hvLen2, 1e-8)), hvLen2 > 1e-8);
    let ndoth = max(dot(N, H), 1e-4);
    let rough = in.matData.x;
    let specPow = mix(6.0, 56.0, 1.0 - rough);
    specAmt = pow(ndoth, specPow) * (1.0 - rough) * 0.35 * sunVis * sh;
  }

  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.035, 0.048, 0.072));
  let groundBounce = vec3<f32>(0.06, 0.055, 0.045) * (0.3 + 0.7 * sunVis);
  let hemi = mix(groundBounce, skyCol, upFactor);

  let emissiveStrength = isCrystal * in.matData.w * (1.0 - 0.38 * patina);
  let emissive = in.glowColor * emissiveStrength * 1.45;

  let color = albedo * hemi * ao + direct + sunCol * specAmt + emissive;
  return vec4<f32>(max(color, vec3<f32>(0.0)), 1.0);
}

struct RingVOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localUv: vec2<f32>,
  @location(1) glowColor: vec3<f32>,
  // x: phase [0..1], y: activation [0..1], z: patina [0..1], w: distFade [0..1]
  @location(2) ringParams: vec4<f32>,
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
  let distFade = 1.0 - smoothstep(fadeStart, drawDist, distM);
  // fsPulseRing adds nothing when distFade <= 0.01, so skip rasterizing the quad entirely.
  if (distFade <= 0.01) {
    var culled: RingVOut;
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
  let animTime = select(0.25, echoParams.config.z, motionScale > 0.5);
  let phase = fract(animTime * inst.pulseInfo.y + inst.pulseInfo.z);

  var out: RingVOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.localUv = uv;
  out.glowColor = inst.glowColorAct.rgb;
  out.ringParams = vec4<f32>(
    phase,
    clamp(inst.glowColorAct.w, 0.0, 1.0),
    clamp(inst.upAndPatina.w, 0.0, 1.0),
    distFade,
  );
  return out;
}

@fragment
fn fsPulseRing(in: RingVOut) -> @location(0) vec4<f32> {
  let r = length(in.localUv);
  if (r >= 1.0 || in.ringParams.w <= 0.01) {
    return vec4<f32>(0.0);
  }

  let p1 = mix(0.24, 0.92, in.ringParams.x);
  let p2 = mix(0.24, 0.92, fract(in.ringParams.x + 0.5));
  let d1 = abs(r - p1) * 18.0;
  let d2 = abs(r - p2) * 18.0;
  let d0 = r * 3.4;
  let band1 = exp(-(d1 * d1)) * (1.0 - smoothstep(0.55, 0.96, p1));
  let band2 = exp(-(d2 * d2)) * (1.0 - smoothstep(0.55, 0.96, p2));
  let baseHalo = exp(-(d0 * d0)) * 0.28;

  let edgeFade = 1.0 - smoothstep(0.75, 1.0, r);
  let actBoost = 0.35 + 0.95 * in.ringParams.y;
  let patinaFade = 1.0 - 0.40 * in.ringParams.z;
  let intensity = (band1 + band2 * 0.72 + baseHalo) * edgeFade * actBoost * patinaFade * in.ringParams.w;

  return vec4<f32>(max(in.glowColor * intensity, vec3<f32>(0.0)), 0.0);
}
