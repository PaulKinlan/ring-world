# 2026-12-09 — `web-a11y-settings-flag` (Wave M2/M3, #1364)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / Status:** `antigravity/feat-web-a11y-settings-flag` (Draft PR awaiting `PR #1340` `ui-a11y-settings` merge at `06:25:08Z` to drop `mirror.ts` and import directly from `@arcward/ui`)
- **Issue:** Closes #1364 (Refs #1335)
- **Task spec:** `docs/tasks/web-a11y-settings-flag.md`

## What changed

- Added `docs/tasks/web-a11y-settings-flag.md` specifying lazy `?flags=a11y-settings` activation, preference hydration, document accessibility token binding, and teardown.
- Added temporary local contract mirror `apps/web/src/a11y-settings/mirror.ts` matching `PR #1340` (`ui-a11y-settings`) — will be deleted cleanly and swapped to `@arcward/ui` imports when `#1340` lands.
- Implemented `apps/web/src/a11y-settings/boot.ts` (`attachA11ySettings`):
  - Reads stored `arcward.a11y.v1` JSON cleanly (guarded against private-browsing `SecurityError`), seeding `reducedMotion` from OS `(prefers-reduced-motion: reduce)` when unset.
  - Broadcasts `A11Y_SETTINGS_EVENT` (`active: true`) immediately and replays on `A11Y_SETTINGS_READY_EVENT` + `onRingChange`.
  - Applies `--aw-caption-scale`, `data-aw-reduced-motion`, and `data-aw-soften-flashes` onto `document.documentElement` live via `A11Y_SETTINGS_CHANGE_EVENT`, and removes listeners & overrides cleanly on `stop()`.
- Added auto-discovered lazy flag `apps/web/src/flags/a11y-settings.ts` plus Node (`src/flags/a11y-settings.test.ts`) and Chromium (`src/flags/a11y-settings.browser.test.ts`) tests.

## Measurements & Verification (Draft stage with `mirror.ts`)

- `pnpm --filter @arcward/web lint`: **PASS** (`0` issues)
- `pnpm --filter @arcward/web typecheck`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/a11y-settings.test.ts`: **1/1 (2/2) PASS** (`211 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/a11y-settings.browser.test.ts`: **1/1 PASS** (`988 ms`)
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web build`: **PASS** (`556` modules, `992 ms`)
