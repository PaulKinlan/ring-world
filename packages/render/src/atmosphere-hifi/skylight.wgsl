// Order-20 AMBIENT compute integrator: integrates Sky-View LUT + analytic curved ring arch
// (with arch's own air limb & archBrightness dial) into SkyLightUniforms `(up, side, down, sunAtCam)`.
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, common.wgsl, and HIFI_SKYLIGHT_WGSL in pass.ts.

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(2) var lutSampler: sampler;
@group(0) @binding(3) var transTex: texture_2d<f32>;
@group(0) @binding(4) var skyViewTex: texture_2d<f32>;
@group(0) @binding(5) var<storage, read_write> skyLightOut: SkyLightUniforms;

var<workgroup> accUp: array<fvec3, 128>;
var<workgroup> accSide: array<fvec3, 128>;

fn evalArchAndOwnAirGpu(dir: vec3<f32>) -> fvec3 {
  let R = u.cam1.z;
  let halfW = 0.5 * u.cam1.w;
  let eh = u.flags.z;
  let rc = u.flags.w;
  let cCyl = eh * (2.0 - eh);

  let a = dir.x * dir.x + dir.z * dir.z;
  if (R <= 0.0 || a <= 1e-12) {
    return fvec3(0.0);
  }
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (disc < 0.0) {
    return fvec3(0.0);
  }
  let tFar = ((b + sqrt(disc)) / a) * R;
  if (tFar <= 0.15 * R) {
    return fvec3(0.0);
  }

  let uHit = u.cam1.y + dir.y * tFar;
  if (abs(uHit) > halfW) {
    return fvec3(0.0);
  }

  let qx = (tFar / R) * dir.x;
  let qz = (tFar / R) * dir.z - rc;
  let qOk = qx * qx + qz * qz > 1e-12;
  let phi = select(0.0, atan2(qx, select(1.0, -qz, qOk)), qOk);
  let hitSNorm = fract(u.cam1.x + phi * HIFI_INV_TWO_PI);
  let hitUNorm = clamp(uHit / max(halfW, 1.0), -1.0, 1.0);

  let hitLight = lightSampleAtVec4x4(u.light0, u.light1, u.light2, u.light3, hitSNorm, hitUNorm);
  let sL = hitLight.sunDirLocal;
  let hitLit = ff16(hitLight.sunVisible * smoothstep(-0.02, 0.08, sL.z));

  let cosV = max(0.02, qx * dir.x + qz * dir.z);
  let isVacuum = u.flags.y > 0.5;
  let archAirDepth = ff16(select(1.0 - exp(-0.35 / cosV), 0.0, isVacuum));
  let avgAlb = fvec3(0.16, 0.16, 0.13);
  let airLimb = hifiToF16Rgb(u.cam0.xyz) * fvec3(0.25, 0.35, 0.55) * archAirDepth;

  let ndl = ff16(max(0.0, sL.z));
  let directScale = hitLit * (ff16(0.12) + ff16(0.88) * ndl) * (ff16(1.0) - archAirDepth * ff16(0.55)) * ff16(1.15);
  let ambFill = ff16(0.015) * ff16(hitLight.skyLight);
  let totalVis = max(0.02, 0.2 + 0.8 * u.sun.w);
  let baseArch = vec3<f32>(avgAlb * directScale + airLimb * hitLit + fvec3(ambFill));

  return hifiToF16Rgb(baseArch * (u.star.xyz * HIFI_INV_SOLAR) * (max(u.slab1.z, 0.0) * totalVis));
}

@compute @workgroup_size(128)
fn integrateSkyLight(@builtin(local_invocation_index) li: u32) {
  let n: f32 = 128.0;
  let z = 1.0 - (f32(li) + 0.5) / n;
  let r = sqrt(max(1.0 - z * z, 0.0));
  let phi = f32(li) * 2.39996323;
  let dir = vec3<f32>(cos(phi) * r, sin(phi) * r, z);

  let sv = hifiSampleSkyView(skyViewTex, lutSampler, dir);
  let arch = evalArchAndOwnAirGpu(dir);
  let svRgb = hifiToF16Rgb(sv.rgb);
  let svA = hifiToF16Trans(sv.a);
  let radiance = vec3<f32>(svRgb) + f32(svA) * vec3<f32>(arch);

  // Hoist constant `dw * invPi = 2 / n` to `li == 0` so threadgroup lanes stay well above f16
  // subnormals at night and cap each lane at 500.0 so 128-lane sum stays <= 64000 < 65504.
  accUp[li] = hifiToF16CappedRgb(radiance * z, 500.0);
  accSide[li] = hifiToF16CappedRgb(radiance * max(dir.x, 0.0), 500.0);
  workgroupBarrier();

  if (li == 0u) {
    var upSum = vec3<f32>(0.0);
    var sideSum = vec3<f32>(0.0);
    for (var k = 0; k < 128; k++) {
      upSum += vec3<f32>(accUp[k]);
      sideSum += vec3<f32>(accSide[k]);
    }
    let normFactor = 2.0 / n;
    upSum *= normFactor;
    sideSum *= normFactor;
    let sunDir = u.sun.xyz;
    let sunGroundT = hifiSampleTrans(transTex, lutSampler, u, 0.0, sunDir.z);
    let groundNdl = max(0.0, sunDir.z);
    let horizonGlow = smoothstep(-0.12, 0.06, sunDir.z) * clamp(u.sun.w, 0.0, 1.0);
    let starNorm = u.star.xyz * HIFI_INV_SOLAR;
    let sunGround = starNorm * sunGroundT * (groundNdl * horizonGlow);

    let downCol = u.ground.xyz * (sunGround * 0.8 + upSum);
    let sideAll = sideSum + downCol * 0.5;
    let sunCamT = hifiSampleTrans(transTex, lutSampler, u, u.cam0.w, sunDir.z);
    let sunAtCam = starNorm * sunCamT * horizonGlow;

    skyLightOut.up = vec4<f32>(upSum, 1.0);
    skyLightOut.side = vec4<f32>(sideAll, 1.0);
    skyLightOut.down = vec4<f32>(downCol, 1.0);
    skyLightOut.sunAtCam = vec4<f32>(sunAtCam, 1.0);
  }
}
