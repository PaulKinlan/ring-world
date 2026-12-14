# 2026-12-14 — Fix `SEG_FADE_IN` / `SEG_FADE_OUT` `dampA` trench carving (`#6315`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/fix-6315-water-fade-in-damp`
- **Issue:** `Closes #6315`
- **PR:** `#6317`

## Root Cause Investigation

Reproduced on `/r/ranlel-vospe-donpos/ba-bil/78.483,72.992?t=0.229&look=92.4,-36.9&class=small&terrainVersion=2`:
- Around `L4(203,78)` (`s=[207872..208896], u=[79872..80896]`, `lake=1`, `lakeLevel=553.51 m`), uncarved `terrainVersion=2` base height is lower than the lake rim raised by `lakeAt` (`packages/worldgen/src/water/carve/valley.ts:866-880`).
- Along outflow `seg[116]` (`flags = SEG_FADE_IN | SEG_STREAM`, `hw = 3.0 m`), `evalSegmentsInBlock` (`valley.ts`) fades the segment's `raiseA` by `(1 - fade)` toward `base`, while previously keeping `dampA = 1` inside `d < hw`. Because `carveInSet` multiplies `lakeAt`'s `raiseA` by `(1 - dampA) = 0`, the fading outflow punched a `6 m`-wide, `~195 m`-deep trench across the raised lake rim (`maxJump = 216.7 m` on `L4(203,78)`, `187.8 m` on `L4(203,77)`).
- Mutual `dampA` between non-fading (`fade = 0`) adjacent raised segments (e.g. `(209920, 78848)` on `L4(204,77)`) is intentionally left out of `#6315` so `golden/1-dev/terrain.json` (`v1`) stays bit-identical and `tile-seg-kernel.wasm` keeps its single-accumulator streaming layout.

## Changes

1. **`packages/worldgen/src/water/carve/valley.ts`**:
   - Scale `dampA[m]` by `(1 - fade)` when `fade > 0`:
     `dampA[m] = fade > 0 ? baseDamp * (1 - fade) : baseDamp;`
2. **`packages/worldgen/src/water/carve/tile-wasm/tile-seg-kernel.wat`**, **`tile-seg-kernel.wasm`**, **`bytes.ts`**:
   - Applied the matching `(1 - fade)` damping scale before `$addContrib` when `fade > 0`, and rebuilt via `node packages/worldgen/src/water/carve/tile-wasm/build.ts` (`tile-seg-kernel.wasm`: `3350 bytes`, within the `4096`-byte synchronous compile budget; `build.ts --check` clean).
3. **`packages/worldgen/src/water/carve/carve.test.ts`**:
   - Added regression test `scales dampA by (1 - fade) on SEG_FADE_IN lake outflows (issue #6315, WASM/TS 0-ULP)` asserting `L4(203,78)` (`maxJump < 40`, outflow patch `maxOutflow < 15`) and `L4(203,77)` (`maxJump < 35`) with bit-exact WASM vs TS parity.

## Measurements & Verification

- **WASM bundle budget (`node packages/worldgen/src/water/carve/tile-wasm/build.ts --check`):**
  - `tile-gully-lake-kernel.wasm`: `3994 bytes (<= 4096)`
  - `tile-seg-kernel.wasm`: `3350 bytes (<= 4096)` (+32 B vs `3318 B` baseline)
- **`L4` chasm elimination (`ranlel-vospe-donpos`, `small`, `terrainVersion=2`):**
  - `L4(203,78)`: whole-tile `maxJump` reduced from `216.7 m` -> `34.04 m`; outflow patch (`vx=43..51, vy=0..8`) `maxOutflow = 9.68 m`.
  - `L4(203,77)`: whole-tile `maxJump` reduced from `187.8 m` -> `31.19 m`.
- **Stage 1 off-GPU checks (`d80e64d3a`):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` passed in `99 s` (`17/17` turbo tasks; `@arcward/worldgen:test:node` `176 passed | 1 skipped (177)`, `981 passed | 1 skipped (982)`; `golden/1-dev/terrain.json` `0` diffs; Part-1 off-GPU audit PASS).
- **Stage 2 full check:** `pnpm check --strict` run on final head commit (receipt posted on PR `#6317`).
