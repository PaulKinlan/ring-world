# 2026-12-08 render-core (issue #24)

Tool: Claude Code, model Claude Opus 5.5. Branch `claude/render-core-24`, PR #95.

## What was done

- `packages/render/src/device/`: adapter (high-performance) and device with
  `timestamp-query` when present; adapter facts and key limits recorded as the obs `gpu`
  event; `watchDevice`. `GpuTimer`: GPU time per pass from timestamp markers (an empty
  compute pass before each pass and after the last), read back through a ring of three
  mappable buffers, into `obs.hist('gpu.<pass>')` and `gpu.frame`.
- `src/frame/`: `Renderer` (targets `rgba16float` + `depth32float` reversed Z, cleared
  each frame; passes sorted by `order`; ACES-like tone map with exposure from
  `time.w`, sRGB-encoded when the canvas format is not `-srgb`; post-tone-map hooks for
  the 3 Hz flash limit; device-loss recovery up to 3 times then `fatal`); camera
  matrices (camera-relative, infinite reversed Z); view interpolation between sim ticks
  and look prediction from the input snapshot (T3); floating origin rebased beyond 1 km;
  frame uniforms; pass discovery with `import.meta.glob('../*/pass.ts')`; drawing to a
  texture when there is no canvas. CPU time per phase in `render.read`,
  `render.uniforms`, `render.encode`, `render.submit`, `render.frame`.
- `src/debug/pass.ts`: ray-cast grid on the datum (1, 10, 100 m lines, red centre line
  u = 0, green seam s = 0) behind `?flags=debug-grid`; writes depth. `debugRing()` for
  workbenches.
- `src/worker.ts`: `startRenderWorker(scope)` for `init`, `resize`, `setRing`,
  `setQuality`, input `snapshot` copies; posts `ready`, `firstFrame`, `fatal`.
- Workbench `workbench/core.html` (+ `core.ts`, `core.worker.ts`): fake sim at 60 Hz,
  mouse look through pointer lock, stats panel from the obs histograms.
- `tools/bench/gpu-checks/render-core.ts`: the real-GPU check (frame rate and histograms
  at 1080p, device loss three times, optional allocation sampling).
- Proposed decision `docs/decisions/2026-12-08-render-pass-conventions.md`; "Writing a
  pass" in `packages/render/AGENTS.md`; how to run the GPU check in the task file.

Files outside the task's `owns`, all inside the render package or its tools:
`packages/render/vitest.config.ts` (the package had none), `src/frame/*.test.ts`,
`workbench/core.ts` and `core.worker.ts` (beside `core.html`), `AGENTS.md`.

## Step 1: does WebGPU work in headless Chromium on CI?

Yes for rendering, no for presenting to a canvas.

- Here (no GPU, Playwright Chromium 1243): with testkit's flags the device is lost
  ("A valid external Instance reference no longer exists") the first time a frame is
  presented to a canvas; rendering to textures works. Adding `--use-angle=vulkan` fixes
  it here (table in PR #104, a separate testkit PR).
- GitHub's runner (Chromium from `playwright install`): presenting fails even with
  `--use-angle=vulkan --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader`.
  Rendering into textures works, and the golden image matches pixel for pixel
  (0 of 9,216 differ) in CI as it does here.
- So: the renderer can draw into a texture instead of a canvas; the CI tests do that
  (one frame of the debug grid compared with `src/frame/__golden__/debug-grid-128x72.json`,
  the floating-origin test, device loss, CPU time). The worker test, which needs a
  canvas, checks first and skips where presenting fails (it runs locally).
- Refresh the golden image by deleting the JSON file and running the tests; the test
  writes a new one.

## Measurements (software WebGPU: SwiftShader, so not performance figures)

From `node tools/bench/gpu-checks/render-core.ts --headless --heap`:

| What | Result |
| --- | --- |
| Frame rate at 1920 x 1080, debug grid | 6.4 fps (SwiftShader) |
| `render.frame` (CPU) p50 / p95 | 0.22 / 0.35 ms |
| `gpu.debug`, `gpu.tonemap` p50 | 62 / 36 ms (SwiftShader) |
| Allocations in the render worker, 600 frames after 1,500 warm-up frames (sampling heap profiler, 32 B interval, collected garbage included) | about 600 bytes per frame: 316 in `Renderer.frame`, which are the WebGPU objects each frame must create (command encoder, output texture and view, command buffer); 54 in core's `readView` (it passes a closure to `readConsistent`); 83 in GPU timer readback (1 frame in 4 is timed); 37 in `FrameUniformWriter.write`; 34 in the two passes' `beginRenderPass` encoders; the rest under 15 each |
| Device loss in the workbench | recovered 3 times, about 5 s each in SwiftShader |
| CPU per frame in the browser test (128 x 72, 300 frames) | 0.04 ms |

A first run without counting collected garbage, and without warm-up, read 14 bytes per
frame; the review pointed out that sampling then misses short-lived objects. Counted
properly and before warm-up (frame code still interpreted, floats boxed) it was 3.4 KB;
after warm-up 894 bytes, then 595 after reusing the uniform inputs object and timing one
frame in four. What is left is mostly WebGPU's own per-frame objects.

The task's "under 1 ms of render CPU per frame" looks met with room (the budget is about
the CPU side, so SwiftShader's slow GPU does not change it); the 60 fps and GPU numbers
need the real-GPU run.

## Questions and decisions

- Asked the planning thread for two core constants the T3 look prediction needs: look
  radians per pixel and the sim tick rate, and for `tickTimeMs` to be epoch ms (each
  worker's `performance.now()` has its own origin). Contract PR #101 adds
  `LOOK_RAD_PER_PX = 0.0025`, `LOOK_PITCH_LIMIT_RAD`, `SIM_TICK_HZ`, `SIM_TICK_MS`; it
  merged during this task and render now uses them. Interpolation falls back to the time
  a tick was first seen if the stamp is not epoch ms.
- Proposed decision: render pass conventions (above).

## Left for later

- Drop the launch-flag override in
  `packages/render/vitest.config.ts` once PR #104 merges.
- `originToCamera.w` is the height above the datum, not above the ground, until terrain
  can answer height queries.
- Light uniforms: a fixed overhead star until `@arcward/light` has `lightUniforms`; wire
  it through `renderer.uniforms.lightFill`.
- Real-GPU results (label `needs-gpu-check`).
- The 3 Hz flash limiter (follow-up task) goes in a post-tone-map hook.
