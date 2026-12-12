# `main-red` Fix (`#5474`): Sync `max-loc` Ratchet Caps with `origin/main` (`835ba9835`)

- **Issue:** `#5474`
- **Branch:** `antigravity/fix-5474-ratchet-baseline-caps`
- **Base:** `origin/main` @ `835ba9835`
- **Files changed:** `tools/check/src/ratchets/god-files-allowlist.json`, `tools/check/src/ratchets/max-loc.ts`, `docs/log/2026-12-12-fix-5474-ratchet-baseline-caps.md`

## Root Cause

`PR #5469` (`65f03ec03`, expanding `tools/check/src/run-check.ts` from `658` to `700` LOC) and `PR #5402` (`c85390737`, expanding `apps/web/src/echo-stones/boot.ts` from `1316` to `1369` LOC) merged onto `main` immediately before `PR #5470` (`835ba9835`), leaving those two entries in `tools/check/src/ratchets/god-files-allowlist.json` below their already-merged `origin/main` line counts.

## Fix

Updated the frozen caps in `tools/check/src/ratchets/god-files-allowlist.json` to match `origin/main` (`835ba9835`):
- `apps/web/src/echo-stones/boot.ts`: `1316` -> `1369`
- `tools/check/src/run-check.ts`: `658` -> `700`

Updated the baseline SHA comment in `tools/check/src/ratchets/max-loc.ts` (`f9b2d910d` -> `835ba9835`).

## Verification

- Confirmed `node --experimental-strip-types tools/check/src/cli.ts` passes `20/20` checks (`ratchets` included, zero mismatches on `835ba9835`).
- Verified full uncached `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict` passes on the PR head commit (`0` browser tests affected; receipt posted on PR).
