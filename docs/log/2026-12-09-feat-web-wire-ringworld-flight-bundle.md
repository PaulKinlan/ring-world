# 2026-12-09 — Feat: Wire `?flags=ringworld-flight` Niven + No Man's Sky Flight Showcase Bundle

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Branch:** `antigravity/feat-web-wire-ringworld-flight-bundle`
- **Requests:** Paul Requests `#1` & `#17`

## Changes

1. **`apps/web/src/ringworld-flight/compose.ts`**
   - Added pure deterministic bundle planner (`RINGWORLD_FLIGHT_FLAG`, `RINGWORLD_FLIGHT_EVENT`, `RINGWORLD_FLIGHT_WORKER_FLAGS`, `RINGWORLD_FLIGHT_FLAGS`, `discoverFlightSiblingFlags`, `resolveRingworldFlightPlan`, `applyRingworldFlightConfigure`).
   - Composes live Niven Ringworld & No Man's Sky aerial render passes (`sky-riders`, `craft-sonic-cone`, `warp-streaks`, `rim-spires`, `space-tethers`, `shadow-squares`, `starship-docks`, `wingtip-trails`, `wind-ribbons`, `sky-trails`, `rim-aurora`, `starwell-beams`, `rim-meteors`, `sky-flocks`, `sky-delighters`), craft/flight HUD & physics flags (`models`, `craft`, `traversal-feel`, `ring-thermals`, `thermal-plumes`, `craft-boost-gates`, `craft-slipstream`, `craft-ghost`, `chord-arc`, `chord-drive`, `boost-router`, `boost-overdrive`, `flight-deck`, `flight-trials`, `flight-autopilot`, `soaring-hud`, `rim-scanner`, `landing-beacons`, `sky-patrol`, `sky-arch-beacons`), and spatial audio (`audio-soundscape`, `audio-stings`).
   - Strictly honors `no-<flag>` and `-<flag>` opt-outs, deduplicates against explicit URL flags and `SKELETON_DEFAULT_FLAGS`, prevents composite self/umbrella recursion, and safely propagates child `configure(opts)` hooks (such as render-bridge `MessageChannel` setup) with reverse-order idempotent teardown.

2. **`apps/web/src/ringworld-flight/boot.ts`**
   - Added lazy-loaded runtime `attachRingworldFlight(app, opts)` dynamically inspecting live registered flags via `allFlags()` so newly-merged web flags (`sky-riders`, `craft-sonic-cone`, `warp-streaks`, `rim-spires`, `space-tethers`, `shadow-squares`, `starship-docks`, `boost-overdrive`) activate automatically without editing `ringworld-flight`.
   - Delegates non-default child web flags across staggered animation slices via `applyFlagsStaggered`, emits `obs.event('ringworld-flight.applied', ...)` and `CustomEvent('arcward:ringworld-flight', ...)`, isolates child errors, and cleans up in reverse order on `stop()`.

3. **`apps/web/src/flags/ringworld-flight.ts`**
   - Registered `?flags=ringworld-flight` with zero static value imports of heavy `@arcward/*` workspace packages (`bundle-diet` clean) and zero runtime/DOM/GPU work when absent on bare `/`.
   - Kept `0` edits to `skeleton/`, `workers/render.ts`, `flag-hub/`, `living-explore/`, and all existing flag modules.

4. **`apps/web/src/ringworld-flight/ringworld-flight.test.ts`**
   - Verified unique `allFlags()` registration & bare `/` dormancy, live Niven/NMS worker & web flag activation on `origin/main`, dynamic auto-pickup for future web flags (`boost-overdrive`, `sky-riders`, etc.), `no-<flag>`/`-<flag>` opt-outs & zero double-delegation, `configure()`/`stop()` error isolation & reverse teardown, and staggered `apply()` + event dispatch.

## Verification & Measurements

- `pnpm exec biome check apps/web/src/flags/ringworld-flight.ts apps/web/src/ringworld-flight docs/log/2026-12-09-feat-web-wire-ringworld-flight-bundle.md` — PASS (`4/4` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/ringworld-flight/ src/skeleton/ src/flag-hub/ src/living-explore/` — PASS (`8/8` files, `40/40` tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/` — PASS (`190/190` files, `945/945` tests)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build` — PASS (`1,691` modules transformed, built in `1.32s`)
