// Additive night-sky & eclipse spectacles pass (?flags=sky-delighters, #192 PR 1).
// Runs at order 265 right after SkyPass (260), before scene-copy (270) and atmosphere (300),
// with depthCompare: 'equal', depthWriteEnabled: false, depthReadOnly: true against cleared 0.0.
// Draws tight frustum-projected instanced quads for active visible delighters only (0 draw calls
// and zero pass begin/end when no delighter overlaps the frustum).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const QUAD_KIND_SISTER: u32 = 0u;
const QUAD_KIND_METEOR: u32 = 1u;
const QUAD_KIND_STORM: u32 = 2u;
const QUAD_KIND_CORONA: u32 = 3u;

struct DelighterQuad {
  // xy: ndcMin, zw: ndcMax
  rect: vec4<f32>,
  a: vec4<f32>,
  b: vec4<f32>,
  c: vec4<f32>,
  // x: kind (0..3), yzw: auxiliary precomputed vectors
  d: vec4<f32>,
};

struct DelighterUniforms {
  // x: camSNorm, y: eh, z: rc, w: cCyl
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: quadCount
  band: vec4<f32>,
  // Up to 9 active quads: 2 sister rings + 4 meteors + 2 arch storms + 1 eclipse corona.
  quads: array<DelighterQuad, 9>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: DelighterUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  @location(1) @interpolate(flat) quadIdx: u32,
};

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) inst: u32,
) -> VOut {
  let quadIdx = min(inst, 8u);
  let quad = u.quads[quadIdx];
  let corner = vec2<f32>(
    select(0.0, 1.0, vid == 1u || vid == 4u || vid == 5u),
    select(0.0, 1.0, vid == 2u || vid == 3u || vid == 5u),
  );
  let ndc = mix(quad.rect.xy, quad.rect.zw, corner);
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  out.quadIdx = quadIdx;
  return out;
}

// Computes soft coverage in [0, 1] of the local ring's own overhead arch along `dir` so deep-space
// sister rings and arch storms respect the solid ring band cleanly.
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
  let sDisc = sqrt(disc);
  var tHit = (b + sDisc) / a;
  if (cCyl < 0.0) {
    let tNear = (b - sDisc) / a;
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

// Renders one hairline tilted distant sister ring pre-transformed into the local ring frame.
fn evalSisterQuad(dir: vec3<f32>, q: DelighterQuad, pixAng: f32) -> vec3<f32> {
  let center = q.a.xyz;
  let angRad = max(q.a.w, 1e-5);
  let cosDiff = dot(dir, center);
  if (cosDiff < q.d.y) {
    return vec3<f32>(0.0);
  }

  let e1 = q.b.xyz;
  let e2 = cross(center, e1);
  let rel = dir - center * cosDiff;
  let lx = dot(rel, e2);
  let ly = dot(rel, e1);

  let ey = ly * q.b.w;
  let rEll = sqrt(lx * lx + ey * ey);
  let ringDist = abs(rEll - angRad);
  let lineWidth = max(pixAng * 1.35, angRad * 0.055);
  let lineW2 = lineWidth * lineWidth;
  let ringD2 = ringDist * ringDist;
  var hairline = 0.0;
  // exp(-16) = 1.1e-7 < fp16 subnormal impact, skipping exp() across off-ring pixels.
  if (ringD2 < lineW2 * 16.0) {
    hairline = exp(-ringD2 / lineW2);
  }

  let starR2 = lx * lx + ly * ly;
  let starDenom = max(pixAng * pixAng * 2.2, 1e-8);
  var starCore = 0.0;
  if (starR2 < starDenom * 16.0) {
    starCore = exp(-starR2 / starDenom) * 0.55;
  }
  if (hairline + starCore <= 0.0005) {
    return vec3<f32>(0.0);
  }

  let openSky = 1.0 - archCoverage(dir, pixAng);
  if (openSky <= 0.001) {
    return vec3<f32>(0.0);
  }

  var lit = 0.0;
  if (hairline > 0.0) {
    let theta = atan2(ey, select(lx, 1e-7, abs(lx) < 1e-7 && abs(ey) < 1e-7));
    lit = 0.28 + 0.72 * smoothstep(-0.35, 0.55, cos(theta - q.c.w));
  }

  return q.c.xyz * ((hairline * lit + starCore) * openSky);
}

// Renders one oblique grazing meteoroid / shooting star streak along its great-circle arc.
fn evalMeteorQuad(dir: vec3<f32>, q: DelighterQuad, pixAng: f32) -> vec3<f32> {
  let col = q.c.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let startDir = q.a.xyz;
  let arcLen = q.a.w;
  let tanDir = q.b.xyz;
  let uHead = q.b.w;
  let tailFrac = max(q.c.w, 0.05);

  let along = dot(dir, tanDir);
  let forward = dot(dir, startDir);
  if (forward < 0.35) {
    return vec3<f32>(0.0);
  }
  // Reject pixels well off the meteor's great-circle plane before trig (`atan2`/`cos`/`sin`).
  let offPlane2 = max(1.0 - forward * forward - along * along, 0.0);
  let offBound = max(pixAng * 6.0, 0.015);
  if (offPlane2 > offBound * offBound) {
    return vec3<f32>(0.0);
  }
  let angAlong = atan2(along, forward);
  let sNorm = angAlong / max(arcLen, 1e-4);
  let tailStart = max(0.0, uHead - tailFrac);
  if (sNorm < tailStart - 0.08 || sNorm > uHead + 0.08) {
    return vec3<f32>(0.0);
  }

  let sClamped = clamp(sNorm, tailStart, uHead);
  let angClamped = sClamped * arcLen;
  let closest = startDir * cos(angClamped) + tanDir * sin(angClamped);
  let perp = length(dir - closest);

  let tailPos = clamp((sClamped - tailStart) / max(uHead - tailStart, 1e-4), 0.0, 1.0);
  let width = max(pixAng * (0.95 + 1.15 * tailPos), 0.00055);
  let perp2 = perp * perp;
  let w2 = width * width;
  var core = 0.0;
  if (perp2 < w2 * 16.0) {
    core = exp(-perp2 / w2);
  }
  let tailFade = tailPos * tailPos;

  let headVec = dir - q.d.yzw;
  let headD2 = dot(headVec, headVec);
  let headW = max(pixAng * 1.9, 0.0011);
  let headW2 = headW * headW;
  var headGlow = 0.0;
  if (headD2 < headW2 * 16.0) {
    let headDist = length(headVec);
    headGlow = exp(-(headDist * headDist) / headW2) * 1.45;
  }

  return col * (core * tailFade + headGlow);
}

// Gentle distant storm-band cloud glow strictly on the night arch.
fn evalStormQuad(dir: vec3<f32>, q: DelighterQuad, pixAng: f32) -> vec3<f32> {
  let col = q.b.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let cosA = clamp(dot(dir, q.a.xyz), -1.0, 1.0);
  if (cosA < q.b.w) {
    return vec3<f32>(0.0);
  }
  let oneMinusCos = max(1.0 - cosA, 0.0);
  let ang2 = 2.0 * oneMinusCos * (1.0 + oneMinusCos * (0.1666667 + oneMinusCos * 0.0444444));
  let glow = exp(-ang2 * q.c.x);
  if (glow <= 0.001) {
    return vec3<f32>(0.0);
  }
  let archCov = archCoverage(dir, pixAng);
  if (archCov <= 0.05) {
    return vec3<f32>(0.0);
  }
  return col * (glow * archCov);
}

// Renders smoothed shadow-plate diamond-ring solar corona during partial occultation.
fn evalCoronaQuad(dir: vec3<f32>, q: DelighterQuad, pixAng: f32) -> vec3<f32> {
  let starDir = q.a.xyz;
  let alpha = max(q.a.w, 0.003);
  let cosA = clamp(dot(dir, starDir), -1.0, 1.0);
  if (cosA < q.b.w) {
    return vec3<f32>(0.0);
  }
  let ang = acos(cosA);
  let rNorm = ang / alpha;

  let limbT = (rNorm - 1.08) / max(0.32, pixAng / alpha);
  let limbT2 = limbT * limbT;
  var limbBand = 0.0;
  if (limbT2 < 16.0) {
    limbBand = exp(-limbT2);
  }
  let outerHalo = exp(-max(rNorm - 1.0, 0.0) * 0.42) * smoothstep(0.82, 1.12, rNorm);

  let diamondDir = q.c.xyz;
  let ortho = q.d.yzw;
  let rel = dir - starDir * cosA;
  let px = dot(rel, diamondDir);
  let py = dot(rel, ortho);
  let rP2 = px * px + py * py;
  var streamers = 0.72;
  if (outerHalo > 0.001) {
    let invRP = inverseSqrt(max(rP2, 1e-14));
    let cp = select(1.0, px * invRP, rP2 > 1e-14);
    let sp = select(0.0, py * invRP, rP2 > 1e-14);
    let cp2 = cp * cp;
    let sp2 = sp * sp;
    let cos2 = cp2 - sp2;
    let cos5 = cp * (16.0 * cp2 * cp2 - 20.0 * cp2 + 5.0);
    let sin5 = sp * (16.0 * sp2 * sp2 - 20.0 * sp2 + 5.0);
    // cos(5*phi + 0.8) = cos(5*phi)*cos(0.8) - sin(5*phi)*sin(0.8).
    let cos5Shifted = cos5 * 0.6967067 - sin5 * 0.7173561;
    streamers = 0.72 + 0.28 * (0.6 * cos2 + 0.4 * cos5Shifted);
  }

  let jewelRaw = starDir + diamondDir * (alpha * 1.04);
  let jewelLen2 = dot(jewelRaw, jewelRaw);
  let jewelDir = select(
    starDir,
    jewelRaw * inverseSqrt(max(jewelLen2, 1e-8)),
    jewelLen2 > 1e-8,
  );
  let jewelW = max(alpha * 0.65, pixAng * 2.2);
  let cosJewel = clamp(dot(dir, jewelDir), -1.0, 1.0);
  let jMax = min(jewelW * 4.0, 3.0);
  var jewel = 0.0;
  if (cosJewel > 1.0 - 0.5 * jMax * jMax) {
    let jewelAng = acos(cosJewel);
    jewel = exp(-(jewelAng * jewelAng) / (jewelW * jewelW)) * 1.35;
  }

  let coronaIntensity = (limbBand * 0.68 + outerHalo * 0.36 * streamers + jewel);
  return q.b.xyz * coronaIntensity;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let lenRay2 = dot(in.ray, in.ray);
  let dir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.ray * inverseSqrt(max(lenRay2, 1e-12)),
    lenRay2 > 1e-12,
  );
  // Compute pixel angular footprint strictly in uniform control flow.
  let ddx = dpdx(dir);
  let ddy = dpdy(dir);
  let pixAng = max(sqrt(max(dot(ddx, ddx), dot(ddy, ddy))), 1e-5);

  let q = u.quads[min(in.quadIdx, 8u)];
  let kind = u32(max(q.d.x + 0.5, 0.0));
  if (kind == QUAD_KIND_SISTER) {
    return vec4<f32>(evalSisterQuad(dir, q, pixAng), 0.0);
  }
  if (kind == QUAD_KIND_METEOR) {
    return vec4<f32>(evalMeteorQuad(dir, q, pixAng), 0.0);
  }
  if (kind == QUAD_KIND_STORM) {
    return vec4<f32>(evalStormQuad(dir, q, pixAng), 0.0);
  }
  return vec4<f32>(evalCoronaQuad(dir, q, pixAng), 0.0);
}
