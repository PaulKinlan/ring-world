# 2026-12-13: Default New Rings to `terrainVersion: 2` While Preserving `/w/` + `?terrainVersion=1|2` (`#5950`)

## Summary
- Wired optional `terrainVersion?: 1 | 2` pass-through + `parseTerrainVersionParam` helper into `@arcward/ringspec` (`packages/ringspec/src/generate.ts`, `validate.ts`, `index.ts`) while keeping omitted / explicit `1` omitted on `RingSpec` so `golden/1-dev/*.json`, `ringKey`, and `specFingerprint` stay bit-exact identical to `v1`.
- Wired boot and navigation routing in `@arcward/web` (`apps/web/src/app.ts`, `apps/web/src/flags/ui-onboarding-and-privacy/navigation.ts`, `spa.ts`):
  - Bare `/` and broken-link random ring rolls default to `terrainVersion: 2` (`spec.terrainVersion === 2`) and preserve `terrainVersion=2` in the rewritten URL bar.
  - In-app `"New world"` navigations (`/r/<new-ring>` without sector/overrides/explicit param) default to `?terrainVersion=2` and apply `spec.terrainVersion = 2` on SPA hot-swap.
  - Existing `/w/` shared worlds and direct `/r/` links (including `ref-*` reference views) stay bit-exact `v1` (`spec.terrainVersion === undefined`) unless `?terrainVersion=2` is explicitly passed.
  - Explicit `?terrainVersion=1` / `?terrainVersion=2` query parameters override any route (`/`, `/r/`, `/w/`, `ref-*`) and are preserved across `replaceState` and in-app class/habitat/quality navigations.

## Checks & Measurements
- In progress (`vitest`, Biome, `tools/check`, `pnpm check --strict --browser=none`).
