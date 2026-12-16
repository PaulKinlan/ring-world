# Building Boot Modularization (`#6949`)

- **Date:** 2026-12-16
- **Issue:** `#6949` (`Refs #5374`)
- **Branch:** `antigravity/web-building-boot-split-6949`

## Summary

Split `apps/web/src/building/boot.ts` (previously `1,839` LOC on `tools/check/src/ratchets/god-files-allowlist.json`) into `5` cohesive, acyclic submodules inside `apps/web/src/building/boot/`, while preserving every original named export on `apps/web/src/building/boot.ts` (`278` LOC) identically.

Graduated `"apps/web/src/building/boot.ts": 1839` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,839` cap LOC) with zero CSS/Clean View/forced-colors/a11y regressions and zero `ip-hygiene` hits.

## Module Layout

| File | LOC | Responsibility |
| --- | ---: | --- |
| `apps/web/src/building/boot.ts` | 278 | Public exports, bridge composition (`attachBuildingBridge`), and `stop()` teardown |
| `apps/web/src/building/boot/helpers.ts` | 342 | Exported interfaces, keyboard/Clean View/modal guards, `snapBuildingPos`, event & seed helpers |
| `apps/web/src/building/boot/ui.ts` | 537 | Verbatim `BUILDING_V3_CSS` + ref-counted `<style>` and hint-strip / aim reticle DOM lifecycle |
| `apps/web/src/building/boot/aim-render.ts` | 402 | Aim raycast resolution, SoA `packNow`, preview snapshot builder, pulse & HUD/enclosure publish |
| `apps/web/src/building/boot/mutations.ts` | 527 | Storage load/save, `BuildingSharedSync` bridge, placement, move/rotate/remove/undo & panel state |
| `apps/web/src/building/boot/events.ts` | 198 | Ready, action, hotkey/Escape/tactile key, shared-edits delta/status & ring-swap listeners |
| `apps/web/src/building/boot/barrel.test.ts` | 67 | Export surface lock (`16` runtime exports), `<= 600` LOC guard, and acyclic module DAG check |

## Checks & Measurements

- `pnpm exec biome check --write`: passed
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/building/`: `6/6` files (`39/39` tests, `packNow(512): 0.0183 ms/call`)
- `env -u CI pnpm check --strict --browser=none` (Stage 1): passed on `49f223333` in `33 s` (`24/24` repo checks in `3.2 s`, `7/7` turbo tasks, `@arcward/web:test:node` `482/482` / `2,939/2,939`, `bundle-budget: passed`)
- Full `env -u CI pnpm check` (Stage 2, with `origin/main@ce3d483ad` merged): verified on PR head commit and recorded in PR check comment
