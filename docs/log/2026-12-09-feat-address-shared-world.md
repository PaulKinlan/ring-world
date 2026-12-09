# 2026-12-09 — `feat(address)`: parse & format `/w/<ring>[/<sector>[/<x>,<y>]]` shared-world addresses

**Tool / model:** `[antigravity gemini-4-neon]` (agent `scale-specs`)

## What was done

Implemented Multiplayer Phase-1 shared-world address support in `@arcward/address` per accepted decision `docs/decisions/2026-12-08-shared-world-address.md` (MP5) and `docs/design/07-world-addresses.md`:

- **`packages/address/src/address.ts`:**
  - `parseAddress(pathAndQuery)` now accepts both `/r/<ring>[/<sector>[/<x>,<y>]][?query]` (untouched generated ring) and `/w/<ring>[/<sector>[/<x>,<y>]][?query]` (canonical shared world), including full URLs, trailing slashes, percent-encoded / non-ASCII ring names, all query parameters, and identical structural validation.
  - `/w/` links return `{ ring, shared: true, ... }`; `/r/` links continue to omit `shared` (`{ ring, ... }`), preserving 100% backward compatibility with all existing callers and `.toEqual(...)` assertions.
  - `formatAddress(a)` emits `/w/...` when `a.shared === true` (strict boolean guard so non-boolean truthy runtime values safely default to `/r/...`) and `/r/...` when omitted or `false`.
  - Added pure conversion helpers (`isSharedAddress`, `toSharedAddress`, `toUntouchedAddress`, `toggleSharedAddress`) for one-click `/r/` <-> `/w/` switching at the same spot without mutating inputs.
- **`packages/address/src/index.ts` & `packages/address/README.md`:** Exported and documented the new `/w/` syntax and shared-world helpers.
- **`packages/address/src/address.test.ts` & `packages/address/src/address.edge.test.ts`:**
  - Added dedicated `/w/` parse/format/error/non-ASCII/full-URL tests, helper switching tests, and malformed `shared` / `/w/` edge-case tests.
  - Extended the 20,000-address randomized round-trip suite (`parseAddress(formatAddress(a)) == a`) to cover both `/r/` and `/w/` addresses.

## Note for downstream follow-up

- `apps/web/src/world.ts` (`addressFromView`) currently preserves `base.gen` but not `base.shared`; wiring `if (base.shared === true) a.shared = true` + the 1-click `/r/` <-> `/w/` UI toggle belongs in a separate `apps/web` PR once `/w/` session state is wired.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (all 13 repo checks)
- `pnpm exec biome check packages/address/src/`: PASS (`12` files, `0` issues)
- `pnpm --filter @arcward/address test`: PASS (`5/5` files, `105/105` tests, `921 ms`; 20k `/r/` + `/w/` round-trips in `349 ms`; `featureName` 1,000 names in `0.62 ms` vs `5 ms` budget)
- Cross-package `typecheck` (`@arcward/core`, `@arcward/address`, `@arcward/obs`, `@arcward/sim`, `@arcward/ui`, `@arcward/collector`, `@arcward/web`): PASS (`0` errors)
- Downstream address tests: `@arcward/collector` `src/og/moderate.test.ts` (`6/6`), `@arcward/ui` `theodolite.test.ts` (`6/6`), `@arcward/web` `src/world.test.ts` (`10/10`) — all PASS
