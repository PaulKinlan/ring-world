# Soaring HUD v4 — Live Craft Flight-Envelope & Orbital Handoff Banner (`apps/web/src/soaring-hud/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-soaring-hud-v4`
- **Refs:** `#331`, `#2219`, `#1411` (Soaring HUD v4 `#4896`)

## What Changed
1. **Passive Craft Flight-Envelope Signal Parser (`apps/web/src/soaring-hud/model.ts`):**
   - Added `SOARING_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope'`, `parseCraftEnvelopeEventDetail`, and `formatCraftEnvelopeRegimeBadge` formatting live **Aero Lift**, **Aero/RCS Blend**, **RCS Exosphere**, **Orbital Handoff Ready**, **Axial Low-G**, **Glass Bay Warning**, and **0.85 R Ceiling** telemetry (pairing 1:1 with `#3410` and M6 System Space `#3270`/`#3291`).
2. **In-Card Flight-Envelope Banner & `doc -> win` Deduplication (`apps/web/src/soaring-hud/boot.ts`):**
   - Zero new floating HUD pills — reused the existing `.aw-sh-panel` card with a compact `.aw-sh-craft-env` banner (`[hidden]` until an envelope event arrives, full `@media (forced-colors: active)` parity, zero `!important`).
   - Added passive `doc -> win` `WeakSet<Event>`-deduplicated listener + additive `getCraftEnvelope()` cleanly cleared on `onRingChange` and removed in `stop()`.

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `ui-hygiene`, `pr-quality-guards`)**
- `biome check apps/web/src/soaring-hud/`: **PASS (`4` files, `0` issues)**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/soaring-hud/soaring-hud.test.ts`, `src/skeleton/bundle-diet.test.ts`): **PASS (`2/2` files, `10/10` tests, `981 ms`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/soaring-hud/soaring-hud.browser.test.ts`): **PASS (`1/1` file, `3/3` tests, `16 ms`)**
- `vite build apps/web`: **PASS (`1,941` modules, `1.18 s`)**
