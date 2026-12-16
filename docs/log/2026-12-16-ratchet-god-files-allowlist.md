# 2026-12-16 — Ratchet `god-files-allowlist.json` to exact live LOC (`#6837`)

## Summary

Regenerated `tools/check/src/ratchets/god-files-allowlist.json` from the live `countLinesFast` and `isExemptFile` logic in `tools/check/src/ratchets/max-loc.ts` on `origin/main@c05138cf8` with `0` slack across every non-exempt source file in `apps/`, `packages/`, and `tools/`.

## Audit Metrics (`origin/main@c05138cf8`)

- Allowlist entries: `574 -> 531` (`-43` entries removed)
  - `4` deleted files removed:
    - `apps/web/src/survival/field-hud.ts` (was `904`)
    - `apps/web/src/survival/progression.ts` (was `1234`)
    - `packages/noise/src/wasm/runtime.ts` (was `1228`)
    - `packages/sim/src/ecology/wasm/index.ts` (was `648`)
  - `39` files that refactored to `<= 600` LOC graduated out of god-file status
- `140` remaining god-files tightened down to exact live LOC (`-8,714` LOC slack tightened on remaining entries; `522,380 -> 478,289` total cap LOC, `-44,091` cap LOC overall)
  - Includes `apps/web/src/flight-deck/ui.ts` (`685 -> 682`), `tools/check/src/pr-quality-guards.ts` (`1067 -> 941`), and `tools/check/src/hud-z-ladder.ts` (`621 -> 614`)
- Updated `LEGACY_GOD_FILE_LOC_CAPS` doc-comment baseline SHA in `tools/check/src/ratchets/max-loc.ts` (`835ba9835 -> c05138cf8`)

## Verification

- Stage-1 (`0` Chromium, `5a36db971`): `env -u CI pnpm check --strict --browser=none` passed in `11 s` (`24/24` repo checks, `@arcward/tool-check` `33/33` test files / `238/238` tests, `biome check`).
- Stage-2 (`origin/main@c05138cf8` merged in): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check`.
