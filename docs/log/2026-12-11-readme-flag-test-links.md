# Log: Clickable Flag On/Off Test Links in README

- **Agent:** Antigravity (`gemini-pro`)
- **Date:** 2026-12-11
- **Branch:** `antigravity/feat-readme-flag-test-links`

## What I did

1. Updated `apps/web/src/skeleton/flags-doc.ts` (`renderFlagsDoc`, adding `FLAGS_DOC_BASE_URL = 'https://arcward.app'`):
   - Added a **`Try`** column right after **`Default`** (`| Flag | Default | Try | What it does | Read by |`) rendering `[On](https://arcward.app/?flags=<encoded>) · [Off](https://arcward.app/?flags=no-<encoded>)` for every flag row using `encodeURIComponent(r.name)` and a configurable `baseUrl` parameter.
   - Added a sentence in the table intro note explaining that the **On** / **Off** links open `arcward.app` with that flag forced on or off.
2. Updated `README.md` (`## Start here` and `## Feature flags`) to make the `?flags=flag-hub` and `?flags=no-flag-hub` example links clickable, and ran `pnpm --filter @arcward/web flags:doc` to regenerate all 259 rows in the `All feature flags` table cleanly.
3. Updated `apps/web/src/skeleton/flags-doc.test.ts` to cover the new `Try` column, `encodeURIComponent` escaping, custom `baseUrl` trailing-slash normalization, and the intro note.

## Checks

- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/flags-doc.test.ts`: `1/1` files, `4/4` tests passed (`8 ms` tests / `1.12 s` total).
- Uncached `pnpm check` results will be recorded right after verification.
