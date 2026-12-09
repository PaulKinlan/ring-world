# 2026-12-09 — Auto-synthesize Flag Hub entries from `allFlags()`

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/fix-web-flag-hub-auto-entries`

## Root Cause
PR `#2276` (`6ad7d281`) added an exhaustive assertion in `apps/web/src/flag-hub/catalog.test.ts:177-181` requiring every flag returned by `allFlags()` to have an entry in `WEB_FLAG_HUB_ENTRIES`. However, `buildWebEntries()` in `apps/web/src/flag-hub/presets.ts` only copied `FLAG_HUB_CATALOG` plus `FLAG_HUB_FLAG`, turning `presets.ts` into a central hand-edited registry that broke parallel feature-flag PRs (`#2297` `sky-patrol`, `#2303` `thermal-plumes`, `#2307` `rim-aurora`, `#2316` `arch-sunbeams`) and violated `docs/design/09-parallel-development.md`.

## Changes
- `apps/web/src/flag-hub/presets.ts`: exported `buildWebEntries(registeredFlags = safeAllFlags())` to preserve all curated `FLAG_HUB_CATALOG` entries (with `ENTRY_DESCRIPTION_OVERRIDES` and `FLAG_HUB_FLAG`) first, then automatically synthesize deterministic fallback `FlagHubEntry` items (title-cased `label`, `milestone: 'other'`, trimmed `turnsOn` description with non-empty fallback) for any newly registered flag under `apps/web/src/flags/*.ts`. Deduplicates and ignores malformed/blank inputs without throwing.
- `apps/web/src/flag-hub/catalog.test.ts`: added a unit test verifying synthesized entries (`thermal-plumes`, `rim-aurora`, `arch-sunbeams`, `sky-patrol`), fallback descriptions for blank `turnsOn`, curated override preservation, deduplication/malformed input resilience, and sorted deterministic append order.

## Verification
- `node tools/check/src/cli.ts`: PASS (all 13 repo checks)
- `pnpm exec biome check apps/web/src/flag-hub/`: PASS (`7` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/flag-hub/`: PASS (**3/3 files, 16/16 tests** in `1.95 s`; `buildFlagHubUrl = 0.0081 ms/call`)
- `pnpm --filter @arcward/web build`: PASS (`1.40 s`, zero circular chunk/bundle regressions)
