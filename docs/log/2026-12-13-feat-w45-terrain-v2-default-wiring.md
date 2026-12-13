# 2026-12-13: Default New Rings to `terrainVersion: 2` While Preserving `/w/` + `?terrainVersion=1|2` (`#5950`)

## Summary
- Wired optional `terrainVersion?: 1 | 2` pass-through and `parseTerrainVersionParam` into `@arcward/ringspec` (`packages/ringspec/src/generate.ts`, `validate.ts`, `index.ts`) while keeping omitted and explicit `1` omitted from `RingSpec` so `golden/1-dev/*.json`, `ringKey`, and `specFingerprint` stay bit-exact `v1`.
- Wired boot and UI navigation routing in `@arcward/web` (`apps/web/src/app.ts`, `apps/web/src/flags/ui-onboarding-and-privacy/navigation.ts`, `apps/web/src/flags/ui-onboarding-and-privacy/spa.ts`):
  - Bare `/` and broken-link random ring rolls default to `terrainVersion: 2` (`spec.terrainVersion === 2`) and preserve `?terrainVersion=2` in `replaceState` URLs.
  - In-app `"New world"` navigations (`/r/<new-ring>` with no sector, overrides, or explicit `?terrainVersion=`) set `?terrainVersion=2` and apply `spec.terrainVersion = 2` on SPA hot-swap.
  - Legacy `/w/` shared worlds and direct `/r/` links (including `ref-*` reference views) stay bit-exact `v1` (`spec.terrainVersion === undefined`) unless `?terrainVersion=2` is explicitly passed.
  - Explicit `?terrainVersion=1` / `?terrainVersion=2` overrides any route (`/`, `/r/`, `/w/`, `ref-*`) and stays preserved across `replaceState` and in-app class/habitat/quality navigations.
- Kept `apps/web/src/app.ts` at `1368` LOC (`<= 1374` frozen cap) and `apps/web/dist/index.html` cold preloads at `10` (`<= 10`).

## Checks & Measurements
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on `b97f10410`: passed in `99 s` (`23/23` repo checks in `3.0 s`; `23/23` affected `typecheck/lint/Node/build` tasks in `95.7 s`, including `@arcward/ringspec`, `@arcward/web` `428/428` files / `2,512/2,512` tests + `dev/worklet-dist.test.ts` `preloads=10`, `@arcward/worldgen` `903/903` tests, `bundle-budget: passed`).
- Re-running `pnpm check --strict --browser=none` on finalized log commit before `[chromium-slot]` browser run.
