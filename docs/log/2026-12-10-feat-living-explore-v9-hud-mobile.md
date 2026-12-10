# 2026-12-10 — Living Explore v9: Fix Live Wide-Share Collision (#5703), 390×844 Mobile Overflow & Option A/B Precision

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-living-explore-v9-hud-mobile`
**Owned files:** `apps/web/src/living-explore/{boot.ts,habitat.ts,living-explore.test.ts,living-explore.browser.test.ts}`, `docs/log/2026-12-10-feat-living-explore-v9-hud-mobile.md`

## What changed

1. **Fixed Live Chrome `#5703` `142 × 28 px` Wide-Share Collision & `-90 px` `390×844` Mobile Drawer Overflow (`boot.ts`):**
   - Previously `.aw-explore-modes` sat at `top: 12px; right: 168px;`, overlapping `.aw-p-share` (`Share | Photo | Live | Saved | ? | ⚙`) by `142 × 28 px` on `1440×900` desktop (`#5703` live Chrome QA catch) and pushing the `312px` drawer `-90 px` off the left edge on `390×844` mobile.
   - Anchored `.aw-explore-modes` at `top: 60px; right: 12px;` with `:where(body:has(...))` downward clearance (`108px` / `156px` / `204px`) below all 4 live `.aw-top-right` panels (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`, `.aw-p-tool-dock`) plus co-mounted `.aw-ac-host` / `.aw-postcard-host` yields (`148px` / `248px`), added `box-sizing: border-box` + post-base `@media (max-width: 600px)` full-width mobile drawer clamp (`top: 64px; width: 100%`, placed after `:where(...)` rules and before toast/caption `max-height` yields), and added `.aw-ui.aw-clean .aw-explore-modes` to the Clean View rule (zero `!important`).
2. **Fixed Explicit Option A (`bands: 1`) & Open-Ring (`ends: 'rim'`) Precision + Prototype-Safe Generator Helper (`habitat.ts`):**
   - Fixed `resolveLivingExploreOptionBPairs` so explicit finite `bands < 2` (Option A `bands: 1`) and open `ends !== 'caps'` rings always return `0` even when `generator: 'oneill-banded-v1'`, while omitted/non-finite `bands` on `ends === 'caps'` + case-insensitive `oneill-banded-v1` still defaults to `3` pairs (`3L+3W`).
   - Exported `Object.hasOwn`-safe `hasCuratedLivingExploreGenerator(id)`.

## Verification

- `pnpm exec biome check apps/web/src/living-explore/` — 5 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/living-explore/living-explore.test.ts src/skeleton/bundle-diet.test.ts` — 2/2 files, 8/8 PASS.
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/living-explore/living-explore.browser.test.ts` — 1/1 file, 1/1 PASS (`25 ms`, `1440×900` `0 px` overlap vs wide `360px` Share/Tools/Compass + `.aw-ac-host` yield + `390×844` mobile full-width drawer `width > 340px` strictly on-screen).
- `pnpm --filter @arcward/web build` — PASS (`2,156` modules, `1.14 s`).
