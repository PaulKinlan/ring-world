# 2026-12-08 — `ui-survey-callouts` PR 2/2 (`Closes #166`)

Tool / model: `antigravity gemini-4-neon` (`scale-specs` builder).

## What I did

- Staged PR 2/2 of `docs/tasks/ui-survey-callouts.md` (`apps/web/src/survey-callouts/{boot,boot.test}.ts` + `apps/web/src/flags/ui-survey-callouts{.ts,.test.ts,.browser.test.ts}`) cleanly on top of PR 1/2 (`4b304a9`).
- Implemented:
  - `apps/web/src/survey-callouts/boot.ts`: subscribes to `app.sim.on('survey', ...)`, `app.sim.on('atlas', ...)`, and `app.onRingChange(...)`, resolves float64 `RingPos` via `resolveSurveyCalloutPos`, deduplicates and caps up to `MAX_SURVEY_CALLOUTS = 3` pins, replays state immediately on `SURVEY_CALLOUTS_READY_EVENT` (`#959`-safe) + seeds `SURVEY_CALLOUTS_DATASET_KEY`, clears pins on ring change, emits aggregate `obs` telemetry (`ui.survey_callouts.pin`, `ui.survey_callouts.toggle`), and guards collision-free `KeyI` against `dialog[open]`, editable targets, modifiers, `repeat`, and `.aw-clean`.
  - `apps/web/src/flags/ui-survey-callouts.ts`: lazy dynamic import behind `?flags=ui-survey-callouts` (`0` bytes / `0 ms` default page cost) with mid-load `stopped` guard.
  - Full Node + Chromium E2E tests verifying async boot-before-`mountUi` handshake, projected `.aw-sc-card` rendering inside `.aw-ui > .aw-sc-layer`, `KeyI` guard matrix, ring-switch clearing, and clean teardown.

## Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web typecheck` (browser + node): PASS (`0` errors)
- `pnpm --filter @arcward/web lint`: PASS (`180` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node` (`boot.test.ts` + `ui-survey-callouts.test.ts`): **2/2** files, **4/4** tests PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/ui-survey-callouts.browser.test.ts`: **1/1** file, **1/1** test PASS (`23 ms`, async boot-before-`mountUi` READY handshake + `.aw-ui > .aw-sc-layer` projection + `KeyI` guards + ring-switch clear)
- `pnpm --filter @arcward/web build`: PASS (`456 ms`, lazy `boot` chunk `2.31 kB` / `1.26 kB` gzip; `0` default-path bytes)

## Left unfinished / next

- Staged locally on `antigravity/feat-166-ui-survey-callouts-p2` off `4b304a9`; waiting for spec PR `#987` and PR 1/2 to merge onto `origin/main` before merging `origin/main`, verifying preview URL, and opening Ready PR 2/2 (`Closes #166`).
