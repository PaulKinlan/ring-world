# Log: address — preserve `generator` override in `parseAddress` / `formatAddress` (#5925)

**Date:** 2026-12-13  
**Issue:** #5925 (`bug`, `size-S`, `found`)  
**Branch:** `antigravity/fix-5925-address-generator-override` (from `origin/main` `dcfee87ef`)  
**Agent:** `[antigravity gemini-4-hydrogen]` (`render-terrain`)

## Root cause

`packages/core/src/ring-spec.ts` defines `RingOverrides.generator?: WorldGeneratorId` (default `DEFAULT_WORLD_GENERATOR = 'ring-v1'`), and `packages/ringspec/src/presets.ts` uses `oneill-habitat-v1`, `oneill-banded-v1`, and `topopolis-v1` on the O'Neill cylinder presets. `parseAddress` and `formatAddress` in `packages/address/src/address.ts` had no handler for the `generator` query parameter, causing shared links to cylinders (and other custom generator worlds) to drop `generator` and open on default `ring-v1`.

## Changes

- `packages/address/src/address.ts`:
  - Imported `DEFAULT_WORLD_GENERATOR` (`'ring-v1'`) from `@arcward/core`.
  - In `parseAddress`, parsed `query.get('generator')` via `className(...)` (`/^[a-z][a-z0-9-]*$/`, max 64 chars) so all known (`oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, `ring-v1`) and open generator ids are accepted and malformed values are dropped cleanly; omitted when equal to `DEFAULT_WORLD_GENERATOR` (`'ring-v1'`).
  - In `formatAddress`, emitted `generator=<id>` right after `bands` and before `flags`, validating with `className(...)` and omitting `DEFAULT_WORLD_GENERATOR` (`'ring-v1'`) so legacy open-ring links remain unchanged.
- `packages/address/src/address.test.ts`:
  - Added tests for `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, and custom open generator ids on `/r/` and `/w/`.
  - Added tests verifying default `'ring-v1'` is omitted by both `parseAddress` and `formatAddress`, and malformed inputs are safely dropped.
  - Updated canonical parameter-order test (`bands` -> `generator` -> `flags`) and added `generator` coverage to the 20,000-address random round-trip test.
- `docs/design/07-world-addresses.md`:
  - Documented `ends`, `bands`, and `generator` in the Configured worlds override table.

## Verification

- `pnpm --filter @arcward/address test`: `6/6` test files, `143/143` tests passed (including `20,000` round-trip fuzz in `335 ms`).
- Off-GPU strict workspace check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on `e1c250b39`): `pnpm check passed on e1c250b39 in 84 s` (`repo checks`: `23/23` `4.3 s`, `17/17` uncached tasks `79.3 s` incl. `@arcward/address:test:node` `6/6` / `143/143`, `@arcward/web:test:node` `430/430` / `2520/2520`, `bundle-budget: passed`).
