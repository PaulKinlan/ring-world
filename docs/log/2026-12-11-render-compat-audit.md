# 2026-12-11 render-compat-audit (#4919)

Claude Code (Fable 5.2). Task `docs/tasks/render-compat-audit.md`, idea W10 "Reach more
machines", design `docs/design/50-reach-more-machines.md`. Pull request 5027.

## What was done

- `packages/render/src/device/compat-audit.ts`: `auditCompatibility(opts)`. It gives the
  real `Renderer` a `GPU` whose adapters are requested with
  `featureLevel: 'compatibility'`, runs each enabled pass alone for a few frames and
  returns the validation errors per pass, the frame's own errors, and the device's limits
  against the adapter's. Options: `mode: 'core'` (control), `limits: 'adapter'` (raise the
  limits to see past limit errors), `assumeFlatFixed` (rewrite `@interpolate(flat)` to
  `flat, either` before compiling, to see past that). Nothing in the game imports it.
- `packages/render/src/device/compat-audit.browser.test.ts`: three stand-in passes (clean,
  throwing, a vertex-stage storage buffer). Checks that the device really is a
  compatibility device, that the error lands on the right pass, that the control run is
  clean and that raising the limit removes the error. 3 s.
- `docs/perf/2026-12-compat-audit.md`: the report. Linked from design 50, whose status
  line now says what was found.
- `docs/questions/2026-12-11-compat-request-default-on.md`: the choice the
  `web-compat-request` task asked to be put (carded to Paul in the thread).

## Result

81 of 88 default-on passes fail on a compatibility device today; 0 of 88 fail on a full
device. Three restrictions cause all of it: storage buffers in the vertex stage (43
passes), `@interpolate(flat)` (23), `textureLoad` on depth textures (37); `reflections`
hits two more. With the first two dealt with, 50 of 88 are clean. Recommendation: worth
building (about 2 S and 2 M tasks), but decide after a week of `web.gpu.compat` data.
Compatibility mode is Android-first in Chrome today and not on Linux, so it would not have
rescued the first playtester's laptop.

## How it was run

Headless Chromium 158.0.8127.88 from this container, software rendering, against
`pnpm dev`, importing the harness through Vite's `/@fs/` path from a Playwright script
(the script is in the report, "To repeat the full run"). Seven runs of about 14 s each:
SwiftShader on Vulkan (a full adapter, restrictions enforced by the device) and SwiftShader
on OpenGL ES (`--use-webgpu-adapter=opengles`, a compatibility-only adapter), default and
adapter limits, with and without the flat what-if, plus the control. The 92 render flags
were read from the bare page's own `init` message to its render worker.

## Departures from the task file, and limits

- "The harness test runs in `pnpm check` only when `packages/render/src/device` changes":
  `pnpm check` selects browser tests by package, not by folder, so the test runs whenever
  `packages/render` changes. It takes 3 s. The full 88-pass audit is not in the test.
- "Estimate frame cost on the laptop reference": no real GPU here. The report sums the
  laptop budgets of design 34 for the cut-down list (6.7 ms, 4.8 ms for the shorter list)
  and labels the step from there to a compatibility-only machine as a guess.
- The audit sees set-up errors fully and draw-time errors only partly (no worldgen pool,
  no sim), and an invalid pipeline hides whatever would fail after it. Said in the report.
- Outside `owns`: one status line and one bullet in design 50 (the definition of done asks
  for the link), and the question file.

## Checked

- The harness test passes (3 tests, Chromium 158, software WebGPU).
- Control run: 0 errors in 88 passes, in both `high` and `low`.
- `pnpm check` did not pass as a whole, twice (7d66bba, d0de573): each time a different
  handful of `@arcward/render` browser tests failed on wall-clock limits under parallel
  software rendering (17 tests, then 15), in passes this work does not touch. All 24 files
  pass when run one at a time. Reported as #5060. Everything else in the check passed.
  Merging waits for Paul's choice.
