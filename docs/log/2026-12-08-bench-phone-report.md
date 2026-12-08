# 2026-12-08 bench-phone-report (#380)

Tool: Claude Code, Opus 5.5 (project thread "Check frame rate on Paul's phone").

## What I did

- `/bench/phone/` (page `apps/web/bench/phone/index.html`, code `apps/web/src/bench/phone/`):
  starts the real game on the first ring (small, `/r/amber-hollow?class=small&t=0.5`),
  shows a Start button; the tap asks for fullscreen, a screen wake lock and a landscape
  orientation lock, then runs `runBench` with a 30 s path (walk, look up at the arch, fly
  to 600 m and back down). The result card shows fps, frame interval p50 / p95 / worst,
  share of frames over 20 ms, canvas size and scale, adapter, features, whether GPU pass
  timings exist, the three grants, first frame, errors and a six-character run id.
- The same report goes out as one `bench.phone` obs event (telemetry forced on for this
  page: opening it is asking to send). No device data beyond the adapter's own strings.
- `?phone-report=1` on any ring link redirects to `/bench/phone/?address=<that link>`
  (`apps/web/src/main.ts`).
- `pnpm logs phone-report [run-id]` (local) and `--remote` (admin API `events?name=bench.phone`)
  print the newest or the named report as a Markdown table.

## Files outside the task's `owns`

Small, and needed for the link to exist: `apps/web/vite.config.ts` (second build input),
`apps/web/bench/phone/index.html` (new page), `apps/web/src/main.ts` (the redirect), and
the command's wiring in `tools/logs/src/{args,run,remote,follow}.ts`.

## Decisions taken (reversible, flagged in the PR)

- The game's own panels are off on the phone page (`no-ui-onboarding-and-privacy`, as the
  bench screenshots do): on a phone they cover the screen and the Start button until the
  mobile layout lands (#382). Render and sim work are the same.
- "Over 20 ms" is an estimate. `render.interval` arrives as 5 s histogram windows with
  p50/p95/p99/max, not buckets, so the share is interpolated between those points per
  window. Exact numbers would need the obs hist to send bucket counts (a core change).
- Intervals over 1 s are dropped by `FrameIntervalMeter` (pauses, not frames), so a
  device drawing under 1 fps shows a good median from its few quick frames. The report
  also gives frames / seconds measured ("overall fps") and judges by the lower of the two.

## Measured (desktop Chromium, Pixel 7 emulation 915x412 landscape, SwiftShader)

Local `pnpm dev`, Playwright tapping Start, then `pnpm -s logs phone-report`:

| | |
|---|---|
| fps | 60 at the median, 0.2 overall (7 frames in 35.3 s) |
| frame interval | p50 16.7 ms, p95 16.7 ms, worst 16.7 ms |
| canvas | 1830x824 px (css 915x412, scale 2, screen dpr 2.625) |
| adapter | google · swiftshader |
| grants | fullscreen granted, wake lock denied, orientation lock granted |

SwiftShader is a CPU rasteriser, so the overall number is the meaningful one here; this
run is the reason the overall fps exists. A real phone is the point of the page.

## Link for Paul

https://arcward.app/bench/phone/ (once merged and deployed).

## Left over

- The preview-URL run and `pnpm logs --remote phone-report` need an Access service token,
  which this session does not have; checked locally against the dev collector instead.
