# M2/M6 Web Craft Flight-Envelope Event Bridge & O'Neill Safe Touchdown Guard (`apps/web/src/craft/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m2-m6-web-craft-envelope-v2`
- **Refs:** `#331`, `#2219`, `#1411` (M2/M6 Web Craft Envelope v2 `#4872`)

## What Changed
1. **Zero-Alloc Flight-Envelope Event Bridge (`apps/web/src/craft/envelope-bridge.ts`, `controller.ts`):**
   - Added `CRAFT_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope'`, `createWebCraftEnvelopeDetail()`, `sampleWebCraftEnvelopeInto`, and additive `CraftController.getFlightEnvelope()` streaming live `aeroAuthority`, `rcsAuthority`, `orbitalHandoffReady`, `localGravityG`, and O'Neill `<= 0.85 * R` interior ceiling telemetry with zero per-frame allocations and clean reset on `onRingChange` & `stop()`.
2. **O'Neill Option B Even `6`/Odd `3` (`3L+3W`) Glass-Bay Touchdown Guard (`envelope-bridge.ts`, `controller.ts`):**
   - Added `resolveWebCraftOptionBBandPairs`, `isWebCraftPosOverOptionBWindow`, and in-place safe Land Strip touchdown nudge calculation (`lateralNudgeSM`, `safeTouchdownPos` at `phase = 0.25`, `landingWarning`).

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `biome check apps/web/src/craft/`: **PASS (`11` files, `0` issues)**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/craft/`, `src/skeleton/bundle-diet.test.ts`): **PASS (`6/6` files, `25/25` tests, `949 ms`)**
  - `sampleWebCraftEnvelopeInto`: **`0.162 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
- `vite build apps/web`: **PASS**
