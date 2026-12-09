# 2026-12-09 — Add Graceful Non-WebGPU Interactive Ringworld Preview & Acoustic Postcard Mode (`?flags=preview-fallback`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-web-preview-fallback`
- **Scope (`apps/web/src/fallback/**` + `apps/web/src/flags/preview-fallback.ts` + log; zero `core`, `flag-hub`, `app.ts`, or lockfile edits):**
  - `apps/web/src/fallback/horizon.ts` — pure-CPU `buildPreviewData(spec, opts)` sampling the real overhead Ringworld arch (`sampleCoarse`), foreground biome/water horizon silhouette, live `@arcward/light` sky palette, RingSpec summary, nearby landmarks (`featuresNear`), and tailored non-alarmist browser guidance (`buildWebGpuGuidance`).
  - `apps/web/src/fallback/canvas.ts` — Canvas2D panoramic horizon & overhead arch renderer (`renderPreviewHorizon`, deterministic starfield, central star glow, sunlit/shadow-square arch ribbon, layered terrain + water sheen, horizon landmark callouts).
  - `apps/web/src/fallback/acoustic.ts` — zero-worklet Web Audio procedural Acoustic Postcard soundscape (`createPreviewAcousticPlayer`: pink-filtered wind + ring-seeded fifth harmonic drone, peak-limited `<= 0.22`, vacuum-aware).
  - `apps/web/src/fallback/boot.ts` — WCAG 2.2 AA zero-`innerHTML` interactive preview overlay (`mountPreviewFallback`, `attachPreviewFallback`, `shouldAutoFallback`) with drag/arrow-key 360° pan, live time-of-day scrubber, Play/Mute soundscape toggle, Copy Ring Link, and Escape/Close teardown.
  - `apps/web/src/flags/preview-fallback.ts` — lazy `?flags=preview-fallback` flag auto-discovered by Flag Hub.
  - `apps/web/src/fallback/fallback.test.ts` — Node Vitest suite covering horizon/arch model, vacuum sky, Canvas2D draw calls, Web Audio lifecycle, DOM mount/cleanup, and Rule-9 CPU budget.

## Verification

- `biome check apps/web/src/fallback apps/web/src/flags/preview-fallback.ts`: **PASS** (`6` files checked, `0` issues).
- `tsc --noEmit` (`apps/web/tsconfig.json` & `apps/web/tsconfig.node.json`): **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (all `14` repo checks including `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`, `exports`).
- Node Vitest (`apps/web/src/fallback/fallback.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`): **PASS** (`3/3` files, `13/13` tests in `2.98 s`).
  - Rule-9 CPU budget (warm pan/scrub `buildPreviewData` with `WeakMap` `RingContext` + position-keyed `16 km` `featuresNear` caches): **`1.164 ms/frame`** vs `5 ms` real interactive budget (`50 ms` CI 10× guard).
- `pnpm --filter @arcward/web build` (`vite build`): **PASS** (`948` modules transformed in `1.16 s`).
