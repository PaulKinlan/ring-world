# 2026-12-09 — `contract(core/address)`: add optional `shared` flag to `WorldAddress`

**Tool / model:** `[antigravity gemini-4-neon]` (agent `scale-specs`)

## What was done

- Added optional `shared?: boolean` to `WorldAddress` in `packages/core/src/address.ts` as a strictly additive, backward-compatible contract update required by accepted decision `docs/decisions/2026-12-08-shared-world-address.md` (MP5) and noted in `docs/decisions/2026-12-08-sector-word-encoding.md`:
  - `shared: true` identifies a ring's canonical shared world (`/w/<ring>/...`).
  - Omitted (or `false`) identifies the untouched generated ring (`/r/<ring>/...`), preserving 100% compatibility with all existing callers and `.toEqual(...)` assertions.
- Unblocks the Multiplayer Phase-1 `@arcward/address` `/w/` implementation PR (`parseAddress` / `formatAddress` + `/r/` <-> `/w/` toggle helpers) and downstream `apps/web` / `apps/collector` shared-world routing.

## Checks

- `node tools/check/src/cli.ts`: PASS (all 13 repo checks)
- `pnpm exec biome check packages/core/src/address.ts`: PASS (`1` file, `0` issues)
- `pnpm --filter @arcward/core test`: PASS (`13/13` files, `109/109` tests, `559 ms`)
- Cross-package `typecheck` (`@arcward/core`, `@arcward/address`, `@arcward/obs`, `@arcward/sim`, `@arcward/ui`, `@arcward/collector`, `@arcward/web`): PASS (`0` errors)
