# 2026-12-10 — Fix Bare-`/` `.aw-live-presence` HUD Collision with Wider `.aw-p-share` & `.aw-p-compass`

Tool/model: `[antigravity gemini-4-neon]` (swarm worker `contracts`).

## What changed

Resolved the live bare-`/` Chrome Metal 3 visual QA catch (`#5522`) where clicking `Live` on the wider `#3725` `.aw-p-share` bar (`Share | Photo | Live | Saved`) mounted `.aw-live-presence` at `top: 12px; right: 176px`, colliding `135 × 31 px` with `.aw-p-share` on the right and clipping `.aw-p-compass` on the left:

1. **Top-center below-compass anchor & `:has()` yield stack (`apps/web/src/live-presence/boot.ts`):**
   - Moved `.aw-live-presence` to `left: 50%; top: 60px; transform: translateX(-50%); max-width: calc(100vw - 24px);` (below `.aw-p-compass` and permanently clear of the entire top-right `.aw-p-share`, `? Help`, `⚙ Options`, `Tools`, and `.aw-p-perf-hud` stack).
   - Added `:where(body:has(...))` downward yield rules (`108px`, `152px`, `196px`) for `.aw-oneill-pill`, `.aw-first-light`, `.aw-webmcp-pill`, `.aw-sd-host`, and `.aw-se-root`.
   - Centered `.aw-live-presence__drawer` directly underneath `.aw-live-presence` (`left: 50%; transform: translateX(-50%); max-height: calc(100vh - 220px)`) with compact wrapping on `<= 600px` mobile viewports.
2. **Real Chromium `1440×900` + `390×844` overlap regression coverage (`apps/web/src/live-presence/live-presence.browser.test.ts`):**
   - Updated the Chromium test to mount live `[data-panel="compass"]` (`380×40`), wider `[data-panel="share"]` (`320×32`), `.aw-p-perf-hud` (`270×220`), `.aw-oneill-pill`, and `.aw-p-audio-captions`, verifying exact `0 px` overlap for both pill & expanded drawer at `1440×900` plus strictly on-screen clamp & `0 px` compass overlap at `390×844` mobile.

## Verification

- `node tools/check/src/cli.ts`: `17/17 PASS`
- `pnpm exec biome check apps/web/src/live-presence/`: `8 files`, `0` issues
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/live-presence/live-presence.test.ts src/skeleton/bundle-diet.test.ts`: `2/2` files, `15/15` PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/live-presence/live-presence.browser.test.ts`: `1/1` file, `2/2` Chromium (`1440×900` + `390×844`) PASS
