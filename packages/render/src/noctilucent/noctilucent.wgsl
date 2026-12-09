// Electric-blue twilight noctilucent mesospheric clouds shader (`?flags=noctilucent`, order 266).
// Hardware early-Z sky-only vertical-band quad at z = 0.0 (reversed-Z sky clear depth) coalescing
// cleanly into sharedColorPass. Zero textures, zero-SFU algebraic gravity waves, zero derivatives.
// The `nhf` / `nhvec2` / `nhvec3` aliases are specialized to `f16` when `shader-f16` is enabled.

alias nhf = f32;
alias nhvec2 = vec2<f32>;
alias nhvec3 = vec3<f32>;

override NLC_ECLIPSE_MODE: bool = false;

struct NoctilucentUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: timeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xy: twilight sun horizontal unit azimuth, z: intensity [0, 1], w: ring seed phase [0, 1)
  twilight: vec4<f32>,
  // x: sunDir.z, y: WCAG-calm max HDR cap (<= 0.32), z: reducedMotion (0 or 1), w: eclipseMode (0 or 1)
  params: vec4<f32>,
};

@group(0) @binding(0) var<uniform> nlc: NoctilucentUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Pre-rotated horizontal coordinates relative to sun azimuth: (dot(raw.xy, sunAz), dot(raw.xy, sunPerp), raw.z)
  @location(0) rawProj: vec3<f32>,
};

const NLC_INV_TWO_PI: f32 = 0.15915494309189535;

// Conservative NDC-Y band bounds covering rd.z in [0.020, 0.742] for draw(6) so ground/zenith
// rows are never rasterized or shaded while preserving exact visual output across any FOV/pitch.
fn computeBandYBounds() -> vec2<f32> {
  if (abs(nlc.camRight.z) > 1e-4 || nlc.camUp.z <= 1e-4) {
    return vec2<f32>(-1.0, 1.0);
  }
  let s = nlc.camForward.z;
  let c = nlc.camUp.z;
  let t = nlc.camForward.w;
  if (t <= 1e-5) {
    return vec2<f32>(-1.0, 1.0);
  }
  let a = nlc.camRight.w * t;

  let pitch = atan2(s, c);
  let deltaLo = 0.020001 - pitch;
  var yMin = -1.0;
  if (deltaLo >= 1.56) {
    return vec2<f32>(2.0, 2.0);
  }
  if (deltaLo > -1.56) {
    yMin = clamp((tan(deltaLo) / t) - 0.004, -1.0, 1.01);
  }

  let k2 = 1.0 + a * a;
  let zHi = 0.742;
  let fBot = (s - c * t) * inverseSqrt(k2 + t * t) - zHi;
  let fTop = (s + c * t) * inverseSqrt(k2 + t * t) - zHi;
  var yMax = 1.0;
  if (fBot > 0.0 && fTop > 0.0) {
    return vec2<f32>(2.0, 2.0);
  }
  if (fTop > 0.0 && fBot <= 0.0) {
    var lo = -t;
    var hi = t;
    for (var i = 0u; i < 8u; i++) {
      let mid = 0.5 * (lo + hi);
      let fm = (s + c * mid) * inverseSqrt(k2 + mid * mid) - zHi;
      if (fm > 0.0) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    yMax = clamp((hi / t) + 0.004, -1.01, 1.0);
  }
  return vec2<f32>(yMin, yMax);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let yb = computeBandYBounds();
  let isEmpty = yb.x >= yb.y;
  let x = select(-1.0, 1.0, vid == 1u || vid == 4u || vid == 5u);
  let y = select(select(yb.x, yb.y, vid == 2u || vid == 3u || vid == 5u), 2.0, isEmpty);
  let tanHalf = nlc.camForward.w;
  let aspect = nlc.camRight.w;
  let rawDir = nlc.camForward.xyz
    + nlc.camRight.xyz * (x * aspect * tanHalf)
    + nlc.camUp.xyz * (y * tanHalf);
  let sunAz = nlc.twilight.xy;
  let sunPerp = vec2<f32>(-sunAz.y, sunAz.x);
  var out: VOut;
  // Exact reversed-Z sky clear depth z = 0.0 for hardware early-Z rejection on foreground pixels.
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.rawProj = vec3<f32>(dot(rawDir.xy, sunAz), dot(rawDir.xy, sunPerp), rawDir.z);
  return out;
}

// Zero-SFU quarter-wave Remez degree-5 sine on normalized turns t = rad / (2*pi) (zero derivatives, zero branches).
fn nlcSinT2F32(t: vec2<f32>) -> vec2<f32> {
  let p = fract(t + 0.5) - 0.5;
  let u = 1.0 - abs(4.0 * abs(p) - 1.0);
  let u2 = u * u;
  let mag = u * (1.5706291 + u2 * (-0.6432292 + u2 * 0.0727068));
  return select(mag, -mag, p < vec2<f32>(0.0));
}

fn nlcSinT3F32(t: vec3<f32>) -> vec3<f32> {
  let p = fract(t + 0.5) - 0.5;
  let u = 1.0 - abs(4.0 * abs(p) - 1.0);
  let u2 = u * u;
  let mag = u * (1.5706291 + u2 * (-0.6432292 + u2 * 0.0727068));
  return select(mag, -mag, p < vec3<f32>(0.0));
}

fn nlcSinT1H(t: f32) -> nhf {
  let p = nhf(fract(t + 0.5) - 0.5);
  let u = nhf(1.0) - abs(nhf(4.0) * abs(p) - nhf(1.0));
  let u2 = u * u;
  let mag = u * (nhf(1.5706291) + u2 * (nhf(-0.6432292) + u2 * nhf(0.0727068)));
  return select(mag, -mag, p < nhf(0.0));
}

fn nlcSinT3H(t: vec3<f32>) -> nhvec3 {
  let p = nhvec3(fract(t + 0.5) - 0.5);
  let u = nhvec3(1.0) - abs(nhvec3(4.0) * abs(p) - nhvec3(1.0));
  let u2 = u * u;
  let mag = u * (nhvec3(1.5706291) + u2 * (nhvec3(-0.6432292) + u2 * nhvec3(0.0727068)));
  return select(mag, -mag, p < nhvec3(0.0));
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let rp = in.rawProj;
  let xyLen2 = dot(rp.xy, rp.xy);
  let len2 = xyLen2 + rp.z * rp.z;
  if (len2 <= 1e-8) {
    return vec4<f32>(0.0);
  }
  let invLen = inverseSqrt(len2);
  let rdz = rp.z * invLen;

  // Noctilucent clouds inhabit the ~82 km mesosphere, framing the low-to-mid upper twilight sky.
  // lowFade == 0 for rdz <= 0.023125 (smoothstep <= 0.002) and highFade <= 0.002 for rdz >= 0.731145.
  if (rdz <= 0.023125 || rdz >= 0.731145) {
    return vec4<f32>(0.0);
  }

  // Project onto an ~82 km curved mesospheric dome oriented along twilight wind shear.
  let domeScale = invLen / (rdz + 0.16);
  let alongSun = rp.x * domeScale;
  let crossSun = rp.y * domeScale;
  let seedTurn = nlc.twilight.w;
  let drift = nlc.camUp.w * 0.014;
  let driftTurn = drift * NLC_INV_TWO_PI;

  // Shear-warped dome coordinates (keep warp & macro veil in f32 to avoid smoothstep(0.32) edge cliffs).
  let wTrig = nlcSinT2F32(vec2<f32>(
    crossSun * 0.08753522 + alongSun * 0.05570423 + seedTurn,
    crossSun * 0.18302819 - alongSun * 0.09867607 - driftTurn * 0.7 + 0.25,
  ));
  let warp = wTrig.x * 0.45 + wTrig.y * 0.22;
  let qx = alongSun * 1.95 + warp + drift;
  let qy = crossSun * 0.52 - drift * 0.35;

  // 1. Broad silvery mesospheric veil (macro envelope gating where wave bands appear).
  let vTrig = nlcSinT3F32(vec3<f32>(
    qx * 0.13528170 + seedTurn,
    qy * 0.10886200 - seedTurn * 0.45 + 0.25,
    qx * 0.19345283 - qy * 0.13758945 + seedTurn * 0.63,
  ));
  let veil = 0.5 + 0.30 * (vTrig.x * vTrig.y) + 0.20 * vTrig.z;
  if (veil <= 0.336987) {
    return vec4<f32>(0.0);
  }
  let veilMask = nhf(smoothstep(0.32, 0.78, veil));

  // 2. Parallel gravity-wave bands & 3. Intersecting herringbone cross-ripples (f16 when supported).
  let bandModTurn = f32(nlcSinT1H(qy * 0.27056340 + seedTurn * 0.7)) * 0.18302819;
  let brTrig = nlcSinT3H(vec3<f32>(
    qx * 0.45359159 + bandModTurn - driftTurn * 1.1,
    qx * 0.89126768 + qy * 0.60478878 + warp * 0.25464791 + driftTurn * 1.4,
    qx * 0.77985922 - qy * 0.70028175 - warp * 0.19098593 - driftTurn * 0.9,
  ));
  let brHalf = nhvec3(0.5) + nhvec3(0.5) * brTrig;
  let brSq = brHalf * brHalf;
  let bands = brSq.x * (nhf(0.72) + nhf(0.28) * nhf(veil));
  let ripples = brSq.y * nhf(0.55) + brSq.z * nhf(0.45);
  let filament = veilMask * (nhf(0.34) + nhf(0.44) * bands + nhf(0.28) * ripples);

  // Compute elevation/azimuth envelopes only for surviving cloud fragments.
  let rdzH = nhf(rdz);
  let elevEnv = smoothstep(nhf(0.02), nhf(0.14), rdzH) * (nhf(1.0) - smoothstep(nhf(0.40), nhf(0.74), rdzH));
  let azAlign = select(nhf(1.0), nhf(rp.x * inverseSqrt(max(xyLen2, 1e-8))), xyLen2 > 1e-6);
  var azEnv: nhf;
  if (NLC_ECLIPSE_MODE) {
    azEnv = nhf(0.78) + nhf(0.22) * azAlign;
  } else {
    azEnv = nhf(0.28) + nhf(0.72) * smoothstep(nhf(-0.35), nhf(0.85), azAlign);
  }

  // Signature electric-cyan -> silver-blue noctilucent spectrum (B > G > R).
  let coreHighlight = smoothstep(nhf(0.52), nhf(0.95), filament);
  let energy = select(nhf(0.0), nhf(nlc.twilight.z * 0.42) * elevEnv * azEnv * filament, filament > nhf(0.005));
  let cap = nhf(nlc.params.y);
  let rgb = min(
    nhvec3(nhf(0.24) + nhf(0.3744) * coreHighlight, nhf(0.64) + nhf(0.2028) * coreHighlight, nhf(1.0)) * energy,
    nhvec3(cap),
  );
  return vec4<f32>(vec3<f32>(rgb), 0.0);
}
