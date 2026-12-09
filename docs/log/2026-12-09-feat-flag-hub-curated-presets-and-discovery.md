# Session log — Issue #1644 / #331: Flag Hub curated presets, M2–M6 showcase discovery & hotkey guards

- **Tool / model:** `[antigravity hydrogen-l-tf-high]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-flag-hub-curated-presets-and-discovery` (atop `origin/main`)
- **Refs:** #1644, #331

## Summary

Audited `apps/web/src/flag-hub/` against all 56 registered flags in `apps/web/src/flags/`, ensured every live M2–M6 showcase flag has accurate descriptions, live hotkey guides, and curated presets (`flycycle-flight` + complete `tonight-showcase` preserving all upstream `FLAG_HUB_PRESETS` IDs), and hardened `shouldIgnoreFlagHubHotkey` to match `#5106` UI rules.

## Changes

- `apps/web/src/flag-hub/presets.ts`:
  - `WEB_FLAG_HUB_ENTRIES`: preserves `FLAG_HUB_CATALOG`, refines `digging` with `(Q carve/apply, Shift+Q HUD)`, and adds an explicit `flag-hub` entry so every flag in `allFlags()` has curated metadata.
  - `WEB_FLAG_HUB_PRESETS`: preserves all 6 canonical `FLAG_HUB_PRESETS` IDs (`m2-models-landmarks`, `living-ring`, `shared-transit`, `survival-visor`, `system-space`, `tonight-showcase`), adds a dedicated `flycycle-flight` ("M2 Flycycle & Ship Flight") preset, and enriches `tonight-showcase` ("All M2–M6 Showcase") to activate all 15 live M2–M6 showcase flags (`digging`, `underground-caves`, `terminator-weather`, `models`, `craft`, `signal-cairns`, `echo-stones`, `transit`, `system-space`, `ring-thermals`, `world-markings`, `building`, `fauna`, `ecology`, `survival`).
  - `WEB_FLAG_HUB_CONTROLS`: starts from `@arcward/ui` `normalizeFlagHubDetail({ visible: true }).controls` and adds live guide entries for `digging` (`Q / Shift+Q`), `models`, `underground-caves`, and `terminator-weather`.
- `apps/web/src/flag-hub/boot.ts`:
  - Emits `WEB_FLAG_HUB_ENTRIES`, `WEB_FLAG_HUB_PRESETS`, and `WEB_FLAG_HUB_CONTROLS` by default in `buildDetail()` (while honoring explicit `opts.entries`, `opts.presets`, `opts.controls`).
  - Updated `shouldIgnoreFlagHubHotkey` to check `e.isComposing`, Shadow DOM `e.composedPath()[0]`, and `[aria-modal="true"]:not([hidden])` cleanly.
- `apps/web/src/flag-hub/{catalog,boot}.test.ts`: verified every registered flag in `allFlags()`, all 15 M2–M6 showcase flags (`WEB_FLAG_HUB_ENTRIES`, `WEB_FLAG_HUB_CONTROLS`, `tonight-showcase`), `flycycle-flight` + unique `matchingPresetId` resolution, `isComposing`, `composedPath()`, and `[aria-modal="true"]:not([hidden])` (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check apps/web/src/flag-hub/ docs/log/2026-12-09-feat-flag-hub-curated-presets-and-discovery.md`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/flag-hub`: PASS (`3/3` files, `15/15` tests)
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`127/127` files, `626/626` tests)
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: PASS
- `pnpm --filter @arcward/web run build`: PASS (`986ms`)
