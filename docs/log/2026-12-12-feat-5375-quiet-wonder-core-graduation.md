# Wave 32 Final Critical Path: Quiet Wonder & M3/M4 Core Graduation (`web-quiet-wonder-core-graduation`, Refs #5375, Refs #4853)

- **Date:** 2026-12-12
- **Branch:** `antigravity/feat-5375-quiet-wonder-core-graduation`
- **Decisions:** `2026-12-12-quiet-wonder-discovery-loop`, `2026-12-12-minimal-default-hud`, `2026-12-12-deep-sweep-serene-core-and-pruning`

## What changed

1. **Core/Living-Ring Pass Graduation (`apps/web/src/flags/*.ts`):**
   - Added [`apps/web/src/flags/hero-landmarks.ts`](apps/web/src/flags/hero-landmarks.ts) (`hero-landmarks`, `defaults: { group: 'living-ring', order: 10 }`) to graduate Builder monoliths, transit portals & dusk trailhead beacons onto default bare `/`.
   - Added [`apps/web/src/flags/habitat-lights.ts`](apps/web/src/flags/habitat-lights.ts) (`habitat-lights`, `defaults: { group: 'living-ring', order: 11 }`) to graduate nocturnal horizon settlements and ridgeway lights (`0` GPU draw calls in daylight `sunVis > 0.35`, skipped cleanly on `lowStart`, toggleable via `?flags=no-habitat-lights`).
   - Graduated [`apps/web/src/flags/web-season-look.ts`](apps/web/src/flags/web-season-look.ts) (`season-look`, `defaults: { group: 'living-ring', order: 12 }`) alongside `living-ring` high defaults with `lowStart` skip and `?flags=no-season-look`.
   - Graduated [`apps/web/src/flags/web-vista-hunts.ts`](apps/web/src/flags/web-vista-hunts.ts) and [`apps/web/src/flags/web-first-lap.ts`](apps/web/src/flags/web-first-lap.ts) with `defaultEnabled: true` behind idle-yielded lazy boot (`mountLazyFlag`) and bare-`/` initial tucking (`initialVisible: explicit`), keeping standalone triggers visible on explicit `?flags=vista-hunts` / `?flags=first-lap`.
   - Added Flag Hub metadata to [`apps/web/src/flags/web-arch-telescope.ts`](apps/web/src/flags/web-arch-telescope.ts) while keeping `?flags=arch-telescope` opt-in.

2. **Tucked Bare-`/` Discovery & Goals + `first-light:next` (`apps/web/src/tool-dock/discovery-goals.ts`, `vista-hunts/`, `first-lap/`):**
   - Added `initialVisible: false` support, close/re-tuck controls, `arcward:open-vista-hunts` / `arcward:open-first-lap` handlers, and complete Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`) in `vista-hunts/ui.ts`, `vista-hunts/boot.ts`, `first-lap/ui.ts`, and `first-lap/boot.ts`.
   - Added [`apps/web/src/tool-dock/discovery-goals.ts`](apps/web/src/tool-dock/discovery-goals.ts) grouping `vista-hunts`, `first-lap`, and zero-reload `waypoints` inside one collapsed-by-default `<details class="aw-tooldock-discovery">` section in `Tools` (`/`), surfacing opt-in `arch-telescope` in `Explore`, and mounting one quiet 1-line dismissible continuation banner (`.aw-fl-next`) only after `first-light:next` fires.

3. **Docs & Default Flags Bookkeeping:**
   - Regenerated `README.md` via `pnpm --filter @arcward/web flags:doc` (`281 flags, 84 on by default`; `DOCKED_TOOLS_DEFAULT_FLAGS` remains `['a11y-settings']`).

## Verification

- **Off-GPU check (`c1b69a327`):** `pnpm check --strict --browser=none` passed (`21/21` repo checks, `375/375` Node test files / `2305/2305` tests, `bundle-budget: passed`, `pnpm --filter @arcward/web flags:doc` `281 flags, 84 on by default`). Final uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` receipt on the latest committed head is recorded in the `PR #5522` comment.
- **Targeted Web & Render WebGPU Browser Tests (`apple` / `metal-3`):**
  - `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/minimal-hud.browser.test.ts` -> `5/5` passed (`3838 ms`).
  - `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/vista-hunts/ui.browser.test.ts` -> `3/3` passed (`24 ms`).
  - `pnpm --filter @arcward/render exec vitest run src/hero-landmarks/pass.browser.test.ts src/habitat-lights/pass.browser.test.ts` -> `2/2` files, `7/7` tests passed (`1.53 s`):
    - `[habitat-lights] gpu.habitat-lights 1080p high (f16=true, sw=false, drawn=209, calls=1): p50=0.0395 ms p95=0.0423 ms (n=16)` (`0` draws verified in daylight `sunVis > 0.35`).
    - `[hero-landmarks] gpu.hero-landmarks 1080p high (f16=true, sw=false, drawn=17, calls=3): p50=0.0600 ms p95=0.0610 ms (n=16)`.
    - Combined isolated pass cost: `0.0995 ms` p50 (`<= 0.15 ms`).
- **Whole-Page Apple Metal 3 Hardware A/B Benchmark (`caa250e40cd5`):**
  - Chrome `159.0.8154.6` headless with `requireHardwareGpu: true`, adapter `apple` / `metal-3`, `timestamps: true`, `isSoftwareAdapter: false`, `0` errors across all `13` scenes (`-on` = default serene core; `-off` = `?flags=no-hero-landmarks,no-habitat-lights,no-season-look`):

| Scene | Quality | Settled Size | `firstFrameMs` | `renderFrame` p50 / p95 (ms) | `gpuSum` p50 / p95 (ms) | `gpu.hero-landmarks` p50 / p95 (ms) | `gpu.habitat-lights` p50 / p95 (ms) | Errors |
| --- | --- | --- | ---: | --- | --- | --- | --- | ---: |
| `1080p-day-on` | `high` | `1920x1080` | `185.465` | `1.469 / 4.26` | `8.776 / 15.051` | `1.601 / 2.45` | `0 / 0` | `0` |
| `1080p-day-off` | `high` | `1920x1080` | `152.415` | `1.468 / 4.825` | `7.77 / 11.988` | `null` | `null` | `0` |
| `1080p-dusk-on` | `high` | `1920x1080` | `165.38` | `1.497 / 4.313` | `8.31 / 12.03` | `0.887 / 1.462` | `0.028 / 0.054` | `0` |
| `1080p-dusk-off` | `high` | `1920x1080` | `140.73` | `1.26 / 4.268` | `8.375 / 11.955` | `null` | `null` | `0` |
| `1080p-night-on` | `high` | `1920x1080` | `166.595` | `1.341 / 4.384` | `9.575 / 14.212` | `1.231 / 1.755` | `0.028 / 0.053` | `0` |
| `1080p-night-off` | `high` | `1920x1080` | `166.15` | `1.227 / 3.8` | `6.544 / 8.535` | `null` | `null` | `0` |
| `1440p-day-on` | `high` | `2560x1440` | `156.44` | `1.421 / 4.585` | `11.241 / 14.139` | `2.271 / 3.01` | `0 / 0` | `0` |
| `1440p-day-off` | `high` | `2560x1440` | `161.515` | `1.451 / 4.547` | `7.324 / 10.768` | `null` | `null` | `0` |
| `1440p-dusk-on` | `high` | `2560x1440` | `142.28` | `1.446 / 4.58` | `10.089 / 14.585` | `1.226 / 2.267` | `0.027 / 0.052` | `0` |
| `1440p-dusk-off` | `high` | `2560x1440` | `156.34` | `1.205 / 3.933` | `9.183 / 12.637` | `null` | `null` | `0` |
| `1440p-night-on` | `high` | `2560x1440` | `144.63` | `1.305 / 4.821` | `7.372 / 8.814` | `0.963 / 1.129` | `0.027 / 0.052` | `0` |
| `1440p-night-off` | `high` | `2560x1440` | `167.11` | `1.307 / 4.016` | `6.892 / 8.289` | `null` | `null` | `0` |
| `1080p-dusk-low` | `low` | `1440x810` | `141.23` | `1.131 / 2.771` | `6.258 / 7.44` | `null` | `null` | `0` |

  - Key observations:
    - Whole-frame `gpuSum` p50 stays `<= 11.241 ms` (`<= 12.0 ms` budget) across all `1080p` and `1440p` day/dusk/night high scenes (`8.31–9.575 ms` at `1080p`, `7.372–11.241 ms` at `1440p`).
    - `habitat-lights` records `0 / 0 ms` (`0` draws) in both `1080p-day-on` and `1440p-day-on` and `0.027–0.028 ms` p50 (`0.052–0.054 ms` p95) at dusk/night.
    - `1080p-dusk-low` (`lowStart` / `?q=low`) skips both `hero-landmarks` and `habitat-lights` cleanly (`null`), with `gpuSum` p50 `6.258 ms`.
    - Note: when `prepassRan === true` in whole-page `high` quality, `HeroLandmarksPass` opens its own standalone color+depth render pass rather than coalescing into `sharedColorPass` (`packages/render/src/hero-landmarks/pass.ts`), measuring `0.887–2.271 ms` p50 (`gpu.hero-landmarks`) inside the full frame vs `0.0600 ms` p50 in the isolated Metal 3 pass test; whole-frame `gpuSum` p50 remains under `12.0 ms`.
