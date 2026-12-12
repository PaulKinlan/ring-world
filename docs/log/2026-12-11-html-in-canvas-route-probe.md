# 2026-12-11 HTML-in-canvas route probe (W4, #4897)

Claude Code (Opus 5.5), thread "Build screens in the world".

## What I did

- Was asked to take #4897 `ui-world-screen-surface`. It was already claimed by
  `[antigravity gemini-pro]` (21:42 UTC) with draft PR 5134 active, so I did not build the
  host. I did the part of the task that is a finding: which route the current API supports
  from an element to the render worker's device, and its cost.
- Read the WICG explainer and Chrome's origin trial changes post; wrote standalone probes in
  `demos/html-in-canvas-route/` and ran them in Chrome for Testing 158.0.8127.88 (headless,
  SwiftShader).

## What I learned

- Full write-up and table: `demos/html-in-canvas-route/README.md`.
- Supported route: a dedicated host canvas transferred to the render worker; main thread
  `captureElementImage` in `onpaint` and posts the `ElementImage`; the worker calls
  `drawElementImageToTexture`. An `ElementImage` only draws in the context of the canvas it
  came from, so a canvas the main thread keeps does not work in the worker.
- On the main thread, the containing canvas must have a rendering context
  ("containing canvas does not have a rendering context" otherwise); an unconfigured
  `getContext('webgpu')` is enough.
- Origin trial runs through Chrome 160 (design 44 says 154; the design should be corrected
  by its owner).
- Cost on SwiftShader: main capture + post 0.1 ms; worker call 0.4 ms median (software).
- Headless SwiftShader in this container loses the device on any external image import
  while the device also presents (HTML or not), so the route was not checked while
  rendering. Needs one real-GPU run: `HEADED=1 node run.cjs 3-worker-webgpu-host-canvas "" "?mode=two"`.

## Left unfinished

- Real-GPU timing and the presenting check (Paul's machine, or the agent on PR 5134, which
  reports Chrome 159 to 161 on a GPU machine).
- #4898 onwards not started, as asked.
