# 2026-12-13: Default New Rings to `terrainVersion: 2` While Preserving `/w/` + `?terrainVersion=1|2` (`#5950`)

## Summary
- Wired optional `terrainVersion?: 1 | 2` pass-through and `parseTerrainVersionParam` into `@arcward/ringspec` (`packages/ringspec/src/generate.ts`, `validate.ts`, `index.ts`) while keeping omitted and explicit `1` omitted from `RingSpec` so `golden/1-dev/*.json`, `ringKey`, and `specFingerprint` stay bit-exact `v1`.
- Wired boot and UI navigation routing in `@arcward/web` (`apps/web/src/app.ts`, `apps/web/src/flags/ui-onboarding-and-privacy/navigation.ts`, `apps/web/src/flags/ui-onboarding-and-privacy/spa.ts`):
  - Bare `/` and broken-link random ring rolls default to `terrainVersion: 2` (`spec.terrainVersion === 2`) and preserve `?terrainVersion=2` in `replaceState` URLs.
  - In-app `"New world"` navigations (`/r/<new-ring>` with no sector, overrides, or explicit `?terrainVersion=`) set `?terrainVersion=2` and apply `spec.terrainVersion = 2` on SPA hot-swap.
  - Legacy `/w/` shared worlds and direct `/r/` links (including `ref-*` reference views) stay bit-exact `v1` (`spec.terrainVersion === undefined`) unless `?terrainVersion=2` is explicitly passed.
  - Explicit `?terrainVersion=1` / `?terrainVersion=2` overrides any route (`/`, `/r/`, `/w/`, `ref-*`) and stays preserved across `replaceState` and in-app class/habitat/quality navigations.
- Merged `origin/main` (`3b115d1f9`); kept `apps/web/src/app.ts` at `1360` LOC (`<= 1374` frozen cap) and `apps/web/dist/index.html` cold preloads at `10` (`<= 10`).

## Checks & Measurements
- Prior run on `847d2bab6`: `pnpm check --strict --browser=none` passed in `91 s` (`23/23` repo checks, `23/23` affected tasks, `@arcward/ringspec` `36/36`, `@arcward/web` `429/429` files / `2,515/2,515` tests, `@arcward/worldgen` `903/903` tests, `bundle-budget: passed`).
- Re-running `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on current `origin/main`-synced head before `[chromium-slot]` browser run.
