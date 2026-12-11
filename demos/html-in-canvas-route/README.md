# HTML-in-canvas: the route from an element to the render worker's GPU

**Question.** Screens in the world (design 44, task `ui-world-screen-surface`, #4897) need
an HTML element's picture in a texture on the render worker's `GPUDevice`. Which route does
the current HTML-in-canvas API support, and what does one update of a 512 by 384 screen cost
against the 0.3 ms budget?

**Short answer (2026-12-11, Chrome for Testing 158.0.8127.88, headless, SwiftShader):**
there is one supported route, and it has a catch that shapes the design. It works, but
it could not be measured or checked here with the render worker presenting frames, so
the 0.3 ms verdict waits on a real GPU.

## The current API (Chrome 155 and later)

Checked against the [WICG explainer](https://github.com/WICG/html-in-canvas) and Chrome's
[origin trial changes post](https://developer.chrome.com/blog/html-in-canvas-ot-changes):

- Markup: `<canvas content="drawable">`, children opt in with `drawable` (was the
  `layoutsubtree` attribute before 155).
- `canvas.onpaint` (a `CanvasPaintEvent` with `changedElements`) and `canvas.requestPaint()`.
- `canvas.captureElementImage(element)` returns a transferable `ElementImage`.
- WebGPU: `GPUQueue.drawElementImageToTexture({ source, sourceX?, sourceY?, sourceWidth?,
  sourceHeight? }, { texture, size: { width, height } })`. It was `copyElementImageToTexture`
  until 154 (and took `(element, w, h, { texture })` before 150).
- WebGL: `texElementSubImage2D` (was `texElementImage2D`). 2D: `drawElementImage`.
- Hit testing for 3D: `canvas.updateElementGeometry(element, { canvasTransform })`.
- The origin trial now runs **through Chrome 160** (design 44 said 154). Tokens must be renewed.
- In Chrome for Testing 158 every one of these was present **without** any command-line flag.
  A normal Chrome needs the origin trial token or `chrome://flags/#canvas-draw-element`
  (Blink feature `CanvasDrawElement`); that was not tried here.

## What the probes found

| Probe | Route | Result |
| --- | --- | --- |
| 1 | Main thread: element in a canvas that has a WebGPU context, `drawElementImageToTexture({ source: element })` | Works, pixel correct. Call 0.9 ms median, 1.8 ms p95 (software GPU). |
| 1 | Main captures an `ElementImage` from a canvas it keeps, posts it to a worker, worker draws it | **Fails**: "No context found for ElementImage"; 2D says "The source was captured from a different canvas". |
| 2 | Canvas `transferControlToOffscreen()` to the worker, worker uses a 2D context on it, main posts `ElementImage`s from that canvas | Works, pixel correct, ~0 ms per draw. |
| 3 | A separate small host canvas (`content="drawable"`, invisible) transferred to the render worker; worker calls `getContext('webgpu')` on it (no need to configure); main captures and posts on each `paint`; worker `drawElementImageToTexture` into its own texture | Works, pixel correct, 180 of 180 updates. Worker call 0.4 ms median, 0.5 ms p95; main capture + post 0.1 ms. |
| 3 `?mode=two` | The same, while the same device presents to the main canvas each frame | Device destroyed after the first draw (see the fault below). |
| 4 | Control: no HTML at all, plain OffscreenCanvas 2D + `copyExternalImageToTexture`, while presenting | Device destroyed in the same way. |
| 5 | Main thread version of probe 3 while presenting | Device destroyed in the same way. |

**The supported route** is probe 3: the element lives in its own host canvas, that canvas is
transferred to the render worker and given a context there, the main thread calls
`captureElementImage` from `onpaint` and posts the image (transferred), and the render
worker calls `drawElementImageToTexture` on its device. An `ElementImage` can only be drawn
in the context of the canvas it was captured from, so capturing from a canvas the main
thread keeps does not work. The render worker therefore has to receive one more
OffscreenCanvas (the screen host) next to the one it renders into, which is a change to the
render worker's setup message for `render-world-screens` (#4898).

**The fault.** In this container (headless, SwiftShader), any image import into a device
that also presents to a canvas destroys the device on the first import, with or without
HTML-in-canvas (probe 4 is the control). So the route could not be checked while the game
renders, and the timings above are a software rasteriser's, not a GPU's. Treat them as an
upper bound on the main-thread side (0.1 ms) and as unknown on the worker side.

**Budget verdict.** Not a "no route fits": the main-thread part is about 0.1 ms, and the
worker part is one queue call that a real GPU should do as a GPU copy. It needs one run on a
real GPU to confirm the worker call is under 0.3 ms and that presenting does not lose the
device. That run is `HEADED=1 node run.cjs 3-worker-webgpu-host-canvas "" "?mode=two"`.

## How to run

```
cd demos/html-in-canvas-route
node run.cjs 3-worker-webgpu-host-canvas "" "?mode=noconf"   # headless, SwiftShader
HEADED=1 node run.cjs 3-worker-webgpu-host-canvas "" "?mode=two"   # real GPU, presenting
CHROME=/path/to/chrome HEADED=1 node run.cjs 1-main-and-foreign-worker
```

`?mode=` for probe 3: `two` (main canvas configured and presented every frame),
`confonly` (configured, never presented), `noconf` (not configured), `configure-host`.
Each probe prints `window.R` as JSON: timings are `performance.now()` around the call.
Needs Playwright (`require('playwright')`), which the workspace already has.

Written by Claude Code (Opus 5.5) in the "Build screens in the world" thread.
