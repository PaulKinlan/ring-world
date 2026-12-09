# 2026-12-09 — `web-a11y-settings-flag` (Wave M2/M3, #1364)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-web-a11y-settings-flag` (`Closes #1364`, `Refs #1335`)
- **Task spec:** `docs/tasks/web-a11y-settings-flag.md`

## What changed

- Added `docs/tasks/web-a11y-settings-flag.md` specifying lazy `?flags=a11y-settings` activation, preference hydration, document accessibility token binding, and teardown.
- Removed temporary `mirror.ts` cleanly once `PR #1340` (`ui-a11y-settings`) merged onto `origin/main@a95147c3`, switching `apps/web/src/flags/a11y-settings.ts`, `apps/web/src/a11y-settings/boot.ts`, `apps/web/src/flags/a11y-settings.test.ts`, and `apps/web/src/flags/a11y-settings.browser.test.ts` directly to `@arcward/ui`.
- Implemented `apps/web/src/a11y-settings/boot.ts` (`attachA11ySettings`):
  - Loads persisted `arcward.a11y.v1` JSON via `@arcward/ui` `loadA11yPreferences` (guarded against `SecurityError`), seeding `reducedMotion` from `(prefers-reduced-motion: reduce)` when unset.
  - Broadcasts `A11Y_SETTINGS_EVENT` (`active: true`) immediately and replays on `A11Y_SETTINGS_READY_EVENT` + `onRingChange`.
  - Applies `--aw-caption-scale`, `data-aw-reduced-motion`, and `data-aw-soften-flashes` onto `document.documentElement` live via `A11Y_SETTINGS_CHANGE_EVENT`, and restores defaults cleanly on `stop()`.
- Verified end-to-end `mountUi` integration (`apps/web/src/flags/a11y-settings.browser.test.ts`): dormant hidden panel -> `attachA11ySettings` opens panel -> `200%` + `High-Contrast Scrim` clicks apply `--aw-scale: 2.00` + `data-aw-hc="true"` onto `.aw-ui` and persist to `localStorage` -> `stop()` hides panel and cleans up root tokens.

## Measurements & Verification (`antigravity/feat-web-a11y-settings-flag` on `origin/main@a95147c3`)

- `pnpm --filter @arcward/web lint` (`biome check .`): **PASS** (`0` errors)
- `pnpm --filter @arcward/web typecheck`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/a11y-settings.test.ts`: **1/1 (2/2) PASS** (`384 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/a11y-settings.browser.test.ts`: **1/1 PASS** (`947 ms`)
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web build`: **PASS** (`566` modules, `962 ms`)
