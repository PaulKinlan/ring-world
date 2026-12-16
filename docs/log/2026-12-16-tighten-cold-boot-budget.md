# 2026-12-16 — Tighten `COLD_BOOT_BUDGET_BYTES` to lock in `51.8 kB` gz `boot-features` (`#6865`)

## Summary

Measured the live `apps/web` Vite production build (`pnpm --filter @arcward/web build`) on `origin/main@eceb9a2ed` using the Node `gzipSync` budget evaluator in `tools/check/src/ratchets/bundle-budget.ts` and tightened `COLD_BOOT_BUDGET_BYTES` by **`29,000 B` gz** (`-23,000 B` on `bootFeaturesGz`, `-4,000 B` on `worldgenBootGz`, `-2,000 B` on `frame1DefaultPassesGz`):

| Metric | Raw bytes | Live Node `gzipSync` | Old ceiling | New ceiling | Headroom |
| --- | ---: | ---: | ---: | ---: | ---: |
| `initialHtmlAndPreloadGz` | — | `72,614 B` | `75,000 B` | `75,000 B` | `+3.29%` |
| `onboardingBootGz` | `174,112 B` | `47,596 B` | `50,000 B` | `50,000 B` | `+5.05%` |
| `bootFeaturesGz` | `167,030 B` | `51,834 B` | `78,000 B` | `55,000 B` | `+6.11%` |
| `worldgenBootGz` | `21,909 B` | `7,349 B` | `12,000 B` | `8,000 B` | `+8.86%` |
| `frame1DefaultPassesGz` | `668,234 B` | `186,026 B` | `198,000 B` | `196,000 B` | `+5.36%` |

## Files Modified

- `tools/check/src/ratchets/bundle-budget.ts`: tightened `COLD_BOOT_BUDGET_BYTES` ceilings and updated doc comments to `eceb9a2ed`.
- `tools/check/src/ratchets/ratchets.test.ts`: updated `COLD_BOOT_BUDGET_BYTES` ceiling bounds assertions (`bootFeaturesGz <= 55_000`, `worldgenBootGz <= 8_000`, `frame1DefaultPassesGz <= 196_000`).

## Verification

- `pnpm exec biome check tools/check/src/ratchets/bundle-budget.ts tools/check/src/ratchets/ratchets.test.ts`
- `pnpm --filter @arcward/tool-check test -- --run`
- `node tools/check/src/cli.ts` (`24/24` repo checks)
- `env -u CI pnpm check --strict --browser=none`
- `runPostBuildBundleBudget(REPO_ROOT, { requireDist: true })` against live `apps/web/dist`
