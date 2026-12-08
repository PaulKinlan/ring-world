# 2026-12-08 mobile-quality-tier (#379)

Tool: Claude Code (Opus 5.5), project thread "Pick lighter graphics on phones".

## What I did

- `apps/web/src/quality.ts`: `startQuality(search, { coarsePointer }, override)`: override,
  then `?q=`, then coarse pointer starts at `low`, else `high` as before. Table test in
  `quality.test.ts`.
- `apps/web/src/mobile/quality/governor.ts`: `createResolutionGovernor`, pure, injected
  clock. Scale 0.5 to the DPR cap in 0.1 steps, at most one step a second. Tests on traces:
  steady 60, steady 30, a 2 s spike (60 Hz and 120 Hz screens), a thermal slide, a GPU-bound
  frame that settles on the highest scale holding 60 fps, the real 5 s windows, ceiling
  changes.
- `apps/web/src/mobile/quality/unsupported.ts`: full-screen message for no WebGPU, no
  adapter, or a lost device. Names Chrome 121+ on Android 12+ (or Chrome 113+ on a
  computer; says "update Chrome" with the version when the user agent is older), shows the
  opened link with a Copy button. Plain DOM, no innerHTML.
- `apps/web/src/mobile/quality/tier.ts` + `src/flags/mobile-quality-tier.ts`: wiring. obs
  events `quality.start`, `quality.scale`, `quality.refresh`, `quality.unsupported`.
  `?scale=fixed` keeps the governor off.
- Outside `owns`, one line each: the flag added to `SKELETON_DEFAULT_FLAGS`
  (`src/skeleton/wire.ts`), and `no-mobile-quality-tier` added to the skeleton test's
  PLUMBING list, whose flag list check must stay exact.
- Departures from the task text, and why: proposed decision
  `docs/decisions/2026-12-08-mobile-quality-governor-details.md`.

## Checks

- `apps/web` tests: 101 + 36 (copy config) pass, including 32 new or changed in
  `src/mobile/quality` and `quality.test.ts`. `tsc` and biome clean.
- Emulation (local `pnpm dev`, Playwright Chromium, Pixel 7 profile at 915x412 landscape,
  DPR 2.625, SwiftShader WebGPU):
  - `quality.start {quality: low, reason: coarse-pointer, dpr: 2.625}`; first frame at 2.5 s.
  - `quality.refresh {ms: 16.66}`.
  - Scale trace with 4x CPU throttle, before the first-window fix: one step 1.5 -> 1.4 at
    9.9 s, from the boot window (p95 227 ms). That is why the first window is now ignored.
    After it, SwiftShader in this container presents only 1 to 3 frames per 5 s window, so
    every window counts as a pause and the scale holds: there is no useful scale trace from
    software rendering. Real-phone traces come from `bench-phone-report` (#380).
  - Desktop profile (fine pointer, DPR 1): no `quality.start`, quality `high`, unchanged.
  - Pixel 7 with `navigator.gpu` removed: the message shows full screen,
    `docs/log/gpu/2026-12-08-mobile-quality-tier/no-webgpu-pixel7.png`.
- Bench scenes are desktop pages without the flag, so their numbers are unchanged;
  `?scale=fixed` is there for phone benches.

## Left for later

- A real phone check of the governor (#380).
- Faster `render.interval` reports from the render worker, if 5 s reaction is too slow.
