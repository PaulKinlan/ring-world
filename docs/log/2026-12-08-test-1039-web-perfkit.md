# 2026-12-08: Migrate `apps/web` tests off `performance.now()` onto `measureBudget` (`Refs #1039`)

- **Agent:** `antigravity gemini-4-neon-xhigh` (`render-terrain` swarm worker)
- **Issue:** `#1039` (`apps/web` slice)
- **Branch:** `antigravity/test-1039-web-perfkit`

## What changed

Eliminated all `performance.now()` calls across `apps/web/src/**/*.test.ts` (`0` remaining; zero edits to `thermals/`, `echo-stones/`, `survey-callouts/`, or `packages/core`):

- **`apps/web/src/atlas-store/store.browser.test.ts`**: Migrated the 10,000-entry IndexedDB load budget assertion (`< 50 ms` real budget; `10x` = `500 ms` CI ceiling per `AGENTS.md` Rule 9) onto `measureBudget` from `@arcward/perfkit` (`m.normalisedMs < 500`, logging raw + normalised time & runner factor).
- **`apps/web/src/integration/start-view.test.ts`**: Migrated `openStartForRing` preset timing diagnostics onto `measureBudget` (`{ rounds: 3, warmups: 0, pauseMs: 10 }`).
- **`apps/web/src/flags/ui-onboarding-and-privacy.browser.test.ts`**: Switched readiness-wait diagnostic log (`perf-hud mounted ...`) from `performance.now()` to `Date.now()`.
- **`apps/web/src/app.browser.test.ts`**, **`apps/web/src/mobile/integration.browser.test.ts`**, **`apps/web/src/skeleton/skeleton.browser.test.ts`**: Switched `until(...)` readiness polling timeout helpers from `performance.now()` to `Date.now()`.
- **`apps/web/src/mobile/quality/tier.browser.test.ts`**: Replaced default `env()` fixture `now: () => performance.now()` with deterministic `now: () => 0` (every clock-driven test already injects its own `now` counter).

## Verification

- `git grep -n "performance\.now" apps/web/src/ | grep "\.test\.ts:"`: **0 matches**.
- `pnpm --filter @arcward/web exec vitest run src/integration/start-view.test.ts --project node`: **1/1 file, 20/20 tests PASS** (`6.58 s`; `great` `63.4 ms`, `orbital` `42.0 ms`, `small` `54.2 ms`, `tuned` `28.7 ms`, `bishop` `36.6 ms`, all `factor 1.00`).
- `pnpm --filter @arcward/web exec vitest run src/atlas-store/store.browser.test.ts src/flags/ui-onboarding-and-privacy.browser.test.ts src/app.browser.test.ts src/mobile/integration.browser.test.ts src/mobile/quality/tier.browser.test.ts src/skeleton/skeleton.browser.test.ts --project chromium-isolated`: **6/6 files, 53/53 tests PASS** (`39.60 s`; `atlas-store 10,000-entry load best=6.87 ms, normalised=6.87 ms, factor=1.00`, `perf-hud mounted 23/21 ms`).
- `pnpm --filter @arcward/web typecheck`: **PASS**.
- `pnpm --filter @arcward/web build`: **PASS** (`465` modules, `396 ms`).
- `pnpm lint` (Biome): **1456 files, 0 errors**.
- `node tools/check/src/cli.ts`: **PASS**.
