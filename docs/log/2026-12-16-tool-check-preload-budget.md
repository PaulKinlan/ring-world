# Session log: tighten cold-boot initialHtmlAndPreloadGz & preload item ratchet (#6943)

- **Date:** 2026-12-16
- **Issue:** #6943 (Refs #5374)
- **Branch:** `antigravity/tool-check-preload-budget-6943`

## Summary

1. Tightened `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` in `tools/check/src/ratchets/bundle-budget.ts` from `75,000 B` gz to `72,500 B` gz (`-2,500 B` gz ceiling reduction).
2. Added `MAX_INITIAL_PRELOAD_ASSETS = 8` (and optional `budgets.initialPreloadAssets` override) in `tools/check/src/ratchets/bundle-budget.ts` so `checkBundleBudget` fails if cold-boot `index.html` references more than `8` initial `<script>` / `<link>` assets.
3. Updated `tools/check/src/ratchets/ratchets.test.ts` to assert `initialHtmlAndPreloadGz <= 72_500`, `MAX_INITIAL_PRELOAD_ASSETS <= 8`, and fail behavior when `9` preload items are present.

## Live `apps/web/dist` measurements (`origin/main@29035e80f`)

Built with `pnpm --filter @arcward/web build`:

| Metric | Measured | Ceiling | Headroom |
| --- | --- | --- | --- |
| `initialPreloadAssets` | `7` items | `8` items | `1` item |
| `initialHtmlAndPreloadGz` | `71,117 B gz` | `72,500 B gz` | `1,383 B gz` |
| `onboardingBootGz` | `46,415 B gz` | `48,000 B gz` | `1,585 B gz` |
| `bootFeaturesGz` | `51,425 B gz` | `54,500 B gz` | `3,075 B gz` |
| `worldgenBootGz` | `7,348 B gz` | `8,000 B gz` | `652 B gz` |
| `frame1DefaultPassesGz` | `180,300 B gz` | `188,000 B gz` | `7,700 B gz` |

Initial `<script>` / `<link>` breakdown (`71,117 B gz` total):
`boot-shell-C45eRZn_.js` (`64,779 B`), `_virtual_arcward-flag-manifest-5wxeX2zM.js` (`2,555 B`), `index.html` (`1,231 B`), `preload-helper-DPx3oCTm.js` (`904 B`), `main-CIfaIJ8d.js` (`686 B`), `modulepreload-polyfill-D23SAhBl.js` (`448 B`), `json-CuCoQ5yb.js` (`306 B`), `rolldown-runtime-Bi-D_2cA.js` (`208 B`).
