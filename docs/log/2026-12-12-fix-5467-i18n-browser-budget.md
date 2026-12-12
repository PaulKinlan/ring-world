# 2026-12-12 — Fix #5467: Replace Raw `Date.now() < 100ms` Budget in `i18n.browser.test.ts` with Rule-9 `measureBudget`

- **Issue:** #5467 (`test(web): i18n.browser.test.ts:152 raw Date.now() < 100ms budget flakes under parallel Chromium load`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5467-i18n-browser-budget`

## Root Cause

`apps/web/src/i18n/i18n.browser.test.ts:152` asserted raw `expect(Date.now() - started).toBeLessThan(100)` inside `pickLocale()` on every cold locale switch (including dynamic Vite locale chunk imports), without runner-factor normalization or `AGENTS.md` Rule-9 10x CI headroom. Under parallel Chromium load, `Date.now() - started` reached `144 ms`, flaking unrelated PR checks. Lines 118 and 122 also used fixed `setTimeout(r, 20)` waits for DOM mount/MutationObserver readiness.

## Changes

- `apps/web/src/i18n/i18n.browser.test.ts`:
  - Replaced fixed `20 ms` `setTimeout` sleeps with deterministic `vi.waitFor(...)` waits for `.aw-opt-trigger`, `dialog.aw-opt-dialog`, and `[data-testid="aw-i18n-locale-select"]`.
  - Removed the raw `Date.now() - started < 100` assertion from `pickLocale()` so cold locale-chunk fetches are not gated by an unnormalized 1x wall-clock timer.
  - Added a dedicated `@arcward/perfkit` `measureBudget` check (`warmups: 1, rounds: 3`) timing real `<select>` live locale switches (`'de'` <-> `'en'`), printing raw/normalised ms + runnerFactor, and asserting `normalisedMs < 1_000` (real budget `< 100 ms`, Rule-9 10x CI cap `1,000 ms`).

## Measurements & Verification

- `pnpm exec biome check apps/web/src/i18n/i18n.browser.test.ts` — passed (0 errors).
- `CI=true pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/i18n/i18n.browser.test.ts`:
  - `1/1` passed in `361 ms`.
  - `[i18n.browser] live locale switch: raw=0.41ms norm=0.36ms (factor=1.11, budget=100ms, Rule-9 cap=1000ms)`.
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit with `origin/main` merged in.
