// Additive night-sky & eclipse spectacles pass (?flags=sky-delighters, #192 PR 1).
// Runs at order 265 right after SkyPass (260), before scene-copy (270) and atmosphere (300),
// with depthCompare: 'equal', depthWriteEnabled: false, depthReadOnly: true against cleared 0.0.
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const DELIGHT_TWO_PI: f32 = 6.283185307179586;

struct DelighterUniforms {
  // x: camSNorm, y: eh, z: rc, w: cCyl
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: nightGain
  band: vec4<f32>,
  // x: cos(inertialAngle), y: sin(inertialAngle), z: activeMeteors, w: sisterCount
  rotCount: vec4<f32>,
  // xyz: local star direction, w: starAngularRadiusRad
  starDirAlpha: vec4<f32>,
  // xyz: coronaRGB * strength, w: coronaStrength
  coronaColor: vec4<f32>,
  // xyz: unit diamond-ring limb offset direction, w: activeArchStorms
  diamondMeta: vec4<f32>,
  // 2 sister rings * 3 vec4s: centerDir+angRad, axis+brightness, tintRGB+sunPhase
  sisters: array<vec4<f32>, 6>,
  // 4 meteor slots * 3 vec4s: startDir+arcLen, tangentDir+uHead, color*bright+tailFrac
  meteors: array<vec4<f32>, 12>,
  // 2 arch storm cells * 2 vec4s: dir+angRad, color*intensity+0
  storms: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: DelighterUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  let ndc = p * 2.0 - 1.0;
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = nearP.xyz / nearP.w;
  return out;
}

// Computes soft coverage in [0, 1] of the local ring's own overhead arch along `dir` so deep-space
// stars, sister rings, and shooting stars pass cleanly behind the solid ring band.
fn archCoverage(dir: vec3<f32>, pixAng: f32) -> f32 {
  let rc = u.cam.z;
  let cCyl = u.cam.w;
  let halfWOverR = u.band.x;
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

// Renders one hairline tilted distant sister ring in the inertial frame (`dIn`).
fn evalSisterRing(dIn: vec3<f32>, idx: u32, pixAng: f32) -> vec3<f32> {
  let base = idx * 3u;
  let cPack = u.sisters[base];
  let aPack = u.sisters[base + 1u];
  let colPack = u.sisters[base + 2u];
  let center = cPack.xyz;
  let angRad = cPack.w;
  let bright = aPack.w;
  if (bright <= 0.001) {
    return vec3<f32>(0.0);
  }
  let cosDiff = dot(dIn, center);
  // Early reject outside 2.2x angular radius.
  let bound = angRad * 2.2 + pixAng * 4.0;
  if (cosDiff < cos(min(bound, 1.5))) {
    return vec3<f32>(0.0);
  }

  // Orthonormal tangent plane around `center` aligned with the sister ring's tilt axis.
  let rawAxis = aPack.xyz;
  let projAxis = rawAxis - center * dot(rawAxis, center);
  let axisLen = length(projAxis);
  let e1 = select(
    normalize(cross(center, vec3<f32>(0.0, 1.0, 0.0))),
    projAxis / axisLen,
    axisLen > 1e-4,
  );
  let e2 = cross(center, e1);
  let rel = dIn - center * cosDiff;
  let lx = dot(rel, e2);
  let ly = dot(rel, e1);

  // Foreshortening ratio from the ring axis inclination (clamped so it reads as a delicate ellipse).
  let foreshorten = clamp(abs(dot(rawAxis, center)), 0.16, 0.72);
  let ey = ly / foreshorten;
  let rEll = sqrt(lx * lx + ey * ey);
  let ringDist = abs(rEll - angRad);
  let lineWidth = max(pixAng * 1.35, angRad * 0.055);
  let hairline = exp(-(ringDist * ringDist) / (lineWidth * lineWidth));

  // Delicate crescent lighting along the sister ring + tiny central host star pinpoint.
  let theta = atan2(ey, lx);
  let lit = 0.28 + 0.72 * smoothstep(-0.35, 0.55, cos(theta - colPack.w));
  let starR = length(vec2<f32>(lx, ly));
  let starCore = exp(-(starR * starR) / max(pixAng * pixAng * 2.2, 1e-8)) * 0.55;

  return colPack.xyz * (bright * (hairline * lit + starCore));
}

// Renders one oblique grazing meteoroid / shooting star streak along its great-circle arc.
fn evalMeteor(dir: vec3<f32>, idx: u32, pixAng: f32) -> vec3<f32> {
  let base = idx * 3u;
  let sPack = u.meteors[base];
  let tPack = u.meteors[base + 1u];
  let cPack = u.meteors[base + 2u];
  let col = cPack.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let startDir = sPack.xyz;
  let arcLen = sPack.w;
  let tanDir = tPack.xyz;
  let uHead = tPack.w;
  let tailFrac = max(cPack.w, 0.05);

  let along = dot(dir, tanDir);
  let forward = dot(dir, startDir);
  if (forward < 0.35) {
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

  // Taper width from crisp glowing head to whisper-thin ionization trail.
  let tailPos = clamp((sClamped - tailStart) / max(uHead - tailStart, 1e-4), 0.0, 1.0);
  let width = max(pixAng * (0.95 + 1.15 * tailPos), 0.00055);
  let core = exp(-(perp * perp) / (width * width));
  let tailFade = tailPos * tailPos;

  // Bright incandescent head pinpoint right at `uHead`.
  let headAng = uHead * arcLen;
  let headDir = startDir * cos(headAng) + tanDir * sin(headAng);
  let headDist = length(dir - headDir);
  let headW = max(pixAng * 1.9, 0.0011);
  let headGlow = exp(-(headDist * headDist) / (headW * headW)) * 1.45;

  return col * (core * tailFade + headGlow);
}

// Renders smoothed shadow-plate diamond-ring solar corona during partial occultation.
fn evalEclipseCorona(dir: vec3<f32>, pixAng: f32) -> vec3<f32> {
  let strength = u.coronaColor.w;
  if (strength <= 0.001) {
    return vec3<f32>(0.0);
  }
  let starDir = u.starDirAlpha.xyz;
  let alpha = max(u.starDirAlpha.w, 0.003);
  let cosA = clamp(dot(dir, starDir), -1.0, 1.0);
  let maxCone = min(alpha * 20.0 + 0.14, 0.65);
  if (cosA < cos(maxCone)) {
    return vec3<f32>(0.0);
  }
  let ang = acos(cosA);
  let rNorm = ang / alpha;

  // Inner pearlescent chromosphere rim just outside rNorm = 1.0, fading into soft radial streamers.
  let limbBand = exp(-pow((rNorm - 1.08) / max(0.32, pixAng / alpha), 2.0));
  let outerHalo = exp(-max(rNorm - 1.0, 0.0) * 0.42) * smoothstep(0.82, 1.12, rNorm);

  // Gentle azimuthal coronal streamers (fixed to the local star frame, zero flicker).
  let diamondDir = u.diamondMeta.xyz;
  let ortho = normalize(cross(starDir, diamondDir));
  let rel = dir - starDir * cosA;
  let phi = atan2(dot(rel, ortho), dot(rel, diamondDir));
  let streamers = 0.72 + 0.28 * (0.6 * cos(phi * 2.0) + 0.4 * cos(phi * 5.0 + 0.8));

  // Asymmetric diamond-ring jewel right at the occulting shadow-plate limb (`starDir + alpha * diamondDir`).
  let jewelDir = normalize(starDir + diamondDir * (alpha * 1.04));
  let jewelAng = acos(clamp(dot(dir, jewelDir), -1.0, 1.0));
  let jewelW = max(alpha * 0.65, pixAng * 2.2);
  let jewel = exp(-(jewelAng * jewelAng) / (jewelW * jewelW)) * 1.35;

  let coronaIntensity = (limbBand * 0.68 + outerHalo * 0.36 * streamers + jewel);
  return u.coronaColor.xyz * coronaIntensity;
}

// Gentle distant storm-band cloud glow strictly on the night arch.
fn evalArchStorm(dir: vec3<f32>, idx: u32) -> vec3<f32> {
  let base = idx * 2u;
  let dPack = u.storms[base];
  let cPack = u.storms[base + 1u];
  let col = cPack.xyz;
  if (max(col.x, max(col.y, col.z)) <= 0.001) {
    return vec3<f32>(0.0);
  }
  let ang = acos(clamp(dot(dir, dPack.xyz), -1.0, 1.0));
  let rad = max(dPack.w, 0.005);
  if (ang > rad * 4.0) {
    return vec3<f32>(0.0);
  }
  let glow = exp(-(ang * ang) / (rad * rad));
  return col * glow;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dir = normalize(in.ray);
  // Compute pixel angular footprint strictly in uniform control flow.
  let ddx = dpdx(dir);
  let ddy = dpdy(dir);
  let pixAng = max(sqrt(max(dot(ddx, ddx), dot(ddy, ddy))), 1e-5);

  let nightGain = u.band.w;
  let archCov = archCoverage(dir, pixAng);
  let openSky = 1.0 - archCov;

  var addCol = vec3<f32>(0.0);

  // 1. Distant sister rings in deep space (occluded cleanly behind the local arch).
  if (openSky > 0.001 && nightGain > 0.001) {
    let ca = u.rotCount.x;
    let sa = u.rotCount.y;
    let dIn = vec3<f32>(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);

    let sisterCount = u32(u.rotCount.w + 0.5);
    var sisterCol = vec3<f32>(0.0);
    if (sisterCount > 0u) {
      sisterCol += evalSisterRing(dIn, 0u, pixAng) * nightGain;
    }
    if (sisterCount > 1u) {
      sisterCol += evalSisterRing(dIn, 1u, pixAng) * nightGain;
    }
    addCol += sisterCol * openSky;
  }

  // 2. Oblique grazing shooting stars in the local upper atmosphere (in front of the far arch,
  // occluded by foreground terrain/walls via early-Z depthCompare: 'equal').
  let meteorCount = u32(u.rotCount.z + 0.5);
  if (meteorCount > 0u && nightGain > 0.001) {
    if (meteorCount > 0u) {
      addCol += evalMeteor(dir, 0u, pixAng);
    }
    if (meteorCount > 1u) {
      addCol += evalMeteor(dir, 1u, pixAng);
    }
    if (meteorCount > 2u) {
      addCol += evalMeteor(dir, 2u, pixAng);
    }
    if (meteorCount > 3u) {
      addCol += evalMeteor(dir, 3u, pixAng);
    }
  }

  // 3. Distant dark-arch thunderstorm glows strictly inside the arch band at night.
  let stormCount = u32(u.diamondMeta.w + 0.5);
  if (archCov > 0.05 && stormCount > 0u) {
    var stormCol = evalArchStorm(dir, 0u);
    if (stormCount > 1u) {
      stormCol += evalArchStorm(dir, 1u);
    }
    addCol += stormCol * archCov;
  }

  // 4. Shadow-plate diamond-ring solar corona around the central star (distance R, strictly in
  // front of the opposite arch at 2R; terrain/walls occlude via early-Z).
  if (u.coronaColor.w > 0.001) {
    addCol += evalEclipseCorona(dir, pixAng);
  }

  return vec4<f32>(addCol, 0.0);
}
