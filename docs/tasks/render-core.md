---
id: render-core
title: "Render worker, WebGPU device, frame loop and pass framework"
milestone: M1
wave: 2
package: packages/render
owns:
  - packages/render/src/device/**
  - packages/render/src/frame/**
  - packages/render/src/debug/**
  - packages/render/src/worker.ts
  - packages/render/src/index.ts
  - packages/render/workbench/core.html
  - tools/bench/gpu-checks/render-core.ts
depends_on: [transport, obs-client]
critical_path: true
size: M
design: [04-rendering.md, 08-performance-and-observability.md, 14-threads-and-workers.md]
---

## Goal

Everything a pass needs to draw, in a worker: device, targets, frame loop, uniforms,
pass discovery, GPU timing and error reporting. Sky, terrain and atmosphere are then
built in parallel as passes.

## Consumes

`RenderPass`, `FrameContext`, `frame-uniforms.ts`, `messages.ts`,
`layouts/view-snapshot.ts`, `layouts/input-snapshot.ts` from `core`; `Channel`,
`SnapshotReader` from `transport`; `obs`.

## Produces

- `startRenderWorker(scope)`: handles `init { canvas, quality, flags, ports }`,
  `resize`, `setRing`, `setQuality`.
- Device set-up: request adapter (high-performance), features `timestamp-query` if
  present, limits recorded; `obs.event('gpu', adapterInfo)`; `watchDevice`; on device
  loss, recreate device and re-init passes, at most 3 times per session.
- Targets: `rgba16float` scene colour, `depth32float` with reversed Z; final tone map
  (ACES-like, exposure from uniforms) to the canvas format.
- Frame loop with `requestAnimationFrame` in the worker: read view snapshot (interpolate
  between the last two sim ticks), apply look from the input snapshot (T3), compute
  floating origin (rebase beyond 1 km), write frame uniforms, encode passes sorted by
  `order`, submit. Passes found with `import.meta.glob('../*/pass.ts')`.
- GPU timing per pass via timestamp queries into `obs.hist('gpu.<pass>')`; CPU timing
  per phase into `obs.hist('render.<phase>')`.
- `debug/pass.ts`: a test-pattern pass (grid on the ground plane, axes) behind
  `?flags=debug-grid`, used by every workbench.
- Workbench `core.html`: fake sim writing a moving camera, debug pass, frame stats.

## Steps

1. Check first, and write down in the log: does WebGPU work in headless Chromium on the CI
   runner (SwiftShader / `--enable-unsafe-webgpu`)? If yes, add a browser test that
   renders one frame of the debug pass and reads back a pixel. If not, mark render
   browser tests as local and nightly only.
2. Implement; per-frame code allocates nothing (check with a heap snapshot over 600
   frames in the workbench, note the result).
3. Device-loss test using `device.destroy()`.

## Definition of done

Workbench runs at 60 fps with under 1 ms of render CPU per frame on a laptop; GPU and
CPU histograms arrive in the local collector; device loss recovers.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-core` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Frame time and per-pass GPU time of the debug grid at 1080p; device-loss recovery on a real adapter.

## Out of scope

Sky, terrain, atmosphere passes (own tasks). The renderer-enforced 3 Hz flash limit
from `docs/design/30` (PR 8) is a follow-up task; leave a post-tone-map hook for it. Main-thread fallback for browsers without
WebGPU in workers (not needed: Chrome first).
