// Bilateral depth-aware half-resolution upsample & composite for CavesLightingPass.
// Samples full-res `depthTex` + half-res `halfLitTex` (`rgba16float`), preserves crisp sky/rock
// silhouette edges (`sameSurf` gate + depth similarity), and discards empty dark pixels.

@group(0) @binding(0) var depthTex: texture_depth_2d;
@group(0) @binding(1) var halfLitTex: texture_2d<f32>;
@group(0) @binding(2) var halfLitSamp: sampler;

struct CompVOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> CompVOut {
  var out: CompVOut;
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  return out;
}

@fragment
fn fs(in: CompVOut) -> @location(0) vec4<f32> {
  // Fast 1-tap hardware bilinear upsample for >98% interior smooth / sky pixels;
  // depthTex quad gradient detects silhouette borders cleanly for exact bilateral fallback.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  let hDims = vec2<i32>(textureDimensions(halfLitTex, 0));
  if (dims.x <= 0 || dims.y <= 0 || hDims.x <= 0 || hDims.y <= 0) {
    discard;
  }
  let dimsM1 = dims - vec2<i32>(1);
  let hDimsM1 = hDims - vec2<i32>(1);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dimsM1);
  let dC = textureLoad(depthTex, px, 0);
  let dxD = abs(dpdxFine(dC));
  let dyD = abs(dpdyFine(dC));
  let maxEdgeJump = dC * 0.04;
  let uv = (vec2<f32>(px) * 0.5 + 0.5) / vec2<f32>(hDims);
  let linearSample = textureSampleLevel(halfLitTex, halfLitSamp, uv, 0.0);

  if (dxD <= maxEdgeJump && dyD <= maxEdgeJump) {
    if (linearSample.a <= 1e-4 && dot(linearSample.rgb, linearSample.rgb) <= 1e-8) {
      discard;
    }
    return vec4<f32>(linearSample.rgb, clamp(linearSample.a, 0.0, 0.99));
  }

  let h0 = min(px >> vec2<u32>(1u), hDimsM1);
  let h1 = min(h0 + vec2<i32>(1), hDimsM1);

  let s00 = textureLoad(halfLitTex, h0, 0);
  let s10 = textureLoad(halfLitTex, vec2<i32>(h1.x, h0.y), 0);
  let s01 = textureLoad(halfLitTex, vec2<i32>(h0.x, h1.y), 0);
  let s11 = textureLoad(halfLitTex, h1, 0);

  let maxA = max(max(s00.a, s10.a), max(s01.a, s11.a));
  let maxC = max(
    max(dot(s00.rgb, vec3<f32>(1.0)), dot(s10.rgb, vec3<f32>(1.0))),
    max(dot(s01.rgb, vec3<f32>(1.0)), dot(s11.rgb, vec3<f32>(1.0))),
  );
  if (maxA <= 1e-4 && maxC <= 1e-5) {
    discard;
  }

  let fx = select(0.0, 0.5, (px.x & 1) != 0);
  let fy = select(0.0, 0.5, (px.y & 1) != 0);
  if (fx == 0.0 && fy == 0.0) {
    if (s00.a <= 1e-4 && dot(s00.rgb, s00.rgb) <= 1e-8) {
      discard;
    }
    return s00;
  }

  let isSurfC = dC > 1e-6;
  let invDC = 1.0 / max(dC, 1e-5);
  let p00 = min(h0 * 2, dimsM1);
  let p11 = min(h1 * 2, dimsM1);
  let d00 = textureLoad(depthTex, p00, 0);
  let d10 = textureLoad(depthTex, vec2<i32>(p11.x, p00.y), 0);
  let d01 = textureLoad(depthTex, vec2<i32>(p00.x, p11.y), 0);
  let d11 = textureLoad(depthTex, p11, 0);

  let w00b = (1.0 - fx) * (1.0 - fy);
  let w10b = fx * (1.0 - fy);
  let w01b = (1.0 - fx) * fy;
  let w11b = fx * fy;

  let dVec = vec4<f32>(d00, d10, d01, d11);
  let surfMask = dVec > vec4<f32>(1e-6);
  let sameSurf = select(!surfMask, surfMask, isSurfC);
  let relDiff = abs(dVec - vec4<f32>(dC)) * invDC;
  let dWeights = select(
    vec4<f32>(0.0),
    select(vec4<f32>(1.0), exp2(-relDiff * 48.0), isSurfC),
    sameSurf,
  );
  let w = vec4<f32>(w00b, w10b, w01b, w11b) * dWeights;
  let sumW = w.x + w.y + w.z + w.w;

  var res: vec4<f32>;
  if (sumW > 1e-5) {
    res = (s00 * w.x + s10 * w.y + s01 * w.z + s11 * w.w) / sumW;
  } else {
    res = s00;
  }
  if (res.a <= 1e-4 && dot(res.rgb, res.rgb) <= 1e-8) {
    discard;
  }
  return vec4<f32>(res.rgb, clamp(res.a, 0.0, 0.99));
}
