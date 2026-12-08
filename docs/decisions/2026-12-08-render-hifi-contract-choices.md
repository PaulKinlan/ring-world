# Render contract choices for the M1.5 pipeline

- Status: proposed
- Date: 2026-12-08
- Decided by: Antigravity (Fable 5.2 High), task `contract-render-hifi` (#151, PR #334); for Paul to accept

## Context

`docs/tasks/contract-render-hifi.md` lists what `@arcward/core` must gain for the M1.5
rendering tasks, and `docs/design/34-rendering-pipeline.md` gives the frame, the targets
and the tiers. They leave some details open that every later render task depends on, so
they had to be settled in the contract. Each is recorded here with what was not chosen.

## Decision

1. **Quality levels are `'laptop'` and `'hero'`.** The task and design 34 refer to
   `QualityLevel`, which did not exist in `core`. It is now
   `type QualityLevel = 'laptop' | 'hero'`, and the settings table `QUALITY_TIERS` is
   keyed by it. M1's `Quality` (`'low' | 'high'`, on `FrameContext` and the `setQuality`
   message) is unchanged; `QUALITY_LEVEL_OF` maps `low` to `laptop` and `high` to `hero`.
   Not chosen: renaming `Quality`, which would break M1 code.
2. **The prepass is one shared render pass.** `RenderPass.prepass(ctx, pass)` draws into a
   render pass that the prepass pass (order 150) has already opened, and leaves it open.
   `prepassKind` says which attachments: `'opaque'` (`normalRoughness`, `motion`, depth
   written) or `'waterSurface'` (`waterSurface`, depth tested but not written, so the bed
   stays in the depth buffer for refraction). Not chosen: each pass opening its own
   render pass, as the lit passes do. That is simpler, but every extra render pass loads
   and stores all its attachments, which is expensive on tile-based GPUs (Apple, and most
   integrated ones), and the whole prepass has 0.4 ms.
3. **Motion vectors** are where the pixel is now minus where it was last frame, in uv,
   with jitter removed from both. Last frame's uv is `uv - motion`.
4. **Jitter is inside `viewProj`.** `viewProj` and `invViewProj` include this frame's
   sub-pixel jitter, so M1 passes are anti-aliased without being edited. `jitter` holds
   this frame's and last frame's offsets in NDC so a shader can take them out. It is
   applied as `clip.xy += jitter.xy * clip.w`.
   `prevViewProj` has no jitter, and maps a position relative to *this* frame's camera
   to last frame's clip space (the camera's movement is folded in), because `viewProj`
   is camera-relative and has no translation of its own.
5. **The frame uniform block grows from 304 to 528 bytes.** Every M1 field keeps its
   offset; the eight new fields come after `time`. They are optional in
   `FrameUniformValues`, and `writeFrameUniforms` fills a neutral value for any that are
   left out (no motion, no jitter, both sizes equal to `viewport`, identity cloud shadow
   transform, still air, dials at 1).
6. **Art dials are multipliers.** `hazeScale`, `archBrightness`, `bloom` and `grain` are
   each 1 for the designed look and 0 for off.
7. **A scaled target's size rounds up** (`renderTargetExtent`), never to zero.
8. **Two numbers that the designs do not settle:**
   - The hero tier's cloud history length is 16 frames, the same as the laptop tier.
     Design 34 gives it for laptops only.
   - The hero tier's water GPU budget is 1.2 ms, from the table in 34, which adds up to
     the 12 ms total. Design 35 and the water tasks say 1.5 ms (issue #337).
9. **`waterSurface` is fixed by format only.** Design 34 puts a view depth in this
   `rgba16float` target so that reflections can start from the water. A 16-bit float is
   too coarse for that (about 0.5 m at 1 km) and a depth in metres overflows at 65.5 km.
   The contract therefore fixes the format and says what the target is for, and leaves
   the layout of its channels to the water task. Where reflections get a precise start
   point is an open design question (issue #349); it has to be answered before
   `render-reflections` or `render-water` starts.

## Consequences

- Shaders that include `FRAME_UNIFORMS_WGSL` pick up the larger struct by themselves;
  the buffer is sized from `FRAME_UNIFORMS_BYTES`. `docs/shaders/` is updated to match.
- `render-hifi-integration` opens two prepass render passes (opaque, then water surface)
  and calls each pass's `prepass`. Prepass pipelines must use the formats in
  `RENDER_TARGETS`.
- Passes read their tier with `QUALITY_TIERS[QUALITY_LEVEL_OF[ctx.quality]]`.
- All of this is additive. Until a task consumes one of these, changing it costs only a
  small `contract` pull request.
