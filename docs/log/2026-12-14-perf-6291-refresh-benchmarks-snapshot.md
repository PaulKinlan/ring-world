# Log: Refresh Public `/benchmarks` Snapshot (#6291)

- **Issue:** #6291 (`perf`, `found`, `size-S`)
- **Branch:** `antigravity/perf-6291-refresh-benchmarks-snapshot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`4fa1001d1`)

## Scope

1. Run full Node logic benchmarks (`bench:logic`) on `origin/main@4fa1001d1` into an external `/tmp/logic-ledger.json` artifact (`0` parity failures).
2. Measure current cold-boot gzip weights (`initialHtmlAndPreloadGz`, `onboardingBootGz`) from `apps/web/dist` and append the `2026-12-14` cold-boot + LoAF milestone point to `HISTORICAL_COLD_BOOT_POINTS` in `tools/bench/src/public-export/build.ts`.
3. Regenerate and verify `docs/perf/public-benchmarks-snapshot.json` via `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger /tmp/logic-ledger.json` and `--check` within `<= 64 KiB` raw / `<= 16 KiB` gzip.
4. Run full `pnpm check --strict` on exact commit head.

## Measurements

_Pending measurement._
