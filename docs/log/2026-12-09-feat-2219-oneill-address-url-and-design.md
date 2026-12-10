# 2026-12-09 — `#2219` O'Neill Cylinder URL Overrides (`?ends`, `?bands`) & Design Section 36

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Branch:** `antigravity/feat-2219-oneill-address-url-and-design` (branched from `origin/main` `73f5841636a2c5ca10d7e68de924fe83a34a49a4`, `Refs #2219`)
- **Open-PR overlap check:** Verified `0` overlap with `#3702` (`apps/web/src/skeleton/wire.ts`) and all other active PRs (`packages/address`, `apps/web/src/world.test.ts`, `docs/design/36-oneill-cylinders.md`, `docs/design/README.md`).

## 1. Changes Implemented

- **`packages/address/src/address.ts`:**
  - Imported `DEFAULT_RING_BANDS`, `DEFAULT_RING_ENDS`, and `type RingEnds` from `@arcward/core`.
  - Added `?ends=rim|caps` parsing (`parseAddress`) and canonical formatting (`formatAddress`), omitting default `'rim'`.
  - Added `parseBands()` for `?bands=<1 | even 2..12>` parsing and canonical formatting in fixed override order (`class, radius, width, light, day, g, ocean, star, ends, bands`, then `flags`), omitting default `1` and dropping odd, non-integer, negative, zero, or out-of-range (`> 12`) values cleanly.
- **`packages/address/src/address.test.ts` & `packages/address/src/address.edge.test.ts`:**
  - Added unit tests for `?ends=rim|caps` & `?bands=<1 | even 2..12>` parsing, default omission (`/r/amber-hollow?ends=rim&bands=1` matches `/r/amber-hollow`), `/w/...` formatting, canonical parameter order, malformed/out-of-range rejection on both `parseAddress` and `formatAddress`, and `ends` / `bands` coverage inside the `20,000`-iteration `parseAddress(formatAddress(a)) == a` round-trip test.
- **`apps/web/src/world.test.ts`:**
  - Verified end-to-end flow from `parseAddress('/r/cyl-habitat?...&ends=caps&bands=6')` through `buildRing` (`ringSpecFromName`) -> `spec.ends === 'caps'`, `spec.bands === 6`, `spec.circumferenceM === 20_480`, canonical `formatAddress`, and verified `?ends=rim&bands=1` produces the exact default open ring cleanly.
- **`docs/design/36-oneill-cylinders.md` & `docs/design/README.md`:**
  - Documented the implemented parametric closed-cylinder architecture (`RingEnds`, `bands`, `generator`, `CYLINDER_CIRC_QUANTUM_M = 4_096`, `cylinderPresets`, `@arcward/address` URL overrides, and analytic end-cap / banded rendering & worldgen modules) using strictly original Arcward terminology (`0` external IP terms), and registered section 36 in `docs/design/README.md`.

## 2. Verification Protocol Run After Final File Edit

- `biome check --vcs-enabled=false` on the `4` edited `.ts` files
- `pnpm --filter @arcward/address exec tsc -p tsconfig.json --noEmit` & `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`
- `pnpm --filter @arcward/address test`
- `pnpm --filter @arcward/ringspec exec vitest run --project node`
- `pnpm --filter @arcward/web exec vitest run --project node src/world.test.ts`
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web build`
- Clean `7`-file scope check, `expect(` delta (`EXPECT_REM=0`), `0` `#8544` IP additions across diff and new files, `0` banned test tokens, and `git merge-tree --write-tree origin/main HEAD` (`MT_MAIN_RC=0`).
