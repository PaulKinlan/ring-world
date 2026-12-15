# 2026-12-15 — Deduplicate opt-in flag port wiring & underground-caves flag-token helpers (`#6320`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6320`
- **Branch:** `antigravity/refactor-6320-dedup-optin-flag-ports`
- **Base:** `origin/main@0299f09bf`

## Changes (`apps/web/src/flags/**`, net `-1,776` LOC across `39` files)

- Replaced copied `closePortQuietly` / `closeQuietly`, `Pending*` interfaces, `pending*` queues, and `MessageChannel` / `boot.workers` boilerplate with shared `configureDeclarativeBoot`, `claimBootPort`, and `closeBootPortQuietly` from `../skeleton/flag-helpers.ts` across all 32 opt-in render-port flags (`arch-sunbeams`, `builders-gate`, `chord-arc`, `cloud-glories`, `craft-boost-gates`, `craft-ghost`, `craft-slipstream`, `craft-sonic-cone`, `gear`, `glass-hud`, `landing-beacons`, `meteor-shower`, `migration-flocks`, `orbital-relays`, `physical-artifacts`, `rim-aurora`, `rim-launch-plumes`, `rim-lightning`, `rim-spires`, `rim-wall-plumes`, `shelter-hearth`, `signal-cairns`, `sky-riders`, `sky-trails`, `space-tethers`, `starship-docks`, `starwell-beams`, `subsun-glitter`, `system-space`, `terminator-weather`, `thermal-plumes`, `warp-streaks`) plus `pump-basin`, `web-arch-telescope`, `web-signal-fires`, and `web-year-scrub` (`36` opt-in configure modules total).
  - Kept `configure: (boot) => configureDeclarativeBoot(...)` rather than moving `bootPorts` onto `FeatureFlag` literals so `BOOT_FLAG_DESCRIPTORS` on bare `/` does not bloat (`0` extra preload metadata) and all existing `.configure?.(...)` tests and `options-drawer` / `living-explore` / `ringworld-flight` composition remain unchanged.
  - Preserved single-use boot query (`initialSearch` in `physical-artifacts.ts` & `signal-cairns.ts`) and `workerFlags` capture (`web-year-scrub.ts`).
- Replaced local `closePortQuietly` in `apps/web/src/flags/survival.ts` and `apps/web/src/flags/shared-worlds/apply.ts` with `closeBootPortQuietly`.
- Replaced duplicated `hasFlagToken` and `searchHasFlagToken` in `apps/web/src/flags/underground-caves.ts` with `parseFlags` (`@arcward/core`) and `isExplicitFlag` (`../skeleton/explicit-flag.ts`).

## Cold-Boot Bundle Measurement (`apps/web/dist`)

- Measured bare `/` `initialHtmlAndPreloadGz`: **`95,795 B gz`** (`271,224 B raw`, `10` assets + `index.html`, well within `<= 102,000 B` ratchet).
- `ringworld-flight` bundle chunk reduced `123.37 kB raw / 30.85 kB gz` -> `106.29 kB raw / 28.74 kB gz` (`-17.08 kB raw / -2.11 kB gz`).

## Verification

- Pending Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict` with `[chromium-slot]`).
