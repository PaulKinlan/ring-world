// Additive night-sky & eclipse spectacles pass (?flags=sky-delighters, #192 PR 1).
// Runs at order 265 right after SkyPass (260), before scene-copy (270) and atmosphere (300),
// with depthCompare: 'equal', depthWriteEnabled: false, depthReadOnly: true against cleared 0.0.
// Draws tight frustum-projected instanced quads for active visible delighters only (0 draw calls
// and zero pass begin/end when no delighter overlaps the frustum).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

// Pipeline specialization overrides: `4u` selects dynamic kind lookup (baseline fallback),
// while `0u..3u` dead-code-eliminates all inactive quad evaluators cleanly on Metal 3.
override SD_KIND: u32 = 4u;
// When `cCyl >= 0.0` (camera inside the ring radius), `tNear` outside-ring branch is dead.
override SD_ARCH_INSIDE: bool = false;

const QUAD_KIND_SISTER: u32 = 0u;
const QUAD_KIND_METEOR: u32 = 1u;
const QUAD_KIND_STORM: u32 = 2u;
const QUAD_KIND_CORONA: u32 = 3u;
const SKY_DELIGHTERS_HDR_CAP: f32 = 6.0;

// Hue-preserving finite HDR radiance cap blocking NaN / +Inf fireflies into rgba16float Bloom/ACES
// while staying bit-identical on physical [0, SKY_DELIGHTERS_HDR_CAP] celestial radiance.
fn clampDelighterHdr(rawRgb: vec3<f32>) -> vec3<f32> {
  let clean = clamp(rawRgb, vec3<f32>(0.0), vec3<f32>(65000.0));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (!(peak <= 65000.0)) {
    return vec3<f32>(0.0);
  }
  let scale = select(1.0, SKY_DELIGHTERS_HDR_CAP / max(peak, 1e-6), peak > SKY_DELIGHTERS_HDR_CAP);
  return clean * scale;
}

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
  @location(2) @interpolate(flat) flatA: vec4<f32>,
  @location(3) @interpolate(flat) flatB: vec4<f32>,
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
  var flatA = vec4<f32>(0.0);
  var flatB = vec4<f32>(0.0);
  let kind = select(SD_KIND, u32(max(quad.d.x + 0.5, 0.0)), SD_KIND >= 4u);
  if (kind == QUAD_KIND_SISTER) {
    flatA = vec4<f32>(cross(quad.a.xyz, quad.b.xyz), cos(quad.c.w));
    flatB = vec4<f32>(sin(quad.c.w), 0.0, 0.0, 0.0);
  } else if (kind == QUAD_KIND_METEOR) {
    let tailStart = max(0.0, quad.b.w - max(quad.c.w, 0.05));
    flatA = vec4<f32>(cross(quad.a.xyz, quad.b.xyz), 0.0);
    flatB = vec4<f32>(
      1.0 / max(quad.a.w, 1e-4),
      tailStart,
      1.0 / max(quad.b.w - tailStart, 1e-4),
      0.0,
    );
  } else if (kind == QUAD_KIND_CORONA) {
    let alpha = max(quad.a.w, 0.003);
    let starDir = quad.a.xyz;
    let jewelRaw = starDir + quad.c.xyz * (alpha * 1.04);
    let jewelLen2 = dot(jewelRaw, jewelRaw);
    let jewelDir = select(
      starDir,
      jewelRaw * inverseSqrt(max(jewelLen2, 1e-8)),
      jewelLen2 > 1e-8,
    );
    flatA = vec4<f32>(jewelDir, 1.0 / alpha);
    let fl = clamp(quad.c.w, 0.0, 1.0);
    flatB = vec4<f32>(
      mix(vec3<f32>(1.0), vec3<f32>(1.22, 0.68, 0.28), fl * 0.55),
      dot(jewelDir, quad.c.xyz),
    );
  }
  out.flatA = flatA;
  out.flatB = flatB;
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
  if (!SD_ARCH_INSIDE && cCyl < 0.0) {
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
fn evalSisterQuad(
  dir: vec3<f32>,
  q: DelighterQuad,
  flatA: vec4<f32>,
  flatB: vec4<f32>,
  pixAng: f32,
) -> vec3<f32> {
  let center = q.a.xyz;
  let angRad = max(q.a.w, 1e-5);
  let cosDiff = dot(dir, center);
  if (cosDiff < q.d.y) {
    return vec3<f32>(0.0);
  }

  let e1 = q.b.xyz;
  let e2 = flatA.xyz;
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
    let cosThetaDiff = (lx * flatA.w + ey * flatB.x) / max(rEll, 1e-7);
    lit = 0.28 + 0.72 * smoothstep(-0.35, 0.55, cosThetaDiff);
  }

  return q.c.xyz * ((hairline * lit + starCore) * openSky);
}

// Renders one oblique grazing meteoroid / shooting star streak along its great-circle arc.
fn evalMeteorQuad(
  dir: vec3<f32>,
  q: DelighterQuad,
  flatA: vec4<f32>,
  flatB: vec4<f32>,
  pixAng: f32,
) -> vec3<f32> {
  let col = q.c.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let startDir = q.a.xyz;
  let tanDir = q.b.xyz;
  let uHead = q.b.w;

  let along = dot(dir, tanDir);
  let forward = dot(dir, startDir);
  if (forward < 0.35) {
    return vec3<f32>(0.0);
  }
  // Reject pixels well off the meteor's great-circle plane using exact normal-axis dot before atan2.
  let offPlane = dot(dir, flatA.xyz);
  let offPlane2 = offPlane * offPlane;
  let offBound = max(pixAng * 6.0, 0.015);
  if (offPlane2 > offBound * offBound) {
    return vec3<f32>(0.0);
  }
  let angAlong = atan2(along, forward);
  let sNorm = angAlong * flatB.x;
  let tailStart = flatB.y;
  if (sNorm < tailStart - 0.08 || sNorm > uHead + 0.08) {
    return vec3<f32>(0.0);
  }

  let headVec = dir - q.d.yzw;
  let headD2 = dot(headVec, headVec);
  let headW = max(pixAng * 1.9, 0.0011);
  let headW2 = headW * headW;
  var headGlow = 0.0;
  if (headD2 < headW2 * 16.0) {
    headGlow = exp(-headD2 / headW2) * 1.45;
  }

  var streak = 0.0;
  if (sNorm > tailStart) {
    let tailPos = min((sNorm - tailStart) * flatB.z, 1.0);
    let width = max(pixAng * (0.95 + 1.15 * tailPos), 0.00055);
    let w2 = width * width;
    let r = sqrt(forward * forward + along * along);
    let perp2 = select(2.0 * offPlane2 / (1.0 + r), headD2, sNorm >= uHead);
    var core = 0.0;
    if (perp2 < w2 * 16.0) {
      core = exp(-perp2 / w2);
    }
    streak = core * (tailPos * tailPos);
  }

  return col * (streak + headGlow);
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
  let xGlow = ang2 * q.c.x;
  // exp(-6.9077553) = 0.001: skip exp() across outer storm annulus before archCoverage.
  if (xGlow >= 6.9077553) {
    return vec3<f32>(0.0);
  }
  let glow = exp(-xGlow);
  if (glow <= 0.001) {
    return vec3<f32>(0.0);
  }
  let archCov = archCoverage(dir, pixAng);
  if (archCov <= 0.05) {
    return vec3<f32>(0.0);
  }
  return col * (glow * archCov);
}

// Renders smoothed shadow-plate eclipse penumbra rim & burnt-orange diamond-ring diffraction flare
// during partial occultation. `q.c.w` carries the live `diamondFlare` phase in [0, 1].
fn evalCoronaQuad(
  dir: vec3<f32>,
  q: DelighterQuad,
  flatA: vec4<f32>,
  flatB: vec4<f32>,
  pixAng: f32,
) -> vec3<f32> {
  let starDir = q.a.xyz;
  let alpha = max(q.a.w, 0.003);
  let invAlpha = flatA.w;
  let cosA = dot(dir, starDir);
  if (cosA < q.b.w) {
    return vec3<f32>(0.0);
  }
  // Small-angle acos(1 - u) series: accurate to <= 1.4e-5 rad over the corona quad without acos().
  let uA = max(1.0 - cosA, 0.0);
  let ang = sqrt(2.0 * uA) * (1.0 + uA * (0.08333333 + uA * (0.01875 + uA * 0.005580357)));
  let rNorm = ang * invAlpha;
  let flare = clamp(q.c.w, 0.0, 1.0);
  let pixNorm = pixAng * invAlpha;

  let invLimbW = 1.0 / max(0.32, pixNorm);
  let limbT = (rNorm - 1.08) * invLimbW;
  let limbT2 = limbT * limbT;
  var limbBand = 0.0;
  if (limbT2 < 16.0) {
    limbBand = exp(-limbT2);
  }
  var outerHalo = 0.0;
  if (rNorm > 0.82) {
    let ts = clamp((rNorm - 0.82) * 3.3333333, 0.0, 1.0);
    outerHalo = exp(-max(rNorm - 1.0, 0.0) * 0.42) * (ts * ts * (3.0 - 2.0 * ts));
  }

  // `diamondDir` and `ortho` are orthonormal to `starDir`, and `jewelDir` lies in `(starDir, diamondDir)`,
  // so `dot(dir, ortho)` serves for both `py` and `jy`, and `jx = px - cosJewel * flatB.w`.
  let diamondDir = q.c.xyz;
  let ortho = q.d.yzw;
  let px = dot(dir, diamondDir);
  let py = dot(dir, ortho);
  let rP2 = px * px + py * py;
  let invRP = inverseSqrt(max(rP2, 1e-14));
  let cp = select(1.0, px * invRP, rP2 > 1e-14);
  var streamers: sdf16 = sdf16(0.72);
  if (outerHalo > 0.001) {
    let sp = sdf16(select(0.0, py * invRP, rP2 > 1e-14));
    let cp16 = sdf16(cp);
    let cp2 = cp16 * cp16;
    let sp2 = sp * sp;
    let cos2 = cp2 - sp2;
    let cos5 = cp16 * (sdf16(16.0) * cp2 * cp2 - sdf16(20.0) * cp2 + sdf16(5.0));
    let sin5 = sp * (sdf16(16.0) * sp2 * sp2 - sdf16(20.0) * sp2 + sdf16(5.0));
    // cos(5*phi + 0.8) = cos(5*phi)*cos(0.8) - sin(5*phi)*sin(0.8).
    let cos5Shifted = cos5 * sdf16(0.6967067) - sin5 * sdf16(0.7173561);
    streamers = sdf16(0.72) + sdf16(0.28) * (sdf16(0.6) * cos2 + sdf16(0.4) * cos5Shifted);
  }

  // Sweeping coronal penumbra rim hugging the shadow-square grazing side (`+diamondDir`) with a
  // warm copper-orange chromospheric glow that wraps cleanly around the occluded star.
  let penumbraArc = smoothstep(sdf16(-0.25), sdf16(0.75), sdf16(cp));
  let invPenW = 1.0 / max(0.62, pixNorm);
  let penumbraT = (rNorm - 1.18) * invPenW;
  let penumbraT2 = penumbraT * penumbraT;
  var penumbraRim = 0.0;
  if (penumbraT2 < 16.0) {
    penumbraRim = exp(-penumbraT2) * (0.14 + 0.86 * f32(penumbraArc)) * (0.50 + 0.50 * flare);
  }

  let jewelDir = flatA.xyz;
  let jewelW = max(alpha * 0.65, pixAng * 2.2);
  let cosJewel = clamp(dot(dir, jewelDir), -1.0, 1.0);
  let jMax = min(jewelW * 4.0, 3.0);
  var jewel = 0.0;
  if (cosJewel > 1.0 - 0.5 * jMax * jMax) {
    let uJ = max(1.0 - cosJewel, 0.0);
    let pJ = 1.0 + uJ * (0.08333333 + uJ * (0.01875 + uJ * 0.005580357));
    jewel = exp(-(2.0 * uJ * pJ * pJ) / (jewelW * jewelW)) * (0.72 + 0.92 * flare);
  }

  var burntBloom = 0.0;
  var diffraction = 0.0;
  if (flare > 0.005) {
    let flareCone = min(alpha * 11.5 + 0.02, 0.62);
    if (cosJewel > 1.0 - 0.5 * flareCone * flareCone) {
      let jx = px - cosJewel * flatB.w;
      let jy = py;
      let jx2 = jx * jx;
      let jy2 = jy * jy;
      // The opaque shadow square silhouettes the -diamondDir side of the flare while the
      // open sky (+diamondDir) carries the full burnt-orange Fresnel diffraction jet.
      let osT = clamp((jx + alpha * 0.6) * invAlpha, 0.0, 1.0);
      let openSide = 0.25 + 0.75 * (osT * osT * (3.0 - 2.0 * osT));

      let bloomW = max(alpha * 2.1, pixAng * 4.5);
      let invBloomW2 = 1.0 / (bloomW * bloomW);
      let bloomArg = (jx2 + jy2) * invBloomW2;
      if (bloomArg < 16.0) {
        burntBloom = exp(-bloomArg) * 1.05 * openSide * flare;
      }

      // Straight-edge Fresnel diffraction spike perpendicular to the shadow-square edge (`+jx`).
      let spikeW = max(alpha * 0.28, pixAng * 1.45);
      let spikeL = select(max(alpha * 1.5, pixAng * 4.0), max(alpha * 5.8, pixAng * 14.0), jx >= 0.0);
      let spikeW2 = spikeW * spikeW;
      let spikeL2 = spikeL * spikeL;
      if (jy2 < spikeW2 * 16.0 && jx2 < spikeL2 * 16.0) {
        let spikeArg = jy2 / spikeW2 + jx2 / spikeL2;
        if (spikeArg < 16.0) {
          diffraction += exp(-spikeArg) * 1.25 * flare;
        }
      }

      // Secondary +/-60 deg optical diffraction rays via quadratic symmetry.
      let rayW = max(alpha * 0.22, pixAng * 1.35);
      let rayL = max(alpha * 3.8, pixAng * 9.5);
      let rayW2 = rayW * rayW;
      let rayL2 = rayL * rayL;
      let aR = 0.75 * jx2 + 0.25 * jy2;
      let bR = 0.8660254 * jx * jy;
      let cR = 0.25 * jx2 + 0.75 * jy2;
      let v1_2 = aR - bR;
      let u1_2 = cR + bR;
      if (v1_2 < rayW2 * 16.0 && u1_2 < rayL2 * 16.0) {
        let invRayW2 = 1.0 / rayW2;
        let invRayL2 = 1.0 / rayL2;
        let r1Arg = v1_2 * invRayW2 + u1_2 * invRayL2;
        if (r1Arg < 16.0) {
          diffraction += exp(-r1Arg) * 0.58 * openSide * flare;
        }
      }
      let v2_2 = aR + bR;
      let u2_2 = cR - bR;
      if (v2_2 < rayW2 * 16.0 && u2_2 < rayL2 * 16.0) {
        let invRayW2 = 1.0 / rayW2;
        let invRayL2 = 1.0 / rayL2;
        let r2Arg = v2_2 * invRayW2 + u2_2 * invRayL2;
        if (r2Arg < 16.0) {
          diffraction += exp(-r2Arg) * 0.58 * openSide * flare;
        }
      }
    }
  }

  let baseTint = q.b.xyz;
  let warmRel16 = sdvec3(flatB.xyz);
  let accum16 = warmRel16 * (sdf16(limbBand) * sdf16(0.68) + sdf16(outerHalo) * sdf16(0.36) * streamers)
    + sdvec3(sdf16(1.32), sdf16(0.48), sdf16(0.12)) * sdf16(penumbraRim)
    + sdvec3(sdf16(1.32), sdf16(0.88), sdf16(0.52)) * sdf16(jewel)
    + sdvec3(sdf16(1.52), sdf16(0.42), sdf16(0.08)) * sdf16(burntBloom + diffraction);
  return baseTint * vec3<f32>(accum16);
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
  let kind = select(SD_KIND, u32(max(q.d.x + 0.5, 0.0)), SD_KIND >= 4u);
  var rgb: vec3<f32>;
  if (kind == QUAD_KIND_SISTER) {
    rgb = evalSisterQuad(dir, q, in.flatA, in.flatB, pixAng);
  } else if (kind == QUAD_KIND_METEOR) {
    rgb = evalMeteorQuad(dir, q, in.flatA, in.flatB, pixAng);
  } else if (kind == QUAD_KIND_STORM) {
    rgb = evalStormQuad(dir, q, pixAng);
  } else {
    rgb = evalCoronaQuad(dir, q, in.flatA, in.flatB, pixAng);
  }
  return vec4<f32>(clampDelighterHdr(rgb), 0.0);
}
