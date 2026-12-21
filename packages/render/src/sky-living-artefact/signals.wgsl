// Additive living-artefact sky macro-signals pass (?flags=sky-living-artefact-signals, #180).
// Runs at order 266 right after SkyDelightersPass (265), before scene-copy (270) and atmosphere
// apply (300), using depthCompare: 'equal', depthWriteEnabled: false, depthReadOnly: true against
// cleared reversed-Z 0.0 so terrain, trees, and groundcover skip shading automatically.
// Draws bounded frustum-culled instanced quads (`draw(6, quadCount)`) only when non-pristine
// visible signals intersect the camera frustum.
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const SIGNAL_KIND_THRUSTER: u32 = 0u;
const SIGNAL_KIND_VENT: u32 = 1u;
const SIGNAL_KIND_BEACON: u32 = 2u;
const SIGNAL_KIND_FAULT: u32 = 3u;
const SKY_LIVING_ARTEFACT_HDR_CAP: f32 = 6.0;

override SIG_KIND_MASK: u32 = 15u;

// Hue-preserving finite HDR clamp at the single additive fragment exit.
fn clampSignalHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= SKY_LIVING_ARTEFACT_HDR_CAP) {
    return finite;
  }
  return finite * (SKY_LIVING_ARTEFACT_HDR_CAP / peak);
}

// Bounded f16/f32 color scaling keeping angular/ray math in f32 while shading in f16 when available.
fn scaleSignalColor(col: vec3<f32>, gain: f32) -> vec3<f32> {
  let safeCol = sigvec3(clamp(col, vec3<f32>(0.0), vec3<f32>(64.0)));
  let safeGain = sigf16(clamp(gain, 0.0, 16.0));
  return vec3<f32>(safeCol * safeGain);
}

struct SignalQuad {
  // xy: ndcMin, zw: ndcMax
  rect: vec4<f32>,
  // xyz: unit center direction, w: angularRadiusRad
  a: vec4<f32>,
  // xyz: unit orientation axis, w: cosMax (or spreadRad for vent)
  b: vec4<f32>,
  // xyz: linear RGB * intensity, w: auxiliary scalar (cosMax for vent)
  c: vec4<f32>,
  // x: kind (0..3), yzw: auxiliary
  d: vec4<f32>,
};

struct SignalUniforms {
  // x: camSNorm, y: eh, z: rc, w: cCyl
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: quadCount
  band: vec4<f32>,
  // Up to 16 active quads: 4 thrusters + 4 rim vents + 4 arch beacons + 4 artificial faults.
  quads: array<SignalQuad, 16>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: SignalUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  @location(1) @interpolate(flat, either) quadIdx: u32,
  @location(2) @interpolate(flat, either) perp: vec3<f32>,
  @location(3) @interpolate(flat, either) pixAng: f32,
};

fn basisPerp(center: vec3<f32>, axis: vec3<f32>) -> vec3<f32> {
  let raw = cross(center, axis);
  let len2 = dot(raw, raw);
  if (len2 > 1e-10) {
    return raw * inverseSqrt(len2);
  }
  let fallback = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(center.y) >= 0.9);
  let c = cross(center, fallback);
  return c * inverseSqrt(max(dot(c, c), 1e-10));
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) inst: u32,
) -> VOut {
  let quadIdx = min(inst, 15u);
  let quad = u.quads[quadIdx];
  let corner = vec2<f32>(
    select(0.0, 1.0, vid == 1u || vid == 4u || vid == 5u),
    select(0.0, 1.0, vid == 2u || vid == 3u || vid == 5u),
  );
  let ndc = mix(quad.rect.xy, quad.rect.zw, corner);
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);

  // Hoist per-quad angular pixel step from quad center so FS avoids dpdx/dpdy + sqrt.
  let qc = (quad.rect.xy + quad.rect.zw) * 0.5;
  let stepY = select(2.0 / 1080.0, frame.viewport.w * 2.0, frame.viewport.w > 1e-6);
  let cP = frame.invViewProj * vec4<f32>(qc, 1.0, 1.0);
  let sP = frame.invViewProj * vec4<f32>(qc + vec2<f32>(0.0, stepY), 1.0, 1.0);
  let validC = abs(cP.w) > 1e-6;
  let validS = abs(sP.w) > 1e-6;
  let cRay = cP.xyz / select(1.0, cP.w, validC);
  let sRay = sP.xyz / select(1.0, sP.w, validS);
  let cL2 = dot(cRay, cRay);
  let sL2 = dot(sRay, sRay);
  let cUnit = cRay * inverseSqrt(max(cL2, 1e-12));
  let sUnit = sRay * inverseSqrt(max(sL2, 1e-12));
  let dRay = sUnit - cUnit;
  let estPixAng = max(sqrt(max(dot(dRay, dRay), 0.0)), 1e-5);
  let pixAng = select(max(stepY, 1e-5), estPixAng, validC && validS && cL2 > 1e-12 && sL2 > 1e-12);

  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  out.quadIdx = quadIdx;
  out.perp = basisPerp(quad.a.xyz, quad.b.xyz);
  out.pixAng = pixAng;
  return out;
}

// Soft coverage in [0, 1] of the local ring's overhead inner arch along `dir`.
fn archCoverage(dir: vec3<f32>, pixAng: f32) -> f32 {
  let rc = u.cam.z;
  let cCyl = u.cam.w;
  let rOverHalfW = u.band.y;
  let u0Norm = u.band.z;

  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-12) {
    return 0.0;
  }
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (disc < 0.0) {
    return 0.0;
  }
  let invA = 1.0 / a;
  let sDisc = sqrt(disc);
  var tHit = (b + sDisc) * invA;
  if (cCyl < 0.0) {
    let tNear = (b - sDisc) * invA;
    if (tNear > 1e-6) {
      tHit = tNear;
    }
  }
  if (tHit <= 1e-5) {
    return 0.0;
  }
  let uNorm = u0Norm + (tHit * dir.y) * rOverHalfW;
  let edgeDist = 1.0 - abs(uNorm);
  let aa = max(pixAng * max(tHit, 0.05) * rOverHalfW * 1.5, 0.004);
  return smoothstep(-aa, aa, edgeDist);
}

// Shadow-plate station-keeping thruster pulse: bright nozzle core + collimated exhaust plume.
fn evalThrusterQuad(dir: vec3<f32>, q: SignalQuad, perp: vec3<f32>, pixAng: f32) -> vec3<f32> {
  let col = q.c.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let center = q.a.xyz;
  let cosA = dot(dir, center);
  if (cosA < q.b.w) {
    return vec3<f32>(0.0);
  }

  let rad = max(q.a.w, pixAng * 1.4);
  let rel = dir - center * cosA;
  let uAlong = dot(rel, q.b.xyz);
  let vAcross = dot(dir, perp);

  let coreW = max(rad * 0.42, pixAng * 1.25);
  let coreArg = dot(rel, rel) / (coreW * coreW);
  let core = select(0.0, exp(-coreArg) * 1.35, coreArg < 16.0);

  // Swept reaction jet plume trailing along +axis (`uAlong >= 0`).
  let jetProgress = clamp(uAlong / (rad * 2.2), 0.0, 1.0);
  let jetMask = smoothstep(-coreW * 0.4, coreW * 0.6, uAlong) * (1.0 - jetProgress);
  let jetW = coreW * (0.45 + 1.35 * jetProgress);
  let plumeArg = (vAcross * vAcross) / max(jetW * jetW, 1e-9);
  let plume = select(0.0, exp(-plumeArg) * jetMask * 0.85, plumeArg < 16.0 && jetMask > 1e-5);

  return scaleSignalColor(col, core + plume);
}

// Rim-wall breach atmospheric venting fan plume expanding above rim crest into vacuum.
fn evalVentQuad(dir: vec3<f32>, q: SignalQuad, perp: vec3<f32>, pixAng: f32) -> vec3<f32> {
  let col = q.c.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let center = q.a.xyz;
  let cosA = dot(dir, center);
  if (cosA < q.c.w) {
    return vec3<f32>(0.0);
  }

  let rad = max(q.a.w, pixAng * 2.0);
  let rel = dir - center * cosA;
  let axis = q.b.xyz;
  let uAlong = dot(rel, axis);

  // Fan originates near -0.55 * rad (breach lip) and widens smoothly upward into space.
  let hNorm = (uAlong + rad * 0.55) / max(rad * 1.75, 1e-5);
  if (hNorm <= 0.0 || hNorm >= 1.25) {
    return vec3<f32>(0.0);
  }
  let vAcross = dot(dir, perp);
  let originFade = smoothstep(0.0, 0.22, hNorm);
  let tailFade = 1.0 - smoothstep(0.32, 1.18, hNorm);
  let fanHalfW = max(rad * (0.14 + max(q.b.w, 0.25) * hNorm), pixAng * 1.5);
  let crossArg = (vAcross * vAcross) / (fanHalfW * fanHalfW);
  let crossProfile = select(0.0, exp(-crossArg), crossArg < 16.0);
  let nozzleOff = rel + axis * (rad * 0.45);
  let nozzleArg = dot(nozzleOff, nozzleOff) / max(rad * rad * 0.06, 1e-9);
  let nozzleGlow = select(0.0, exp(-nozzleArg) * 0.45, nozzleArg < 16.0);

  return scaleSignalColor(col, crossProfile * originFade * tailFade + nozzleGlow);
}

// Far-arch telemetry & transit beacon clipped cleanly to `archCoverage > 0.05`.
fn evalBeaconQuad(dir: vec3<f32>, q: SignalQuad, perp: vec3<f32>, pixAng: f32) -> vec3<f32> {
  let col = q.c.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let center = q.a.xyz;
  let cosA = dot(dir, center);
  if (cosA < q.b.w) {
    return vec3<f32>(0.0);
  }

  let rad = max(q.a.w, pixAng * 1.4);
  let rel = dir - center * cosA;
  let uAlong = dot(rel, q.b.xyz);
  let vAcross = dot(dir, perp);

  let coreW = max(pixAng * 1.35, rad * 0.24);
  let coreArg = dot(rel, rel) / (coreW * coreW);
  let wingLen = max(rad * 1.35, coreW * 3.5);
  let wingThick = max(pixAng * 0.95, coreW * 0.42);
  let uScaled = uAlong / wingLen;
  let vScaled = vAcross / wingThick;
  let streakArg = uScaled * uScaled + vScaled * vScaled;
  if (coreArg >= 16.0 && streakArg >= 16.0) {
    return vec3<f32>(0.0);
  }

  let archCov = archCoverage(dir, pixAng);
  if (archCov <= 0.05) {
    return vec3<f32>(0.0);
  }

  let core = select(0.0, exp(-coreArg) * 1.8, coreArg < 16.0);
  let streak = select(0.0, exp(-streakArg) * 0.52, streakArg < 16.0);
  return scaleSignalColor(col, (core + streak) * archCov);
}

// Artificial dead/dim-segment fault discharge wisp along inner light rail.
fn evalFaultQuad(dir: vec3<f32>, q: SignalQuad, perp: vec3<f32>, pixAng: f32) -> vec3<f32> {
  let col = q.c.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let center = q.a.xyz;
  let cosA = dot(dir, center);
  if (cosA < q.b.w) {
    return vec3<f32>(0.0);
  }

  let rad = max(q.a.w, pixAng * 1.6);
  let rel = dir - center * cosA;
  let uAlong = dot(rel, q.b.xyz);
  let vAcross = dot(dir, perp);

  let arcLen = max(rad * 1.45, pixAng * 4.0);
  let arcThick = max(pixAng * 1.1, rad * 0.22);
  let uScaled = uAlong / arcLen;
  let vScaled = vAcross / arcThick;
  let arcArg = uScaled * uScaled + vScaled * vScaled;
  let nodeW = max(pixAng * 1.4, rad * 0.34);
  let nodeArg = dot(rel, rel) / (nodeW * nodeW);
  if (arcArg >= 16.0 && nodeArg >= 16.0) {
    return vec3<f32>(0.0);
  }

  let arcStreak = select(0.0, exp(-arcArg), arcArg < 16.0);
  let nodeGlow = select(0.0, exp(-nodeArg) * 1.25, nodeArg < 16.0);
  return scaleSignalColor(col, arcStreak * 0.75 + nodeGlow);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let lenRay2 = dot(in.ray, in.ray);
  let dir = select(vec3<f32>(0.0, 0.0, 1.0), in.ray * inverseSqrt(max(lenRay2, 1e-12)), lenRay2 > 1e-12);
  let pixAng = in.pixAng;

  let q = u.quads[min(in.quadIdx, 15u)];
  var rgb = vec3<f32>(0.0);
  if (SIG_KIND_MASK == 1u) {
    rgb = evalThrusterQuad(dir, q, in.perp, pixAng);
  } else if (SIG_KIND_MASK == 2u) {
    rgb = evalVentQuad(dir, q, in.perp, pixAng);
  } else if (SIG_KIND_MASK == 4u) {
    rgb = evalBeaconQuad(dir, q, in.perp, pixAng);
  } else if (SIG_KIND_MASK == 8u) {
    rgb = evalFaultQuad(dir, q, in.perp, pixAng);
  } else {
    let kind = u32(max(q.d.x + 0.5, 0.0));
    if ((SIG_KIND_MASK & 1u) != 0u && kind == SIGNAL_KIND_THRUSTER) {
      rgb = evalThrusterQuad(dir, q, in.perp, pixAng);
    } else if ((SIG_KIND_MASK & 2u) != 0u && kind == SIGNAL_KIND_VENT) {
      rgb = evalVentQuad(dir, q, in.perp, pixAng);
    } else if ((SIG_KIND_MASK & 4u) != 0u && kind == SIGNAL_KIND_BEACON) {
      rgb = evalBeaconQuad(dir, q, in.perp, pixAng);
    } else if ((SIG_KIND_MASK & 8u) != 0u) {
      rgb = evalFaultQuad(dir, q, in.perp, pixAng);
    }
  }
  return vec4<f32>(clampSignalHdr(rgb), 0.0);
}
