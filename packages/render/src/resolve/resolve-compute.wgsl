// Compute fast path for temporal resolve (order 800), appended after resolve.wgsl by
// pass.ts. Caches each 16x8 output tile's shared input 3x3 + '+' depth footprint in
// workgroup memory so input texel loads, tone/YCoCg conversions, depth dilation, and
// soft bilinear fallback reads share tile data with zero duplicate sceneColor loads.

@group(0) @binding(7) var historyOut: texture_storage_2d<rgba16float, write>;

const WG_SIZE_X: u32 = 16u;
const WG_SIZE_Y: u32 = 8u;
const WG_TILE_STRIDE: i32 = 20;

var<workgroup> wgTile: array<vec4<f32>, 240>;
var<workgroup> wgReproj: mat4x4<f32>;

@compute @workgroup_size(16, 8, 1)
fn csResolve(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid2: vec3<u32>,
  @builtin(local_invocation_index) lid: u32,
  @builtin(workgroup_id) wgid: vec3<u32>,
) {
  let outDim = vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5));
  let outSize = params.outSize.xy;
  let invOutSize = params.outSize.zw;
  let inDim = max(vec2<i32>(textureDimensions(sceneColor)), vec2<i32>(1));
  let inSize = vec2<f32>(inDim);
  let invInSize = 1.0 / inSize;
  let expNow = max(frame.exposure.x, 1e-6);
  let invExp = 1.0 / expNow;
  let expInvKnee = expNow * INV_TONE_KNEE;
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;

  let wgBase = vec2<i32>(i32(wgid.x * WG_SIZE_X), i32(wgid.y * WG_SIZE_Y));
  let maxOut = min(wgBase + vec2<i32>(i32(WG_SIZE_X) - 1, i32(WG_SIZE_Y) - 1), outDim - vec2<i32>(1));
  let minInPos = ((vec2<f32>(wgBase) + 0.5) * invOutSize) * inSize + jitterPx;
  let maxInPos = ((vec2<f32>(maxOut) + 0.5) * invOutSize) * inSize + jitterPx;
  let minCenter = clamp(vec2<i32>(floor(minInPos)), vec2<i32>(0), inDim - vec2<i32>(1));
  let maxCenter = clamp(vec2<i32>(floor(maxInPos)), vec2<i32>(0), inDim - vec2<i32>(1));
  let tileMin = max(minCenter - vec2<i32>(1), vec2<i32>(0));
  let tileMax = min(maxCenter + vec2<i32>(1), inDim - vec2<i32>(1));
  let tileSpan = min(tileMax - tileMin + vec2<i32>(1), vec2<i32>(WG_TILE_STRIDE, 12));

  if (lid == 0u) {
    wgReproj = frame.prevViewProj * frame.invViewProj;
  }

  // Division-free 2D cooperative tile fill using constant row stride WG_TILE_STRIDE (20).
  let tx = i32(lid2.x);
  let ty = i32(lid2.y);
  if (tx < tileSpan.x && ty < tileSpan.y) {
    let p = tileMin + vec2<i32>(tx, ty);
    wgTile[ty * WG_TILE_STRIDE + tx] = vec4<f32>(
      toWorkFast(textureLoad(sceneColor, p, 0).rgb, expNow, expInvKnee),
      textureLoad(sceneDepth, p, 0),
    );
  }
  if (tileSpan.x > 16 && tx + 16 < tileSpan.x && ty < tileSpan.y) {
    let bx = tx + 16;
    let p = tileMin + vec2<i32>(bx, ty);
    wgTile[ty * WG_TILE_STRIDE + bx] = vec4<f32>(
      toWorkFast(textureLoad(sceneColor, p, 0).rgb, expNow, expInvKnee),
      textureLoad(sceneDepth, p, 0),
    );
  }
  if (tileSpan.y > 8 && ty + 8 < tileSpan.y) {
    let by = ty + 8;
    if (tx < tileSpan.x) {
      let p = tileMin + vec2<i32>(tx, by);
      wgTile[by * WG_TILE_STRIDE + tx] = vec4<f32>(
        toWorkFast(textureLoad(sceneColor, p, 0).rgb, expNow, expInvKnee),
        textureLoad(sceneDepth, p, 0),
      );
    }
    if (tileSpan.x > 16 && tx + 16 < tileSpan.x) {
      let bx = tx + 16;
      let p = tileMin + vec2<i32>(bx, by);
      wgTile[by * WG_TILE_STRIDE + bx] = vec4<f32>(
        toWorkFast(textureLoad(sceneColor, p, 0).rgb, expNow, expInvKnee),
        textureLoad(sceneDepth, p, 0),
      );
    }
  }
  workgroupBarrier();

  let outCoord = vec2<i32>(gid.xy);
  if (outCoord.x >= outDim.x || outCoord.y >= outDim.y) {
    return;
  }

  let uv = (vec2<f32>(outCoord) + 0.5) * invOutSize;
  let inPos = uv * inSize + jitterPx;
  let texel = clamp(vec2<i32>(floor(inPos)), vec2<i32>(0), inDim - vec2<i32>(1));

  let maxTileX = max(tileSpan.x - 1, 0);
  let maxTileY = max(tileSpan.y - 1, 0);
  let xm = clamp(max(texel.x - 1, 0) - tileMin.x, 0, maxTileX);
  let xc = clamp(texel.x - tileMin.x, 0, maxTileX);
  let xp = clamp(min(texel.x + 1, inDim.x - 1) - tileMin.x, 0, maxTileX);
  let ym = clamp(max(texel.y - 1, 0) - tileMin.y, 0, maxTileY) * WG_TILE_STRIDE;
  let yc = clamp(texel.y - tileMin.y, 0, maxTileY) * WG_TILE_STRIDE;
  let yp = clamp(min(texel.y + 1, inDim.y - 1) - tileMin.y, 0, maxTileY) * WG_TILE_STRIDE;

  // Fold the 3x3 sequentially to keep live scalar registers minimal.
  let c11 = wgTile[yc + xc];
  let centre = c11.xyz;
  var nearDepth = c11.w;
  var nearTexel = texel;
  var m1 = centre;
  var m2 = centre * centre;
  var lo = centre;
  var hi = centre;

  let c01 = wgTile[yc + xm];
  m1 += c01.xyz; m2 += c01.xyz * c01.xyz; lo = min(lo, c01.xyz); hi = max(hi, c01.xyz);
  if (c01.w > nearDepth) { nearDepth = c01.w; nearTexel = vec2<i32>(max(texel.x - 1, 0), texel.y); }

  let c21 = wgTile[yc + xp];
  m1 += c21.xyz; m2 += c21.xyz * c21.xyz; lo = min(lo, c21.xyz); hi = max(hi, c21.xyz);
  if (c21.w > nearDepth) { nearDepth = c21.w; nearTexel = vec2<i32>(min(texel.x + 1, inDim.x - 1), texel.y); }

  let c10 = wgTile[ym + xc];
  m1 += c10.xyz; m2 += c10.xyz * c10.xyz; lo = min(lo, c10.xyz); hi = max(hi, c10.xyz);
  if (c10.w > nearDepth) { nearDepth = c10.w; nearTexel = vec2<i32>(texel.x, max(texel.y - 1, 0)); }

  let c12 = wgTile[yp + xc];
  m1 += c12.xyz; m2 += c12.xyz * c12.xyz; lo = min(lo, c12.xyz); hi = max(hi, c12.xyz);
  if (c12.w > nearDepth) { nearDepth = c12.w; nearTexel = vec2<i32>(texel.x, min(texel.y + 1, inDim.y - 1)); }

  let c00 = wgTile[ym + xm].xyz;
  m1 += c00; m2 += c00 * c00; lo = min(lo, c00); hi = max(hi, c00);
  let c20 = wgTile[ym + xp].xyz;
  m1 += c20; m2 += c20 * c20; lo = min(lo, c20); hi = max(hi, c20);
  let c02 = wgTile[yp + xm].xyz;
  m1 += c02; m2 += c02 * c02; lo = min(lo, c02); hi = max(hi, c02);
  let c22 = wgTile[yp + xp].xyz;
  m1 += c22; m2 += c22 * c22; lo = min(lo, c22); hi = max(hi, c22);

  let step = resolvePrepare(
    outCoord,
    outSize,
    invOutSize,
    invInSize,
    uv,
    jitterPx,
    inPos,
    texel,
    expNow,
    expInvKnee,
    wgReproj,
    centre,
    m1,
    m2,
    lo,
    hi,
    nearDepth,
    nearTexel,
  );
  var soft = centre;
  if (step.needSoft) {
    let bPos = clamp(inPos - vec2<f32>(0.5), vec2<f32>(0.0), inSize - vec2<f32>(1.0));
    let bFloor = floor(bPos);
    let frac = bPos - bFloor;
    let ix0 = clamp(i32(bFloor.x) - tileMin.x, 0, maxTileX);
    let iy0 = clamp(i32(bFloor.y) - tileMin.y, 0, maxTileY);
    let ix1 = clamp(min(i32(bFloor.x) + 1, inDim.x - 1) - tileMin.x, 0, maxTileX);
    let iy1 = clamp(min(i32(bFloor.y) + 1, inDim.y - 1) - tileMin.y, 0, maxTileY);
    let row0 = iy0 * WG_TILE_STRIDE;
    let row1 = iy1 * WG_TILE_STRIDE;
    let top = mix(wgTile[row0 + ix0].xyz, wgTile[row0 + ix1].xyz, frac.x);
    let bot = mix(wgTile[row1 + ix0].xyz, wgTile[row1 + ix1].xyz, frac.x);
    soft = mix(top, bot, frac.y);
  }
  textureStore(historyOut, outCoord, resolveFinalize(step, centre, soft, invExp));
}

@compute @workgroup_size(16, 8, 1)
fn csUpscale(@builtin(global_invocation_id) gid: vec3<u32>) {
  let outDim = vec2<i32>(i32(params.outSize.x + 0.5), i32(params.outSize.y + 0.5));
  let outCoord = vec2<i32>(gid.xy);
  if (outCoord.x >= outDim.x || outCoord.y >= outDim.y) {
    return;
  }
  let inSize = max(vec2<f32>(textureDimensions(sceneColor)), vec2<f32>(1.0));
  let uv = (vec2<f32>(outCoord) + 0.5) * params.outSize.zw;
  let jitterPx = vec2<f32>(frame.jitter.x, -frame.jitter.y) * 0.5 * inSize;
  let c = textureSampleLevel(sceneColor, linearClamp, uv + jitterPx / inSize, 0.0).rgb;
  textureStore(historyOut, outCoord, vec4<f32>(sane(c), 0.0));
}
