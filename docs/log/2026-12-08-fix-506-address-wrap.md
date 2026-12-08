# 2026-12-08 — Fix `wrapT` negative day fraction and repeated `?flags=` parsing (`#506`)

Tool / model: Antigravity (`gemini-4-neon`), swarm worker `waterfalls`.
Issue: `#506` (`bug(address): formatAddress wrapT emits negative t on negative input and parseAddress drops repeated flags params`)
Branch: `antigravity/fix-506-address-wrap`

## Changes

- `packages/address/src/address.ts`:
  - Updated `wrapT(t)` to `(((Math.round(t * 1000) % 1000) + 1000) % 1000) / 1000` (matching `wrapHeading`), wrapping negative day fractions cleanly into `[0, 1)` without `-0` so `formatAddress` -> `parseAddress` always round-trips.
  - Updated `parseAddress` flag extraction to read `query.getAll('flags').flatMap((v) => v.split(','))` so repeated `?flags=a&flags=b` query parameters are preserved alongside comma-separated lists.
- `packages/address/src/address.test.ts`:
  - Added regression tests covering negative `t` wrapping (`-0.25`, `-1.25`, `-0.0001`, `-1`, verifying `+0` and round-trip) and repeated `?flags=` query parameters.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `@arcward/address` `typecheck`, `lint` (14 files, 0 issues), and `test`: **5/5 files, 84/84 tests passed** (`613 ms`, including 20k random round-trip + negative `t` and repeated `?flags=` regression tests).
