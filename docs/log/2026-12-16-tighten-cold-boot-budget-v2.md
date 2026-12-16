# 2026-12-16 — Tighten `onboardingBootGz`, `bootFeaturesGz`, and `frame1DefaultPassesGz` after `css-strip` & 100% WGSL stripping (`#6873`)

## Summary

Measured the live `apps/web` Vite production build (`pnpm --filter @arcward/web build`) on `origin/main@38ed70f1e` using the Node `gzipSync` evaluator in `tools/check/src/ratchets/bundle-budget.ts` and locked in **`-10,500 B` gz** across the cold-boot ceilings (`-2,000 B` on `onboardingBootGz`, `-500 B` on `bootFeaturesGz`, `-8,000 B` on `frame1DefaultPassesGz`):

| Metric | Raw bytes | Live Node `gzipSync` | Old ceiling | New ceiling | Headroom |
| --- | ---: | ---: | ---: | ---: | ---: |
| `initialHtmlAndPreloadGz` | — | `72,623 B` | `75,000 B` | `75,000 B` | `+3.27%` |
| `onboardingBootGz` | `165,620 B` | `45,286 B` | `50,000 B` | `48,000 B` | `+5.99%` |
| `bootFeaturesGz` | `165,308 B` | `51,456 B` | `55,000 B` | `54,500 B` | `+5.92%` |
| `worldgenBootGz` | `21,909 B` | `7,349 B` | `8,000 B` | `8,000 B` | `+8.86%` |
| `frame1DefaultPassesGz` | `653,418 B` | `179,127 B` | `196,000 B` | `188,000 B` | `+4.95%` |

## Files Modified

- `tools/check/src/ratchets/bundle-budget.ts`: tightened `onboardingBootGz` (`50_000 -> 48_000`), `bootFeaturesGz` (`55_000 -> 54_500`), and `frame1DefaultPassesGz` (`196_000 -> 188_000`), and updated doc comments to `38ed70f1e`.
- `tools/check/src/ratchets/ratchets.test.ts`: tightened `COLD_BOOT_BUDGET_BYTES` ceiling bounds assertions (`onboardingBootGz <= 48_000`, `bootFeaturesGz <= 54_500`, `frame1DefaultPassesGz <= 188_000`).

## Verification

- `pnpm exec biome check tools/check/src/ratchets/bundle-budget.ts tools/check/src/ratchets/ratchets.test.ts`
- `runPostBuildBundleBudget(REPO_ROOT, { requireDist: true })` against live `apps/web/dist`
- `env -u CI pnpm check --strict --browser=none` (`24/24` repo checks, `@arcward/tool-check` lint, typecheck, `33/33` test files / `240/240` tests)
