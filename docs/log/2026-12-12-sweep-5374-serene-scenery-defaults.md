# 2026-12-12: Deep Sweep Phase 2 Slice 2A — Serene bare `/` scenery & docked-tool defaults (`Refs #5374, #4765`)

- **Branch:** `antigravity/sweep-5374-serene-scenery-defaults` (from `origin/main` `338ab0a06`)
- **Accepted Decision:** `docs/decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md`
- **Inventory Reference:** `docs/reviews/2026-12-12-deep-sweep-inventory.md` (Section 3 Rank #1, Sections 5.1 & 5.3)

## Summary of Changes

1. **Demoted 50 noisy/High-only `SCENERY_DEFAULT_FLAGS` to opt-in (`apps/web/src/skeleton/scenery-defaults.ts`, `apps/web/src/skeleton/wire.ts`):**
   - Kept `'arch-optics'` in `SCENERY_DEFAULT_FLAGS` (signature overhead orbital ring arch atmospheric realism on High/Medium/Ultra bare `/`).
   - Moved the 50 noisy spectacle passes (`airglow-limb` through `water-caustics`) into `SCENERY_EXTRAS_FLAGS`, remaining individually activatable via `?flags=<name>` and all together via `?flags=scenery` (`wire.ts`).
2. **Demoted 6 premature/docked M4–M6 & tool flags to opt-in (`apps/web/src/flags/*.ts`, `apps/web/src/options-drawer/preferences.ts`):**
   - Removed `defaults` from `gear.ts` (`survey-lens`), `system-space.ts`, `transit.ts` (`transit-ride`), `lore-decoder.ts` (`inscriptions`), and `signal-cairns.ts`.
   - Removed `defaultEnabled: true` from `rim-ascender.ts`.
   - Synced `defaultOn: false` in `apps/web/src/options-drawer/preferences.ts` for `lore-decoder` and `rim-ascender` to keep anti-drift parity intact.
   - Kept `a11y-settings`, serene baseline (`micro-life`, `sky-delighters`, `render-waterfalls`, `fauna`, `models`, `echo-stones`, `weather`, `underground-caves`), and M2 lazy bare-dock launchers (`digging`, `building`, `world-markings`, `craft`) ON.
3. **Regenerated `README.md` (`pnpm --filter @arcward/web flags:doc`) and updated unit tests:**
   - Updated `apps/web/src/skeleton/scenery-defaults.test.ts`, `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/flags/core-graduation-w7.test.ts`, and `apps/web/src/options-drawer/options-drawer.test.ts` to assert the Serene Core defaults while verifying opt-in activation via `?flags=<name>` and `?flags=scenery`.

## Measured Before vs After (`origin/main` `338ab0a06` -> Slice 2A)

- **Default-on feature flags (`README.md` / `flags:doc`, `281` total):**
  - Before: **`135` on / `146` off**
  - After: **`79` on / `202` off** (**`-56` default-on flags** = `50` scenery extras + `gear`, `system-space`, `transit`, `lore-decoder`, `signal-cairns`, `rim-ascender`)
- **Bare `/` Flag-Gated Render Worker `pass-*.js` chunks (`pnpm --filter @arcward/web build`):**
  - Before: **`92` pass chunks** (`3,299.2 kB` raw / `1,110.0 kB` gz)
  - After: **`37` pass chunks** (`2,120.1 kB` raw / `665.3 kB` gz)
  - **Savings off bare `/` Render Worker boot:** **`-55` fewer pass chunks** (**`-1,179.1 kB` raw / `-444.7 kB` gz**)
