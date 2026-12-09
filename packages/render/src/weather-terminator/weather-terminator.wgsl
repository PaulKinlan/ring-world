// Fullscreen depth-aware Ringworld Shadow-Square Terminator Microclimate pass
// (`?flags=terminator-weather`, docs/tasks/terminator-microclimate.md, #1106).
//
// Renders analytical height-slab dawn mist, grazing specular ground dew glint, and dusk
// cooling-front wind haze via explicit reversed-Z `textureLoad(depthTex, ...)` with zero
// depthStencilAttachment (coalesces into depthless `sharedColorPass` on TBDR GPUs) and
// zero fragment derivatives (`fwidth`/`dpdx`/`dpdy`).
// Prepended with FRAME_UNIFORMS_WGSL and DEPTH_RECONSTRUCT_WGSL in pass.ts.

override TW_HAS_MIST: bool = true;
override TW_HAS_DEW: bool = true;
override TW_HAS_DUSK_WISP: bool = true;

struct TerminatorWeatherUniforms {
  // x: mistDensity [0,1], y: mistHeightM (m), z: dewGlint [0,1], w: gustLevel [0,1]
  metrics: vec4<f32>,
  // x: camHeightM (m), y: wrappedTimeS (s), z: phaseSign (+1 dawn / -1 dusk), w: penumbra [0,1]
  env: vec4<f32>,
  // xyz: HDR mist tint, w: deterministic ring seed in [0,1)
  mistColor: vec4<f32>,
  // xyz: local unit sun direction, w: gust direction sign along +s
  sunAndGust: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> tw: TerminatorWeatherUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

fn twHashFinal(hIn: u32) -> f32 {
  var h = (hIn ^ (hIn >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn twHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  return twHashFinal((ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u));
}

fn twValueNoise2(p: vec2<f32>, salt: u32) -> f32 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = p - f;
  let s = u * u * (3.0 - 2.0 * u);
  let hx0 = bitcast<u32>(i.x) * 374761393u;
  let hx1 = bitcast<u32>(i.x + 1) * 374761393u;
  let saltMul = salt * 2246822519u;
  let hy0 = (bitcast<u32>(i.y) * 668265263u) ^ saltMul;
  let hy1 = (bitcast<u32>(i.y + 1) * 668265263u) ^ saltMul;
  var h = vec4<u32>(hx0 ^ hy0, hx1 ^ hy0, hx0 ^ hy1, hx1 ^ hy1);
  h = (h ^ (h >> vec4<u32>(13u))) * 1274126177u;
  h = h ^ (h >> vec4<u32>(16u));
  let n = vec4<f32>(h & vec4<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
  return mix(mix(n.x, n.y, s.x), mix(n.z, n.w, s.x), s.y);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  if (!TW_HAS_MIST && !TW_HAS_DEW) {
    return vec4<f32>(0.0);
  }
  let mistDensity = tw.metrics.x;
  let mistHeightM = max(8.0, tw.metrics.y);
  let dewGlint = tw.metrics.z;
  let gustLevel = tw.metrics.w;
  let hazeScale = max(0.0, frame.artDials.x);
  let mistScale = mistDensity * hazeScale;
  if ((mistScale <= 1e-5 || !TW_HAS_MIST) && (dewGlint <= 0.01 || !TW_HAS_DEW)) {
    return vec4<f32>(0.0);
  }
  if (mistDensity <= 1e-4 && dewGlint <= 1e-4 && gustLevel <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let safeDims = max(dims, vec2<i32>(1));
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), safeDims - vec2<i32>(1));
  let depth = textureLoad(depthTex, coord, 0);

  // Reversed-Z sky pixels have depth == 0: skip cleanly so overhead arch and stars stay crisp.
  if (depth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  let invInternal = 1.0 / vec2<f32>(safeDims);
  let ndc = pixelToNdc(fragPos.xy, invInternal);
  let rel = unprojectReversedZ(ndc, depth, frame.invViewProj);
  let relLenSq = dot(rel, rel);
  if (!(relLenSq > 0.01) || (!TW_HAS_MIST && relLenSq >= 12100.0)) {
    return vec4<f32>(0.0);
  }
  let invDist = inverseSqrt(relLenSq);
  let dist = relLenSq * invDist;
  let rayDir = rel * invDist;

  let camH = tw.env.x;
  let t = tw.env.y;
  let phaseSign = tw.env.z;
  let seedSalt = u32(max(tw.mistColor.w, 0.0) * 65535.0) + 17u;

  // Approximate ground datum beneath the camera so elevated plateaus still collect valley mist.
  let camAgl = max(0.0, frame.originToCamera.w);
  let baseH = max(0.0, camH - camAgl);
  let z0 = max(0.0, camH - baseH);
  let z1 = max(0.0, (camH + rel.z) - baseH);
  let worldXY = frame.originToCamera.xy + rel.xy;

  let sLen2 = dot(tw.sunAndGust.xyz, tw.sunAndGust.xyz);
  let sunDir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    tw.sunAndGust.xyz * inverseSqrt(max(sLen2, 1e-8)),
    sLen2 > 1e-8,
  );

  var mistAlpha: f32 = 0.0;
  var mistRgb = vec3<f32>(0.0);
  if (TW_HAS_MIST) {
    if (mistScale > 1e-5 && dist > 2.0) {
      let drift = vec2<f32>(tw.sunAndGust.w * t * (1.2 + 3.5 * gustLevel), t * 0.35);
      let curl = twValueNoise2((worldXY - drift) * 0.014, seedSalt);

      var duskWispBoost: f32 = 1.0;
      if (TW_HAS_DUSK_WISP) {
        if (phaseSign < 0.0 && gustLevel > 1e-4) {
          let gustStreak = twValueNoise2(
            vec2<f32>((worldXY.x - drift.x * 2.2) * 0.008, worldXY.y * 0.045),
            seedSalt + 97u,
          );
          duskWispBoost = 1.0 + 0.45 * gustLevel * gustStreak;
        }
      }

      let invScaleH = 1.0 / max(10.0, mistHeightM * 0.65);
      let dz = z1 - z0;
      var heightAvg = exp(-0.5 * (z0 + z1) * invScaleH);
      if (abs(dz) > 1e-2) {
        let e0 = exp(-z0 * invScaleH);
        let e1 = exp(-z1 * invScaleH);
        heightAvg = clamp((e0 - e1) / (dz * invScaleH), 0.0, 1.0);
      }

      let nearFade = smoothstep(2.0, 22.0, dist);
      let segDist = min(dist, 2200.0);
      let sigma = (0.0022 + 0.0038 * curl) * mistScale * duskWispBoost;
      let tau = sigma * segDist * heightAvg * nearFade;
      mistAlpha = clamp((1.0 - exp(-tau)) * 0.78, 0.0, 0.78);

      // Forward scattering glow toward low grazing starlight.
      let fwd = max(0.0, dot(rayDir, sunDir));
      let fwd2 = fwd * fwd;
      let forwardPhase = fwd2 * fwd2;
      mistRgb = tw.mistColor.rgb * (0.72 + 0.55 * forwardPhase);
    }
  }

  // Grazing specular dewdrop micro-glint on damp near/mid ground (strongest at dawn).
  var dewRgb = vec3<f32>(0.0);
  if (TW_HAS_DEW) {
    if (dewGlint > 0.01 && dist > 0.5 && dist < 110.0) {
      let cell = vec2<i32>(floor(worldXY * 2.8));
      let sparkleHash = twHash21(cell, seedSalt + 313u);
      if (sparkleHash > 0.92) {
        let viewDir = -rayDir;
        let hRaw = viewDir + sunDir;
        let hLen2 = dot(hRaw, hRaw);
        let halfVec = select(
          vec3<f32>(0.0, 0.0, 1.0),
          hRaw * inverseSqrt(max(hLen2, 1e-8)),
          hLen2 > 1e-8,
        );
        let hz = max(0.0, halfVec.z);
        let hz2 = hz * hz;
        let hz4 = hz2 * hz2;
        let hz8 = hz4 * hz4;
        let grazingSpec = hz8 * hz8 * hz4;
        let sparkle = smoothstep(0.92, 0.995, sparkleHash);
        let dewDistFade = (1.0 - smoothstep(14.0, 110.0, dist)) * smoothstep(0.5, 3.0, dist);
        let dewAltFade = exp(-z1 * (1.0 / 42.0));
        let glintIntensity =
          dewGlint * sparkle * (0.35 + 0.65 * grazingSpec) * dewDistFade * dewAltFade * 1.15;
        dewRgb = (tw.mistColor.rgb * 0.6 + vec3<f32>(0.55, 0.52, 0.48)) * glintIntensity;
      }
    }
  }

  // Premultiplied alpha-over output into rgba16float scene color.
  let outRgb = mistRgb * mistAlpha + dewRgb;
  return vec4<f32>(outRgb, mistAlpha);
}
