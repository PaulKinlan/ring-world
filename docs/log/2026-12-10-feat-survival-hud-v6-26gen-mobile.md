# 2026-12-10 — Survival Field HUD v6: Wide-Share Clearance, 390×844 Mobile Dialog Clamp & 26/26 Curated Biomes

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-survival-hud-v6-26gen-mobile`
**Owned files:** `apps/web/src/survival/{progression.ts,field-hud.ts,progression.test.ts,survival-loop.browser.test.ts}`, `docs/log/2026-12-10-feat-survival-hud-v6-26gen-mobile.md`

## What changed

1. **Full `26/26` Live Generator Parity & Prototype-Safe Lookups (`progression.ts`):**
   - Added bespoke curated survival biome profiles for `bioluminescent-fjords-v1` (`Bioluminescent Glacial Fjords`, `-4°C`) and `redwood-calderas-v1` (`Redwood Mist Calderas`, `+4°C`), completing `26/26` (100% live generator parity).
   - Exported `listSurvivalBiomeGeneratorIds()` and `Object.hasOwn`-guarded `hasCuratedSurvivalBiomeProfile(id)` and hardened `resolveSurvivalBiomeProfile` against prototype keys (`constructor`, `toString`, `__proto__`) with deterministic `27+` fallback.
2. **Fixed Wide-Share (`#3725`/`#3706`/`#3748`) Top-Right Collision & `390×844` Mobile Dialog Overflow (`field-hud.ts`):**
   - Previously `.aw-sf-trigger` sat at `top: 12px; right: 176px;` (colliding directly with the wider `#3725`/`#3706`/`#3748` `.aw-p-share` bar `Share | Photo | Live | Saved | ? | ⚙`), and `dialog.aw-sf-dialog` lacked `box-sizing: border-box` (overflowing `390×844` mobile horizontally by `6 px` due to `padding: 16px; border: 1px`).
   - Anchored `.aw-sf-trigger` top-center below `.aw-p-compass` (`top: 60px; left: 50%; transform: translateX(-50%); max-width: calc(100vw - 24px); box-sizing: border-box;`) with `:where(body:has(...))` downward yield stack (`108px` / `152px` / `196px`) for `.aw-oneill-pill`, `.aw-first-light`, `.aw-live-presence`, and `.aw-mcpc-trigger`.
   - Added `box-sizing: border-box` + `@media (max-width: 600px)` clamp on `dialog.aw-sf-dialog` (after base rule, before `:has(...)` max-height yields) plus `.aw-ui.aw-clean` Clean View selectors (zero `!important`).

## Verification

- `pnpm exec biome check apps/web/src/survival/` — 8 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/survival/progression.test.ts src/survival/boot.test.ts src/survival/audio.test.ts src/skeleton/bundle-diet.test.ts` — 4/4 files, 17/17 PASS (`1.43 s`; `sampleNow = 6.65 us/poll`, budget `400 us`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/survival/survival-loop.browser.test.ts` — 1/1 file, 1/1 PASS (`61 ms`, `1440×900` `0 px` overlap vs wide `340px` Share, Tools, Perf, Compass & top-center Live Presence + `390×844` mobile trigger & open dialog strictly on-screen).
- `pnpm --filter @arcward/web build` — PASS (`2,145` modules, `1.22 s`).
