# 2026-12-09 — Wire `?flags=boost-overdrive` (#2829, #2834) & `?flags=starship-docks` (#2827) in `@arcward/web`

- **Agent / Model:** Antigravity (`player-controller`, model `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-web-wire-boost-overdrive-and-starship-docks-flags`
- **Owned files (`7` total):**
  - `apps/web/src/flags/starship-docks.ts`
  - `apps/web/src/starship-docks/render-bridge.ts`
  - `apps/web/src/starship-docks/boot.ts`
  - `apps/web/src/flags/boost-overdrive.ts`
  - `apps/web/src/boost-overdrive/boot.ts`
  - `apps/web/src/flags/boost-overdrive-and-starship-docks.test.ts`
  - `docs/log/2026-12-09-feat-web-wire-boost-overdrive-and-starship-docks-flags.md`

## What changed

1. **Opt-in flag registration (`apps/web/src/flags/{starship-docks.ts,boost-overdrive.ts}`):**
   - Auto-discovered via `allFlags()` and strictly excluded from `SKELETON_DEFAULT_FLAGS` (zero cold-boot runtime, bundle, or DOM impact on bare `/`).
2. **Starship Docks Render Bridge & Controller (`apps/web/src/starship-docks/{render-bridge.ts,boot.ts}`):**
   - Auto-discovered by `apps/web/src/workers/render-bridges.ts`, sanitizing `drawDistanceM` (`[300, 5000]`), `enabled`, and `reducedMotion` across `onPasses`/`onRing` for `StarshipDocksPass` (order 232) without floating DOM clutter.
3. **Boost Overdrive Maneuver & HUD Bridge (`apps/web/src/boost-overdrive/boot.ts`):**
   - Steps `@arcward/sim`'s zero-alloc `stepCraftManeuversInto` on live `subscribeCraftTelemetry` updates, guards `Q`/`E` (barrel-roll evade), `R` (Split-S reversal), and `B` (boost pulse) strictly via shared `../keyboard-guards.ts` (`isEditableKeyTarget`, `hasOpenModalDialog`, `isCleanViewActive`, `defaultPrevented`, `repeat`, IME `229`, modifiers), replays on `FLIGHT_OVERDRIVE_READY_EVENT`, and drives `@arcward/ui`'s dormant `FlightOverdrivePanel` via `FLIGHT_OVERDRIVE_EVENT`.

## Verification

- `pnpm exec biome check apps/web/src/flags/starship-docks.ts apps/web/src/flags/boost-overdrive.ts apps/web/src/flags/boost-overdrive-and-starship-docks.test.ts apps/web/src/starship-docks/ apps/web/src/boost-overdrive/` — PASS (`6` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/boost-overdrive-and-starship-docks.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/workers/render-bridges.test.ts` — PASS (`4/4` files, `18/18` tests)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build` — PASS (`1,640` modules)
