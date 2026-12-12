# 2026-12-12 — Fix `#5527`: Post-build `bundle-budget` stale hashed chunk double-counting

## Root cause

`tools/check/src/ratchets/bundle-budget.ts` previously scanned `apps/web/dist/assets/` via `readdirSync` and summed every `onboarding-boot-*.js` file present on disk. When Turbo restored a cached `@arcward/web:build` output on top of an older `apps/web/dist/` directory, two hashed generations (`onboarding-boot-<old>.js` + `onboarding-boot-<new>.js`) remained on disk simultaneously and were summed together (~168 kB gz > 90,000 B budget).

## Fix

- **`tools/check/src/ratchets/bundle-budget.ts` (`198` LOC <= `600`):**
  - Added `collectActiveOnboardingBootChunks(assetsDir, initialJsChunks)` performing a hop-by-hop breadth-first traversal starting from the active `index.html` `<script>` / `<link>` JS/MJS entries (`seenAssets`) until active `onboarding-boot-*.js` reference(s) are resolved in the current build's chunk graph (stopping once found at the matching depth so leaf worldgen/pass chunks are not scanned — ~6 ms on live `apps/web/dist`).
  - Falls back to `readdirSync` only when zero graph references exist and exactly one `onboarding-boot-*.js` exists on disk (preserving minimal synthetic fixtures without import edges while never summing multiple leftover stale generations).
- **`tools/check/src/ratchets/ratchets.test.ts` (`375` LOC <= `600`):**
  - Added regression coverage (`counts only the active build onboarding-boot chunk when stale hashed generations remain in dist (#5527)`) testing both 1-hop (`index.html` -> `layout-new.js` -> `onboarding-boot-NEW12345.js` with unreferenced `layout-old.js` / `onboarding-boot-OLD99999.js`) and 2-hop (`index.html` -> `main-new.js` -> `helper-new.js` -> `onboarding-boot-NEW12345.js`) graphs, as well as ceiling enforcement naming only the active oversized chunk.

## Verification

- `pnpm --filter @arcward/tool-check exec vitest run src/ratchets/ratchets.test.ts`: PASS (`12/12` tests, including `< 250 ms` warm `RepoSnapshot` budget with live `apps/web/dist` present)
- `TURBO_FORCE=true pnpm check --strict`: PASS (`21/21` repo checks, `@arcward/tool-check` lint + typecheck + `20/20` files / `155/155` tests in `5.86 s`, `0` browser tests affected; exact head SHA recorded in PR receipt comment)
