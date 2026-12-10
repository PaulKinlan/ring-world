# 2026-12-10 — Flight Autopilot v6: 26/26 Live Generators, Defaulted Option B 3L+3W, Lookahead Terrain Clearance, Touch Takeover & Hygiene

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-flight-autopilot-v6`
**Owned files:** `apps/web/src/flight-autopilot/{model.ts,boot.ts,flight-autopilot.test.ts,flight-autopilot.browser.test.ts}`, `docs/log/2026-12-10-feat-flight-autopilot-v6.md`

## What changed

1. **Full `26/26` Live Worldgen Generator Parity + `27+` Fallback (`model.ts`):**
   - Added bespoke autopilot cruise & 4-stop circuit profiles for `mangrove-deltas-v1`, `obsidian-steppes-v1`, `bioluminescent-fjords-v1`, and `redwood-calderas-v1`, bringing `FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS` to **26/26 (100% live parity)** with `@arcward/worldgen`.
   - Exported `hasCuratedAutopilotGenerator(generatorId?)` and `resolveAutopilotGeneratorDefaults(spec)` with deterministic title-cased fallback for `27+` future slugs.
2. **Defaulted O'Neill Option B `3L+3W` & Lookahead Terrain-Clearance Safety (`model.ts`):**
   - Upgraded `resolveOneillBandPairs`, `supportsLandStripGuard`, and `resolveOneillStripCorridor` to normalize even `6`, odd `3`, AND omitted `bands` on `oneill-banded-v1` -> `3` pairs (`3L+3W`) while preserving Option A (`bands < 2`) and open rings (`0`); forwarded normalized `bands` into `stepFlightAutopilot` so the corridor guard engages reliably on defaulted Option B cylinders.
   - Added 1.5 s forward lookahead crest sampling and `FLIGHT_AUTOPILOT_MIN_CLEARANCE_M = 18` floor clamp inside `stepAutopilotSession` (zeroing downward vertical speed on floor engagement) so hills, water, and forest canopies are never clipped.
3. **Touch Takeover, 4-Selector Clean View, Isolated `NO_ACTIVE_DOC` Escape, Mobile Clamp & Forced-Colors Hygiene (`boot.ts`):**
   - Added `{ capture: true, passive: true }` `touchstart`/`touchmove`/`touchend`/`touchcancel` drag-threshold takeover (ignoring touches inside host/dialog) and `{ passive: true }` on `arcward:craft-flight-envelope` listeners, with full cleanup in `stop()`.
   - Exported `isFlightAutopilotCleanViewActive`, added `.aw-ui.aw-clean .aw-fa-host` + 4-selector `dialog.aw-fa-dialog` Clean View rules, responsive `@media (max-height: 560px), (max-width: 600px)` host clamp, `[aria-modal="true"]:not([hidden])` check in `hasOtherOpenDialog`, `NO_ACTIVE_DOC`-isolated `isEditableKeyTarget` on Escape/hotkeys, and hardened `@media (forced-colors: active)` (`forced-color-adjust: auto`, `:hover:not(:disabled)`, `:disabled { opacity: 1 }`, `color: inherit` inner labels).

## Verification

- `pnpm exec biome check apps/web/src/flight-autopilot/` — 4 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/flight-autopilot/flight-autopilot.test.ts src/skeleton/bundle-diet.test.ts` — 2/2 files, 16/16 PASS (`1.33 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts` — 1/1 file, 3/3 PASS (`49 ms`, desktop `1440×900` `0 px` overlap + mobile `390×844` on-screen clamp + `[aria-modal="true"]` Escape guard).
- `pnpm --filter @arcward/web build` — PASS (`2,119` modules, `2.08 s`).
