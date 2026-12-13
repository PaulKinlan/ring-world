# 2026-12-12: Deep Sweep Phase 2 Slice 2B-1 — Serene Bare `/` Bucket-5.3 Demotion & Ceiling Ratchet (`Refs #5374`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/feat-5374-serene-core-slice-2b` (from `origin/main` `39bc97826`)
- **Inventory & Decision:** [`docs/reviews/2026-12-12-deep-sweep-inventory.md`](../reviews/2026-12-12-deep-sweep-inventory.md) (Sections 5.1 & 5.3), [`docs/decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md`](../decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md)

## Summary of Changes

1. **Demoted 19 Bucket-5.3 secondary/M3–M4/UI flags off bare `/` defaults (`apps/web/src/flags/*.ts`):**
   - Removed `defaultEnabled: true` (`14` page flags): `chord-drive`, `coriolis-hops`, `expedition-journal`, `field-guide`, `field-journal`, `flight-autopilot`, `hydro-skimmer`, `ring-atlas`, `ring-minimap`, `ring-thermals`, `shared-edits`, `shared-world-sync`, `sound-mixer`, `world-lab`.
   - Removed `defaults:` group (`5` page+render flags): `migration-flocks`, `overview-plants`, `physical-artifacts`, `sky-living-artefact-signals`, `terminator-weather`.
   - Kept **`live-presence`** (`#5490` dormant zero-WS until clicked) and **`echo-stones`** (`#5402` Quiet Wonder seeded monoliths) ON, along with all core + Quiet Wonder (`#5375`: `hero-landmarks`, `habitat-lights`, `season-look`, `first-lap`, `vista-hunts`) + graduated `world-screens` (`#5378`) defaults. Every demoted flag remains 100% reachable via `?flags=<name>`, Flag Hub, Tools dock, and Options Drawer.
   - Deferred the remaining `14` Bucket-5.2 consolidation/graduation plumbing items (`audio-{ambience,soundscape,stings}`, `weather-{precip,coupled}`, `caves-lighting`, `a11y-settings`, `app-sector-link-landing`, `compat-request`, `crash-replay`, `gamepad-haptics`, `keyboard-lock`, `ui-adaptive-scrim`, `web-pressure-signal`) cleanly to Slice 2B-2.
2. **Tightened default-on ceiling ratchet (`tools/check/src/ratchets/default-flags-ceiling.ts`):**
   - Lowered `MAX_DEFAULT_ON_FLAGS` from `138` -> **`69`** (`53` in `apps/web/src/flags/` + `15` `RENDER_ONLY_DEFAULTS` + `1` `SCENERY_DEFAULT_FLAGS` `arch-optics`).
3. **Synced Options Drawer catalog & tests (`apps/web/src/options-drawer/preferences.ts`, tests, `README.md`):**
   - Updated `WAVE2_GRADUATED_CORE_FLAGS` (`['craft']`), `WAVE3_GRADUATED_CORE_FLAGS` (`['audio-ambience', 'audio-stings']`), and `defaultOn: false` across demoted `OPTION_TOGGLE_CATALOG` rows to keep anti-drift parity intact.
   - Updated unit and browser tests (`core-graduation-w{2,3,5,6,7}.test.ts`, `ring-minimap.test.ts`, `flight-autopilot.test.ts`, `coriolis-hops.test.ts`, `hydro-skimmer.test.ts`, `weather-terminator/boot.test.ts`, `clean-view-coverage.test.ts`, `options-drawer.test.ts`, `skeleton/wire.test.ts`, `skeleton/minimal-hud.browser.test.ts`) and regenerated `README.md` via `pnpm --filter @arcward/web flags:doc`.

## Measured Before vs After (`origin/main` `39bc97826` -> Slice 2B-1)

- **Default-on feature flags (`README.md` / `flags:doc`, `282` total):** **`85` on -> `66` on** (`-19` flags, `-22.4%`)
- **Static ratchet count (`default-flags-ceiling.ts`, incl. `3` `bare-root-lazy` flags):** **`88` -> `69`** (`MAX_DEFAULT_ON_FLAGS` halved `138 -> 69`)
- **Direct bare `/` JS chunks eliminated on cold boot (`pnpm --filter @arcward/web build`):**
  - **Main-thread lazy entry chunks (`14` chunks avoided):** **`216,720 B` (`211.6 kB`) raw / `71,392 B` (`69.7 kB`) gz** (`expedition-journal` `16.2 kB` gz, `ring-atlas` `14.0 kB` gz, `sound-mixer` `12.8 kB` gz, `physical-artifacts` `9.2 kB` gz, `terminator-weather` `2.2 kB` gz, `migration-flocks` `1.7 kB` gz, plus `8` stub chunks totaling `13.6 kB` gz).
  - **Render Worker `pass-*.js` chunks (`4` chunks avoided):** **`99,069 B` (`96.7 kB`) raw / `36,831 B` (`36.0 kB`) gz** (`migration-flocks` `12,396 B` gz, `sky-living-artefact-signals` `9,791 B` gz, `physical-artifacts` `8,186 B` gz, `terminator-weather` `6,458 B` gz).
  - **Combined direct cold-boot JS avoided (`18` fewer chunks):** **`315,789 B` (`308.4 kB`) raw / `108,223 B` (`105.7 kB`) gz**.

## Verification

- `pnpm test tool-check`: `20/20` files, `156/156` tests passed (`6.19 s`; live `checkDefaultFlagsCeiling` green at `MAX_DEFAULT_ON_FLAGS = 69`).
- `pnpm --filter @arcward/web test:node`: `379/379` files, `2326/2326` tests passed (`12.61 s`).
- `pnpm --filter @arcward/web build`: built cleanly in `1.68 s`.
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/minimal-hud.browser.test.ts`: `5/5` tests passed (`3.45 s` / `4.83 s` wall; bare `/` corner essentials, in-page lazy `flight-autopilot` + `flag-hub`, Discovery `#5375` Clean View, and opt-in `?flags=world-lab,ring-minimap,sound-mixer` activation).
- **Full uncached strict check & Chromium browser suite (`ARCWARD_BROWSER_WORKERS=1 TURBO_FORCE=true pnpm check --strict`):** run against the final synced PR commit; exact `pnpm check passed on <short sha>` receipt recorded in `PR #5547` comment.
