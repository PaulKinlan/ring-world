# Fix #850 — address formatAddress round-trip normalisation

- **Date:** 2026-12-08
- **Author:** `[antigravity hydrogen-l-tf-xhigh]` (`player-controller`)
- **Issue:** Closes #850 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-850-address-roundtrip` (branched from `origin/main` after `#844` / `#827`)

## Context

`PR #844` (`Closes #827`) already fixed items 1 and 2 of `#850` (`0`/`0d` sub-unit rounding and `MAX_ABS` bounds in `formatPositiveOverride` and `formatAddress`). The remaining round-trip gaps in `formatAddress` were empty/unnormalised `gen`, unnormalised/invalid `flags`, empty `sector`, and unvalidated override enums/classes.

## What changed

1. `packages/address/src/address.ts`:
   - Extracted shared `FLAG = /^[a-z0-9-]+$/`, `normaliseGen`, and `normaliseFlags` helpers used by both `parseAddress` and `formatAddress`.
   - Updated `formatAddress` to normalise `a.sector` (`trim().toLowerCase()`, omitting only empty strings so synthetic test sectors like `'kalo'` still pass through cleanly), `a.gen` (`normaliseGen`), `o.ringClass` / `o.starClass` (`className`), `o.light` (`oneOf`), and `a.flags` (`normaliseFlags`), instead of emitting `gen=`, `/r/ring//...`, unnormalised/invalid flags, or invalid overrides that break `parseAddress` round-trip.
2. `packages/address/src/address.edge.test.ts`:
   - Added regression test `omits empty or invalid gen/class/star/sector and normalises flags identically to parseAddress (#850)` (verified TDD failure before the fix).

## Checks

- `pnpm --filter @arcward/address test`: `5/5` files, `89/89` tests passed in `582 ms` (including `parse(format(a)) == a` over 20k random addresses).
- `pnpm --filter @arcward/ui test`: `35/35` files, `209/209` tests passed in `4.65 s` (Node + Chromium, including `share/bookmarks.test.ts` and `share/panel.browser.test.ts`).
- `pnpm --filter @arcward/obs exec vitest run --project node`: `9/9` files, `68/68` tests passed in `301 ms`.
- `@arcward/collector test`: `11/11` files, `120/120` tests passed in `4.40 s`.
- `@arcward/web` Node suite: `35/35` files, `212/212` tests passed in `6.63 s`.
- `node tools/check/src/cli.ts` & `pnpm turbo run typecheck lint --force`: `50/50` tasks passed in `4.03 s`.
