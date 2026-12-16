# 2026-12-16 — `fix(a11y,tool-check)` Fix Final `forced-colors` Specificity Bug and Ratchet `pr-quality-guards` Allowlists (`#6835`, `Refs #5374`)

- **Branch:** `antigravity/ratchet-pr-quality-guards-6835`
- **Base:** `origin/main@9416e52af`
- **Issue:** `#6835`
- **Role:** `[antigravity worker]`

## Summary

1. **`apps/web/src/flight-deck/ui.ts`:**
   - Added `.aw-fd-close:hover` (`ButtonFace` / `ButtonText` / `Highlight`, zero `!important`) inside `@media (forced-colors: active)` so the higher-specificity hover rule no longer overrides forced-colors button styling.
2. **`tools/check/src/pr-quality-guards.ts` & `pr-quality-guards.test.ts`:**
   - Emptied 3 legacy allowlists to `{}`:
     - `LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST`: `11` -> `0` entries
     - `LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST`: `47` -> `0` entries (`161` -> `0`)
     - `LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST`: `28` -> `0` entries
   - Tightened remaining 3 allowlists to exact live counts on `origin/main@9416e52af`:
     - `LEGACY_MISSING_VIEWPORT_PASSES`: `79` files (`84` blocks) -> `22` files (`26` blocks)
     - `LEGACY_ENCODE_PERF_NOW_ALLOWLIST`: `18` files (`92` calls) -> `8` files (`24` calls)
     - `LEGACY_RING_GEN_ALLOWLIST`: `15` files (`16` refs) -> `12` files (`13` refs)
   - Added ratchet assertions in `tools/check/src/pr-quality-guards.test.ts` pinning all 5 emptied allowlists at length `0`.

## Stage-1 Off-GPU Checks (`0` Chromium)

- `@arcward/tool-check`, `@arcward/web` Node tests + typecheck + Biome + `node tools/check/src/cli.ts`: run on Stage-1 commit (`pending` before push).
