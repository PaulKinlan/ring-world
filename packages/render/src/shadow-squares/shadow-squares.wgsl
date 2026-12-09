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

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  // Reconstruct camera-relative world ray on infinite reversed-Z near plane (matches SkyPass).
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  var out: VOut;
  // Place fullscreen triangle at z = 0.0 (reversed-Z sky plane) so depthCompare: 'equal' skips all geometry.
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

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let rayLenSq = dot(in.ray, in.ray);
  if (rayLenSq <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.ray * inverseSqrt(rayLenSq);

  let count = ss.plate0.x;
  let pOverR = ss.plate0.y;
  let halfLen = ss.plate0.z;
  let slotPhase0 = ss.plate0.w;

  let slotAngle = ss.plate1.x;
  let zp = ss.plate1.y;
  let camSNorm = ss.plate1.z;
  let silhouetteOpacity = ss.plate1.w;

  let rc = ss.ring0.x;
  let cCyl = ss.ring0.y;
  let halfWOverR = ss.ring0.z;
  let u0OverR = ss.ring0.w;

  let starDir = ss.star0.xyz;
  let effAlpha = max(ss.star0.w, 1e-4);
  let starCol = svec3(sf16(ss.star1.x), sf16(ss.star1.y), sf16(ss.star1.z));
  let cosCoronaCone = ss.star1.w;

  let eclipseAmt = ss.eclipse0.x;
  let penumbra = ss.eclipse0.y;
  let totality = ss.eclipse0.z;
  let diamondSide = ss.eclipse0.w;

  let pixAng = max(ss.view0.x, 1e-5);
  let airFade = ss.view0.y;
  let animTime = ss.view0.z;

  let intensity = ss.style0.x;
  let wireGain = ss.style0.y;
  let twilightGain = ss.style0.z;
  let maxHdr = sf16(ss.style0.w);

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

      // Ringworld arch occlusion distance so low horizon arch hides plates behind it,
      // while high overhead arch sits cleanly behind the inner shadow-square ring.
      var tArch: f32 = 1e6;
      let archDisc = b * b + a * cCyl;
      if (archDisc >= 0.0) {
        let tCand = (b + sqrt(archDisc)) * invA;
        if (tCand > 0.0 && abs(u0OverR + tCand * dir.y) <= halfWOverR) {
          tArch = tCand;
        }
      }

      // Near side of inner shadow-square ring (between camera and star/arch).
      let tNear = (b - sd) * invA;
      if (tNear > 0.0 && tNear < tArch) {
        let ppY = u0OverR + tNear * dir.y;
        let uAA = max(pixAng * tNear * 1.15, 1e-5);
        if (abs(ppY) < zp + uAA * 1.5) {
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

          // Sun-backlit metallic rim bevel along plate edges + subtle scrith structural ribs.
          let angRim = smoothstep(max(halfLen - angAA * 1.8, halfLen * 0.85), halfLen, deltaAng) * covAng;
          let uRim = smoothstep(max(zp - uAA * 1.5, zp * 0.78), zp, abs(ppY)) * covU;
          nearEdgeRim = clamp(max(angRim * covU, uRim * covAng), 0.0, 1.0);
          let uFrac = abs(ppY) / max(zp, 1e-4);
          let ribWave = 0.5 + 0.5 * cos((deltaAng / max(halfLen, 1e-4)) * 18.849556);
          nearRibShade = 0.88 + 0.12 * ribWave * (1.0 - 0.4 * uFrac);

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

      // Far side of inner shadow-square ring (visible across the distant sky vault).
      let tFar = (b + sd) * invA;
      if (tFar > 0.0 && tFar < tArch && nearPlateCov < 0.98) {
        let ppY = u0OverR + tFar * dir.y;
        let uAA = max(pixAng * tFar * 1.15, 1e-5);
        if (abs(ppY) < zp + uAA) {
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
          let uRim = smoothstep(max(zp - uAA * 1.5, zp * 0.78), zp, abs(ppY)) * covU;
          farEdgeRim = clamp(uRim * covAng, 0.0, 1.0);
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
    coronaCol += pearlTint * sf16(coronaRadial * coronaStrength * plateCoronaOcc * 0.92);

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
      coronaCol += rubyGold * sf16(diamondBurst * (1.0 - 0.65 * nearPlateCov));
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
    twilightCol = warmBelt * sf16(bandMask * azimBoost * twilightStrength * 0.34);
  }

  // --- 4. Premultiplied-alpha composite (dark monolith + additive filaments/corona/twilight) ---
  let nearAlpha = clamp(nearPlateCov * silhouetteOpacity * intensity, 0.0, 0.96);
  let farAlpha = clamp(farPlateCov * 0.52 * intensity, 0.0, 0.55);
  let wireAlpha = clamp(wireCov * 0.34 * intensity, 0.0, 0.42);
  let totalAlpha = clamp(nearAlpha + farAlpha * (1.0 - nearAlpha) + wireAlpha * (1.0 - nearAlpha), 0.0, 0.96);

  var outRgb = svec3(sf16(0.0));
  if (nearAlpha > 1e-4) {
    let airVeil = svec3(sf16(0.012), sf16(0.018), sf16(0.032)) * sf16(airFade * (1.0 - 0.65 * totality));
    let monolith = svec3(sf16(0.014), sf16(0.018), sf16(0.028)) * sf16(nearRibShade) + airVeil;
    let rimGlow = starCol * sf16(nearEdgeRim * (0.14 + 0.48 * penumbra + 0.18 * totality));
    outRgb += (monolith + rimGlow) * sf16(nearAlpha);
  }
  if (farAlpha > 1e-4) {
    let farTint = svec3(sf16(0.020), sf16(0.024), sf16(0.034)) + starCol * sf16(0.05 + 0.12 * farEdgeRim);
    outRgb += farTint * sf16(farAlpha * (1.0 - nearAlpha));
  }
  if (wireCov > 0.005) {
    let wireTint = mix(svec3(sf16(0.68), sf16(0.78), sf16(0.95)), starCol, sf16(0.62));
    outRgb += wireTint * sf16(wireCov * wireGlint * wireGain * intensity * 0.65);
  }

  outRgb += (coronaCol + twilightCol) * sf16(intensity);
  outRgb = clamp(outRgb, svec3(sf16(0.0)), svec3(maxHdr));

  if (totalAlpha < 1e-4 && max(outRgb.x, max(outRgb.y, outRgb.z)) < 1e-4) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(f32(outRgb.x), f32(outRgb.y), f32(outRgb.z), totalAlpha);
}
