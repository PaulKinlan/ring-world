# 08. Temporal resolve (`order = 800`)

Temporal anti-aliasing with upscaling: `packages/render/src/resolve/` (task `render-taa`,
#157). Design: [34. Rendering pipeline](../design/34-rendering-pipeline.md), "Image
stability and the camera". Choices: decision `2026-12-08-temporal-resolve-choices`.

| File | What |
| --- | --- |
| `resolve/pass.ts` | `ResolvePass` (order 800, `?flags=taa`), `frameHooks`, `MOTION_CLEAR_VALUE` |
| `resolve/resolve.wgsl` | `vs`, `fsResolve` (anti-aliasing), `fsUpscale` (`taa: false`) |
| `resolve/jitter.ts` | Halton (2, 3), 16 phases, zero-sum; `applyJitter` |
| `resolve/dynres.ts` | `DynamicResolution` |
| `resolve/reproject.ts` | TypeScript mirrors of the shader's maths, for tests |
| `resolve/test-scene.ts`, `harness.ts`, `workbench.ts` | High-contrast test scene and the workbench (`workbench/resolve.html`) |

## Reads and writes

| | Source | Notes |
| --- | --- | --- |
| Scene colour | `ctx.colorView`, `rgba16float`, internal size | `textureLoad` for the 3x3, one bilinear sample |
| Depth | `ctx.depthView`, `depth32float`, reversed Z | Nearest surface of the 3x3 |
| Motion | `ctx.targets.views.motion`, `rg16float` | uv now minus uv last frame, no jitter. `|x| >= 1.5` (cleared to `(2, 2)`) means unwritten: reproject from depth |
| History (read) | `ctx.targets.views.history`, `rgba16float`, output size | 5 bilinear taps |
| **Output** | `ctx.targets.historyWrite`, `rgba16float`, output size | rgb: resolved linear HDR. **a: accumulated history weight 0..1, not coverage** |
| Frame uniforms | `invViewProj`, `prevViewProj`, `jitter.xy`, `exposure.x` | group 0, binding 0 |

With no `ctx.targets` the pass does nothing. One render pass, one draw of 3 vertices, no
depth attachment, `loadOp: 'clear'` (every pixel is written, so nothing is loaded).

## Bind group 0

| Binding | Type | What |
| --- | --- | --- |
| 0 | uniform | `FrameUniforms` (core) |
| 1 | uniform, 48 B | `ResolveParams` (below) |
| 2 | `texture_2d<f32>` | scene colour |
| 3 | `texture_depth_2d` | depth |
| 4 | `texture_2d<f32>` | motion (a 1x1 "unwritten" texture when there is none) |
| 5 | `texture_2d<f32>` | history (a 1x1 empty texture when there is none) |
| 6 | filtering sampler | linear, clamp to edge |

Two bind groups are kept, one per history texture; steady state creates none.

```wgsl
struct ResolveParams {
  tune: vec4<f32>,    // sharpness 0..1, history frames (still), clamp sigmas (still), clamp sigmas (moving)
  mode: vec4<f32>,    // 1 = drop history, 1 = no motion target, sample weight falloff, history frames (moving)
  outSize: vec4<f32>, // output width, height, 1/width, 1/height (px)
};
```

## `fsResolve`, per output pixel

1. **Place in the input.** `inPos = uv * inSize + jitterPx`, where
   `jitterPx = (jitter.x, -jitter.y) * 0.5 * inSize`: the jitter is in `viewProj`, so the
   scene point of this output pixel sits `jitterPx` input pixels away from where it
   would without it. Read the 3x3 input texels round the nearest one for colour (into
   mean, variance, min and max in the working space below) and the 5-tap `+` texels for
   depth to find the nearest surface.
2. **Motion** of that surface, at its own texel: the motion target if written, otherwise
   `reprojectFromDepth`: `(prevViewProj * invViewProj) * vec4(ndc + jitter, depth, 1)`
   with `prevViewProj * invViewProj` pre-multiplied once per vertex in `vs`, and no
   divide on the way, so the sky (depth 0, w 0) reprojects as a direction.
3. **History** at `uv - motion`, skipped when reset or off-screen, one direct
   `textureLoad` when motion is under `0.01` output pixels, otherwise cubic convolution
   from 5 bilinear taps. Lobe depth `0.5 + 0.2 * sharpness` (0.5 is Catmull-Rom). Exact
   at texel centres for any sharpness, so a still image is never sharpened or blurred by
   it.
4. **Clamp** the history to `mean ± k sigma` of the 3x3, inside its min and max, in YCoCg.
   `k` goes from the still to the moving value as the pixel's motion goes from 0 to 1 px
   per frame.
5. **Blend.** History weight `W` (stored in alpha as `W / (historyFrames - 1)`), sample
   weight `s = exp(-falloff * d²)` with `d` the distance in output pixels from the
   output pixel centre to the nearest input texel's centre. Result takes
   `s / (W + s)` of the sample; `W` grows by `s` up to its cap, which shrinks from the
   still to the moving history length with motion. A moving pixel takes at least
   `1 / historyFramesMoving` of each frame; what the sample does not cover of that, and
   all of a pixel with no history, comes from the bilinear image.

**Working space.** `toWork(c) = YCoCg(tone(c * exposure))`, with
`tone(c) = c / (1 + max(c) / 8)`: close to linear below display white, levelling off at
8. Clamping and blending happen there; the output is converted back to linear radiance.
Inputs pass through `sane()` (0 to 60000) so a bad texel cannot spread through the
history.

## `fsUpscale` (`taa: false`)

One bilinear sample of scene colour at the output pixel's place; alpha 0, so turning
anti-aliasing on later starts from an empty history.

## Frame hooks (`pass.frameHooks`)

| Hook | Returns |
| --- | --- |
| `jitter(frameIndex, internalW, internalH, qualityLevel, out)` | This frame's jitter in NDC (zero with `taa: false`). The frame loop applies `clip.xy += jitter * clip.w` and writes `frame.jitter` |
| `internalScale(qualityLevel, intervalMs)` | Internal resolution as a fraction of the output, inside the tier's limits; one step of 0.05 per 30 frames at most |
| `gpuSample(ms)` | Feeds dynamic resolution a whole-frame GPU time |

## Portability notes

- `textureSampleLevel` only (no implicit derivatives), so the conditional bilinear
  sample is legal in non-uniform control flow.
- `texture_depth_2d` is read with `textureLoad`; no comparison sampler.
- No `isNan`: WGSL has none and fast-math compilers may drop `x != x`. `sane()` relies on
  `min`/`max` returning the non-NaN operand, which is usual but not guaranteed by WGSL;
  it is a guard, not a proof.
