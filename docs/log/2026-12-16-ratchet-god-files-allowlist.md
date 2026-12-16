# 2026-12-16 — Ratchet `god-files-allowlist.json` to exact live LOC (`#6837`)

## Summary

Regenerated `tools/check/src/ratchets/god-files-allowlist.json` from the live `countLinesFast` and `isExemptFile` logic in `tools/check/src/ratchets/max-loc.ts` on `origin/main@9416e52af` (with `apps/web/src/flight-deck/ui.ts` temporarily kept at `685` during Stage-1 to stay disjoint from `PR #6836` (`679 -> 682` LOC), to be tightened to exact live LOC on merge in Stage-2).

## Audit Metrics (`origin/main@9416e52af`)

- Allowlist entries: `574 -> 531` (`-43` entries removed)
  - `4` deleted files removed:
    - `apps/web/src/survival/field-hud.ts` (was `904`)
    - `apps/web/src/survival/progression.ts` (was `1234`)
    - `packages/noise/src/wasm/runtime.ts` (was `1228`)
    - `packages/sim/src/ecology/wasm/index.ts` (was `648`)
  - `39` files that refactored to `<= 600` LOC graduated out of god-file status
- `139` remaining god-files tightened down to exact live LOC (`-8,589` LOC slack tightened in Stage-1, `43,966` total cap LOC removed across deleted, graduated, and tightened entries)
- Updated `LEGACY_GOD_FILE_LOC_CAPS` doc-comment baseline SHA in `tools/check/src/ratchets/max-loc.ts` (`835ba9835 -> 9416e52af`)

## Verification (Stage-1 off-GPU, 0 Chromium)

- `pnpm --filter @arcward/tool-check test`
- `pnpm exec biome check tools/check/src/ratchets/god-files-allowlist.json tools/check/src/ratchets/max-loc.ts`
- `node tools/check/src/cli.ts` (`24/24` repo checks)
- `env -u CI pnpm check --strict --browser=none`
