// Niven's Ringworld Orbiting Shadow-Square Eclipse Curtain, Tether Filaments & Rim Twilight Glow
// (`?flags=shadow-squares`). Prepended with FRAME_UNIFORMS_WGSL in pass.ts.
// Hardware early-Z sky-only (`depthCompare: 'equal'` at reversed-Z 0.0), premultiplied-alpha
// compositing (dark monolith silhouette + additive HDR wire glint / corona / twilight in 1 pass),
// conditional `shader-f16` shading with exact `f32` ray-cylinder geometry, zero textures, zero pow().

alias sf16 = f32;
alias svec3 = vec3<f32>;

struct ShadowSquaresUniforms {
  // x: count, y: pOverR, z: halfLenRad, w: slotPhase0 [0,1)
  plate0: vec4<f32>,
  // x: slotAngleRad, y: zp (half u-height in R), z: camSNorm [0,1), w: silhouetteOpacity
  plate1: vec4<f32>,
  // x: rc (1 - h/R), y: cCyl (eh*(2-eh)), z: halfWOverR, w: u0OverR
  ring0: vec4<f32>,
  // xyz: unit starAxisDir (local camera frame), w: effAlphaRad
  star0: vec4<f32>,
  // xyz: star color RGB, w: cosCoronaCone
  star1: vec4<f32>,
  // x: eclipseAmt [0,1], y: penumbra [0,1], z: totality [0,1], w: diamondSide (-1/+1)
  eclipse0: vec4<f32>,
  // x: pixAngApprox, y: airFade [0,1], z: animTimeRad [0,2pi), w: reducedMotion (0/1)
  view0: vec4<f32>,
  // x: intensity [0,2], y: wireGlintGain [0,2], z: twilightGain [0,2], w: maxHdr
  style0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ss: ShadowSquaresUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

const SS_INV_TWO_PI: f32 = 0.15915494309;
const SS_TWO_PI: f32 = 6.28318530718;
const SS_SEG_N: i32 = 16;
const SS_STEP_ANG: f32 = 0.39269908169872414;
const SS_OCT_STEP: f32 = 0.7853981633974483;
const SS_INV_COS_PI16: f32 = 1.0195911583;
const SS_INV_COS_PI8: f32 = 1.0823922003;

// Projects a world-direction segment into NDC while clipping safely against w = 1e-4
// so oblique/overhead geometry never wraps behind the camera into full-screen bounds.
fn ssExpandSeg(
  a: vec3<f32>,
  b: vec3<f32>,
  mn: ptr<function, vec2<f32>>,
  mx: ptr<function, vec2<f32>>,
  anyFront: ptr<function, bool>,
) {
  let ca = frame.viewProj * vec4<f32>(a, 0.0);
  let cb = frame.viewProj * vec4<f32>(b, 0.0);
  let aIn = ca.w > 1e-4;
  let bIn = cb.w > 1e-4;
  if (aIn) {
    *anyFront = true;
    let na = ca.xy / ca.w;
    *mn = min(*mn, na);
    *mx = max(*mx, na);
  }
  if (bIn) {
    *anyFront = true;
    let nb = cb.xy / cb.w;
    *mn = min(*mn, nb);
    *mx = max(*mx, nb);
  }
  if (aIn != bIn) {
    let t = (1e-4 - ca.w) / (cb.w - ca.w);
    let cc = mix(ca, cb, t);
    *anyFront = true;
    let nc = cc.xy / 1e-4;
    *mn = min(*mn, nc);
    *mx = max(*mx, nc);
  }
}

fn ssInvRayDir(ndc: vec2<f32>) -> vec3<f32> {
  let p = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(p.w) > 1e-6;
  return select(vec3<f32>(0.0, 0.0, 1.0), p.xyz / select(1.0, p.w, validW), validW);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var mn = vec2<f32>(1e9, 1e9);
  var mx = vec2<f32>(-1e9, -1e9);
  var anyFront = false;
  var fullScreen = false;

  let count = ss.plate0.x;
  let pOverR = ss.plate0.y;
  let zp = ss.plate1.y;
  let rc = ss.ring0.x;
  let u0OverR = ss.ring0.w;
  let pixAng = max(ss.view0.x, 1e-5);

  // Conservative screen-space union of plates/wires (circumscribed 16-gon prism),
  // corona cone (circumscribed 8-gon), and twilight band (4x4 affine dir.z interval grid).
  // Emits a 2-triangle quad covering only affected tiles, or collapses offscreen when empty.
  if (count > 0.0 && pOverR > 0.0) {
    let zpM = zp + max(pixAng * (rc + pOverR) * 1.15, 1e-5) * 1.5 + 2e-3;
    if (rc <= pOverR * 1.05 || zpM >= 0.45) {
      fullScreen = true;
    } else {
      let rOut = pOverR * SS_INV_COS_PI16;
      let yBot = -u0OverR - zpM;
      let yTop = -u0OverR + zpM;
      var prevBot = vec3<f32>(rOut, yBot, rc);
      var prevTop = vec3<f32>(rOut, yTop, rc);
      ssExpandSeg(prevBot, prevTop, &mn, &mx, &anyFront);
      for (var i: i32 = 1; i <= SS_SEG_N; i++) {
        let ang = f32(i) * SS_STEP_ANG;
        let px = rOut * cos(ang);
        let pz = rc + rOut * sin(ang);
        let curBot = vec3<f32>(px, yBot, pz);
        let curTop = vec3<f32>(px, yTop, pz);
        ssExpandSeg(prevBot, curBot, &mn, &mx, &anyFront);
        ssExpandSeg(prevTop, curTop, &mn, &mx, &anyFront);
        ssExpandSeg(curBot, curTop, &mn, &mx, &anyFront);
        prevBot = curBot;
        prevTop = curTop;
      }
    }
  }

  let eclipseAct = max(ss.eclipse0.x, ss.eclipse0.y);
  if (!fullScreen && eclipseAct > 0.005) {
    let cosCone = clamp(ss.star1.w, -1.0, 1.0);
    if (cosCone <= 0.25) {
      fullScreen = true;
    } else {
      let sinCone = sqrt(max(1.0 - cosCone * cosCone, 0.0));
      let tanOct = (sinCone / max(cosCone, 1e-4)) * SS_INV_COS_PI8 * 1.04;
      let starDir = ss.star0.xyz;
      let projS = vec3<f32>(1.0, 0.0, 0.0) - starDir * starDir.x;
      let projSLenSq = dot(projS, projS);
      let b1 = select(vec3<f32>(0.0, 1.0, 0.0), projS * inverseSqrt(projSLenSq), projSLenSq > 1e-8);
      let b2 = cross(starDir, b1);
      var prevC = starDir + b1 * tanOct;
      ssExpandSeg(starDir, prevC, &mn, &mx, &anyFront);
      for (var i: i32 = 1; i <= 8; i++) {
        let a = f32(i) * SS_OCT_STEP;
        let curC = starDir + (b1 * cos(a) + b2 * sin(a)) * tanOct;
        ssExpandSeg(prevC, curC, &mn, &mx, &anyFront);
        prevC = curC;
      }
    }
  }

  let twiStr = clamp(ss.eclipse0.y * 0.85 + ss.eclipse0.z * 0.35, 0.0, 1.0) * ss.style0.z * ss.view0.y;
  if (!fullScreen && twiStr > 0.002) {
    let rc0 = ssInvRayDir(vec2<f32>(0.0, 0.0));
    let rx0 = ssInvRayDir(vec2<f32>(1.0, 0.0)) - rc0;
    let ry0 = ssInvRayDir(vec2<f32>(0.0, 1.0)) - rc0;
    let aa = dot(rx0, rx0);
    let ab = dot(rx0, ry0);
    let bb = dot(ry0, ry0);
    let ac = dot(rx0, rc0);
    let bc = dot(ry0, rc0);
    let det = max(aa * bb - ab * ab, 1e-12);
    let xMinG = (-bb * ac + ab * bc) / det;
    let yMinG = (ab * ac - aa * bc) / det;

    for (var gy: i32 = 0; gy < 4; gy++) {
      let y0 = -1.0 + f32(gy) * 0.5;
      let y1 = y0 + 0.5;
      for (var gx: i32 = 0; gx < 4; gx++) {
        let x0 = -1.0 + f32(gx) * 0.5;
        let x1 = x0 + 0.5;
        let p00 = rc0 + rx0 * x0 + ry0 * y0;
        let p10 = rc0 + rx0 * x1 + ry0 * y0;
        let p01 = rc0 + rx0 * x0 + ry0 * y1;
        let p11 = rc0 + rx0 * x1 + ry0 * y1;
        let maxLen = max(
          sqrt(max(max(max(dot(p00, p00), dot(p10, p10)), max(dot(p01, p01), dot(p11, p11))), 0.0)),
          1e-6,
        );
        let xc = clamp(xMinG, x0, x1);
        let yc = clamp(yMinG, y0, y1);
        let pc = rc0 + rx0 * xc + ry0 * yc;
        let minLen = max(
          sqrt(max(min(min(min(dot(p00, p00), dot(p10, p10)), min(dot(p01, p01), dot(p11, p11))), dot(pc, pc)), 0.0)),
          1e-6,
        );
        let zLo = min(min(p00.z, p10.z), min(p01.z, p11.z));
        let zHi = max(max(p00.z, p10.z), max(p01.z, p11.z));
        let cellMinZ = select(zLo / maxLen, zLo / minLen, zLo < 0.0);
        let cellMaxZ = select(zHi / minLen, zHi / maxLen, zHi < 0.0);
        if (cellMaxZ >= -0.05 && cellMinZ <= 0.42) {
          anyFront = true;
          mn = min(mn, vec2<f32>(x0, y0));
          mx = max(mx, vec2<f32>(x1, y1));
        }
      }
    }
  }

  var out: VOut;
  if (fullScreen) {
    mn = vec2<f32>(-1.0, -1.0);
    mx = vec2<f32>(1.0, 1.0);
    anyFront = true;
  } else {
    mn = clamp(mn - vec2<f32>(0.015), vec2<f32>(-1.0), vec2<f32>(1.0));
    mx = clamp(mx + vec2<f32>(0.015), vec2<f32>(-1.0), vec2<f32>(1.0));
  }

  if (!anyFront || mn.x >= mx.x || mn.y >= mx.y) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.ray = vec3<f32>(0.0, 0.0, 1.0);
    return out;
  }

  let u = f32(vid == 1u || vid == 4u || vid == 5u);
  let v = f32(vid == 2u || vid == 3u || vid == 5u);
  let ndc = mix(mn, mx, vec2<f32>(u, v));
  // Reconstruct camera-relative world ray on infinite reversed-Z near plane (matches SkyPass).
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  // Place quad at z = 0.0 (reversed-Z sky plane) so depthCompare: 'greater-equal' skips foreground geometry.
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  return out;
}

fn ssSafeAtan2(y: f32, x: f32) -> f32 {
  if (abs(x) + abs(y) <= 1e-12) {
    return 0.0;
  }
  return atan2(y, x);
}

// IEEE-754 NaN/+Inf-safe hue-preserving f32 HDR cap (avoids Metal 3 f16 clamp NaN & hue skew).
fn clampShadowSquaresHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeMax = select(1.85, clamp(maxHdr, 0.0, 64.0), maxHdr >= 0.0 && maxHdr <= 1e20);
  let finite = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak > safeMax && peak > 1e-6) {
    return finite * (safeMax / peak);
  }
  return finite;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let rayLenSq = dot(in.ray, in.ray);
  if (rayLenSq <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.ray * inverseSqrt(rayLenSq);

  let count = ss.plate0.x;
  let pOverR = ss.plate0.y;
  let halfLen = max(ss.plate0.z, 1e-4);
  let slotPhase0 = ss.plate0.w;

  let slotAngle = ss.plate1.x;
  let zp = max(ss.plate1.y, 1e-4);
  let camSNorm = ss.plate1.z;
  let silhouetteOpacity = clamp(select(0.0, ss.plate1.w, ss.plate1.w >= 0.0), 0.0, 1.0);

  let rc = ss.ring0.x;
  let cCyl = ss.ring0.y;
  let halfWOverR = ss.ring0.z;
  let u0OverR = ss.ring0.w;

  let starDir = ss.star0.xyz;
  let effAlpha = max(ss.star0.w, 1e-4);
  let starRgbRaw = ss.star1.xyz;
  let starRgbSafe = clamp(select(vec3<f32>(0.0), starRgbRaw, starRgbRaw >= vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(64.0));
  let starCol = svec3(sf16(starRgbSafe.x), sf16(starRgbSafe.y), sf16(starRgbSafe.z));
  let cosCoronaCone = ss.star1.w;

  let eclipseAmt = clamp(select(0.0, ss.eclipse0.x, ss.eclipse0.x >= 0.0), 0.0, 1.0);
  let penumbra = clamp(select(0.0, ss.eclipse0.y, ss.eclipse0.y >= 0.0), 0.0, 1.0);
  let totality = clamp(select(0.0, ss.eclipse0.z, ss.eclipse0.z >= 0.0), 0.0, 1.0);
  let diamondSide = ss.eclipse0.w;

  let pixAng = max(ss.view0.x, 1e-5);
  let airFade = clamp(select(0.0, ss.view0.y, ss.view0.y >= 0.0), 0.0, 1.0);
  let animTime = ss.view0.z;

  let intensity = clamp(select(0.0, ss.style0.x, ss.style0.x >= 0.0), 0.0, 64.0);
  let wireGain = clamp(select(0.0, ss.style0.y, ss.style0.y >= 0.0), 0.0, 64.0);
  let twilightGain = clamp(select(0.0, ss.style0.z, ss.style0.z >= 0.0), 0.0, 64.0);
  let maxHdrF32 = ss.style0.w;

  // --- 1. Inner shadow-square cylinder intersection (near curtain + wires + far vault) ---
  var nearPlateCov: f32 = 0.0;
  var nearEdgeRim: f32 = 0.0;
  var nearRibShade: f32 = 1.0;
  var wireCov: f32 = 0.0;
  var wireGlint: f32 = 0.0;
  var farPlateCov: f32 = 0.0;
  var farEdgeRim: f32 = 0.0;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let hasA = a > 1e-10;

  // Conservative u-band pre-reject before sqrt(disc) & atan2 (skips >85% of sky pixels).
  let tMin = max(rc - pOverR, 0.0);
  let bandReject = (abs(dir.y) - 1.5 * pixAng) * tMin > zp + 1e-4 + abs(u0OverR);

  if (count > 0.0 && pOverR > 0.0 && hasA && !bandReject && (b > 0.0 || rc <= pOverR)) {
    let cPlate = rc * rc - pOverR * pOverR;
    let dp = b * b - a * cPlate;
    if (dp > 0.0) {
      let invA = 1.0 / a;
      let sd = sqrt(dp);

      // Lazy arch occlusion: only evaluate sqrt(archDisc) when near/far rays actually intersect the plate strip.
      var tArchResolved: f32 = -1.0;

      // Near side of inner shadow-square ring (between camera and star/arch).
      let tNear = (b - sd) * invA;
      if (tNear > 0.0) {
        let ppY = u0OverR + tNear * dir.y;
        let uAA = max(pixAng * tNear * 1.15, 1e-5);
        if (abs(ppY) < zp + uAA * 1.5) {
          var tArch: f32 = 1e6;
          let archDisc = b * b + a * cCyl;
          if (archDisc >= 0.0) {
            let tCand = (b + sqrt(archDisc)) * invA;
            if (tCand > 0.0 && abs(u0OverR + tCand * dir.y) <= halfWOverR) {
              tArch = tCand;
            }
          }
          tArchResolved = tArch;
          if (tNear < tArch) {
            let ppx = tNear * dir.x;
            let ppz = tNear * dir.z - rc;
            let th = ssSafeAtan2(ppx, -ppz);
            let sPlate = fract(camSNorm + th * SS_INV_TWO_PI);
            let fSlot = fract(slotPhase0 - count * sPlate + 0.5) - 0.5;
            let deltaAng = abs(fSlot) * slotAngle;
            let angAA = max(pixAng * (tNear / max(pOverR, 0.05)) * 1.15, 1e-4);

            let covAng = 1.0 - smoothstep(halfLen - angAA, halfLen + angAA, deltaAng);
            let covU = 1.0 - smoothstep(zp - uAA, zp + uAA, abs(ppY));
            nearPlateCov = covAng * covU;

            if (nearPlateCov > 1e-4) {
              // Sun-backlit metallic rim bevel along plate edges + subtle scrith structural ribs.
              let angRimLo = min(max(halfLen - angAA * 1.8, halfLen * 0.85), halfLen - 1e-5);
              let uRimLo = min(max(zp - uAA * 1.5, zp * 0.78), zp - 1e-5);
              let angRim = smoothstep(angRimLo, halfLen, deltaAng) * covAng;
              let uRim = smoothstep(uRimLo, zp, abs(ppY)) * covU;
              nearEdgeRim = clamp(max(angRim * covU, uRim * covAng), 0.0, 1.0);
              let uFrac = abs(ppY) / max(zp, 1e-4);
              let ribWave = 0.5 + 0.5 * cos((deltaAng / max(halfLen, 1e-4)) * 18.849556);
              nearRibShade = 0.88 + 0.12 * ribWave * (1.0 - 0.4 * uFrac);
            }

            // Razor-sharp glinting shadow-square wire tether filaments across gaps between squares.
            let gapMask = 1.0 - nearPlateCov;
            if (gapMask > 0.01 && wireGain > 0.002) {
              let wireW = max(pixAng * tNear * 0.9, zp * 0.022);
              let dCenter = abs(ppY);
              let dOuter = abs(abs(ppY) - zp * 0.8);
              let centerW = 1.0 - smoothstep(wireW * 0.35, wireW * 1.6, dCenter);
              let outerW = (1.0 - smoothstep(wireW * 0.35, wireW * 1.6, dOuter)) * 0.78;
              wireCov = gapMask * max(centerW, outerW);
              if (wireCov > 0.005) {
                let cosSunRay = clamp(dot(dir, starDir), -1.0, 1.0);
                let sunSpec = smoothstep(0.15, 0.995, cosSunRay);
                let sheen = 0.55 + 0.45 * sin(sPlate * count * SS_TWO_PI * 2.0 - animTime);
                wireGlint = (0.28 + 0.95 * sunSpec * sunSpec) * sheen;
              }
            }
          }
        }
      }

      // Far side of inner shadow-square ring (visible across the distant sky vault).
      let tFar = (b + sd) * invA;
      if (tFar > 0.0 && nearPlateCov < 0.98) {
        let ppY = u0OverR + tFar * dir.y;
        let uAA = max(pixAng * tFar * 1.15, 1e-5);
        if (abs(ppY) < zp + uAA) {
          var tArchF: f32 = tArchResolved;
          if (tArchF < 0.0) {
            tArchF = 1e6;
            let archDisc = b * b + a * cCyl;
            if (archDisc >= 0.0) {
              let tCand = (b + sqrt(archDisc)) * invA;
              if (tCand > 0.0 && abs(u0OverR + tCand * dir.y) <= halfWOverR) {
                tArchF = tCand;
              }
            }
          }
          if (tFar < tArchF) {
            let ppx = tFar * dir.x;
            let ppz = tFar * dir.z - rc;
            let th = ssSafeAtan2(ppx, -ppz);
            let sPlate = fract(camSNorm + th * SS_INV_TWO_PI);
            let fSlot = fract(slotPhase0 - count * sPlate + 0.5) - 0.5;
            let deltaAng = abs(fSlot) * slotAngle;
            let angAA = max(pixAng * (tFar / max(pOverR, 0.05)) * 1.15, 1e-4);
            let covAng = 1.0 - smoothstep(halfLen - angAA, halfLen + angAA, deltaAng);
            let covU = 1.0 - smoothstep(zp - uAA, zp + uAA, abs(ppY));
            farPlateCov = covAng * covU * (1.0 - nearPlateCov);
            if (farPlateCov > 1e-4) {
              let farURimLo = min(max(zp - uAA * 1.5, zp * 0.78), zp - 1e-5);
              let uRim = smoothstep(farURimLo, zp, abs(ppY)) * covU;
              farEdgeRim = clamp(uRim * covAng, 0.0, 1.0);
            }
          }
        }
      }
    }
  }

  // --- 2. Solar eclipse corona & diamond-ring chromospheric flare ---
  var coronaCol = svec3(sf16(0.0));
  let eclipseActivity = max(eclipseAmt, penumbra);
  let cosStar = clamp(dot(dir, starDir), -1.0, 1.0);
  if (eclipseActivity > 0.005 && cosStar > cosCoronaCone) {
    let ang = acos(cosStar);
    let rNorm = ang / effAlpha;

    // Local tangent frame around starAxisDir (+s tangent aligned with shadow-square travel).
    let projS = vec3<f32>(1.0, 0.0, 0.0) - starDir * starDir.x;
    let projSLenSq = dot(projS, projS);
    let tanS = select(vec3<f32>(1.0, 0.0, 0.0), projS * inverseSqrt(projSLenSq), projSLenSq > 1e-8);
    let tanU = cross(starDir, tanS);
    let off = dir - starDir * cosStar;
    let ox = dot(off, tanS);
    let oy = dot(off, tanU);
    let phi = ssSafeAtan2(oy, ox);

    // Pearly equatorial magnetic corona streamers + inner chromospheric halo.
    let eqStretch = 1.0 + 0.35 * cos(2.0 * phi);
    let rEff = max(rNorm - 0.82, 0.0) / eqStretch;
    let invHalo = 1.0 / (1.0 + rEff * rEff * 0.72);
    let innerRing = exp(-abs(rNorm - 1.04) * 3.8);
    let streamers = 0.56 + 0.44 * cos(6.0 * phi + 0.25 * sin(animTime));
    let coronaRadial = (invHalo * invHalo * streamers * 0.62 + innerRing * 0.55) * smoothstep(0.68, 1.02, rNorm);
    let coronaStrength = clamp(totality * 0.95 + penumbra * 0.58, 0.0, 1.0);
    // Near shadow square sits in front of the central star and occludes the corona behind it,
    // leaving pearly streamers flaring cleanly out from behind the dark monolith's silhouette.
    let plateCoronaOcc = 1.0 - 0.94 * nearPlateCov;
    let pearlTint = mix(starCol, svec3(sf16(0.76), sf16(0.87), sf16(1.0)), sf16(0.52));
    coronaCol += pearlTint * sf16(clamp(coronaRadial * coronaStrength * plateCoronaOcc * 0.92, 0.0, 64.0));

    // Diamond-ring Baily's-bead flare on the exact uncovered solar limb during ingress/egress.
    if (penumbra > 0.01) {
      let limbCenter = vec2<f32>(diamondSide * effAlpha * 0.94, 0.0);
      let dLimb = vec2<f32>(ox, oy) - limbCenter;
      let limbR = length(dLimb) / effAlpha;
      let coreInv = 1.0 / (1.0 + limbR * limbR * 5.2);
      let spikeX = 1.0 / (1.0 + abs(dLimb.y / effAlpha) * 14.0 + abs(dLimb.x / effAlpha) * 1.4);
      let spikeY = 1.0 / (1.0 + abs(dLimb.x / effAlpha) * 14.0 + abs(dLimb.y / effAlpha) * 1.4);
      let diamondBurst = (coreInv * coreInv * 1.15 + (spikeX + spikeY) * 0.24) * penumbra;
      let rubyGold = mix(svec3(sf16(1.0), sf16(0.84), sf16(0.56)), svec3(sf16(1.0), sf16(0.42), sf16(0.32)), sf16(clamp(limbR * 0.35, 0.0, 0.65)));
      coronaCol += rubyGold * sf16(clamp(diamondBurst * (1.0 - 0.65 * nearPlateCov), 0.0, 64.0));
    }
  }

  // --- 3. Subtle Ringworld umbral twilight horizon band modulation ---
  var twilightCol = svec3(sf16(0.0));
  let twilightStrength = clamp(penumbra * 0.85 + totality * 0.35, 0.0, 1.0) * twilightGain * airFade;
  if (twilightStrength > 0.002 && dir.z > -0.05 && dir.z < 0.42) {
    let elevRise = smoothstep(-0.04, 0.045, dir.z);
    let elevFall = 1.0 - smoothstep(0.05, 0.40, dir.z);
    let bandMask = elevRise * elevFall;
    let elevFrac = clamp(dir.z / 0.36, 0.0, 1.0);
    let azimBoost = 0.68 + 0.32 * max(dir.x * starDir.x + dir.y * starDir.y, 0.0);
    let warmBelt = mix(svec3(sf16(0.46), sf16(0.18), sf16(0.08)), svec3(sf16(0.14), sf16(0.09), sf16(0.24)), sf16(elevFrac));
    twilightCol = warmBelt * sf16(clamp(bandMask * azimBoost * twilightStrength * 0.34, 0.0, 64.0));
  }

  // --- 4. Premultiplied-alpha composite (dark monolith + additive filaments/corona/twilight) ---
  let nearAlpha = clamp(nearPlateCov * silhouetteOpacity * intensity, 0.0, 0.96);
  let farAlpha = clamp(farPlateCov * 0.52 * intensity, 0.0, 0.55);
  let wireAlpha = clamp(wireCov * 0.34 * intensity, 0.0, 0.42);
  let totalAlpha = clamp(nearAlpha + farAlpha * (1.0 - nearAlpha) + wireAlpha * (1.0 - nearAlpha), 0.0, 0.96);

  var outRgb = svec3(sf16(0.0));
  if (nearAlpha > 1e-4) {
    let airVeil = svec3(sf16(0.012), sf16(0.018), sf16(0.032)) * sf16(clamp(airFade * (1.0 - 0.65 * totality), 0.0, 64.0));
    let monolith = svec3(sf16(0.014), sf16(0.018), sf16(0.028)) * sf16(clamp(nearRibShade, 0.0, 64.0)) + airVeil;
    let rimGlow = starCol * sf16(clamp(nearEdgeRim * (0.14 + 0.48 * penumbra + 0.18 * totality), 0.0, 64.0));
    outRgb += (monolith + rimGlow) * sf16(nearAlpha);
  }
  if (farAlpha > 1e-4) {
    let farTint = svec3(sf16(0.020), sf16(0.024), sf16(0.034)) + starCol * sf16(clamp(0.05 + 0.12 * farEdgeRim, 0.0, 64.0));
    outRgb += farTint * sf16(farAlpha * (1.0 - nearAlpha));
  }
  if (wireCov > 0.005) {
    let wireTint = mix(svec3(sf16(0.68), sf16(0.78), sf16(0.95)), starCol, sf16(0.62));
    outRgb += wireTint * sf16(clamp(wireCov * wireGlint * wireGain * intensity * 0.65, 0.0, 64.0));
  }

  let outF32 = vec3<f32>(f32(outRgb.x), f32(outRgb.y), f32(outRgb.z))
    + (vec3<f32>(f32(coronaCol.x), f32(coronaCol.y), f32(coronaCol.z))
      + vec3<f32>(f32(twilightCol.x), f32(twilightCol.y), f32(twilightCol.z))) * intensity;
  let safeRgb = clampShadowSquaresHdr(outF32, maxHdrF32);
  let safeAlpha = select(0.0, totalAlpha, totalAlpha >= 0.0);

  if (safeAlpha < 1e-4 && max(safeRgb.x, max(safeRgb.y, safeRgb.z)) < 1e-4) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(safeRgb, safeAlpha);
}
