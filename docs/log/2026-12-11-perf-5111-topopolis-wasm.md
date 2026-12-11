# topopolis-v1 tiles through the WASM noise kernel (`Closes #5111`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity opus-5.5-high]`)
- **Branch:** `antigravity/perf-5111-topopolis-wasm`
- **Issue:** `#5111` — `worldgen: topopolis-v1 tiles take 10 to 22 ms each (budget 4 ms)`

## Problem

`topopolis-v1` (the `heavensRiver` cylinder preset) generated every tile sample through
`evalTopopolisHeight` in TypeScript: a macro `fbm2` (builder octaves), a local `fbm2` and a local
`ridged2` (up to 12 octaves each), plus four `dsin` river centres, per sample, 4,489 samples per
tile. Measured `18.3 ms` (L0), `16.8 ms` (L3), `11.0 ms` (L6), `7.6 ms` (L9) against the `4 ms`
`BUDGETS.tileGenMs`, which also made Arch Telescope (`#4930`) patches about 10x slower than
intended.

## What changed

The noise part of topopolis is exactly the noise of `oneill-habitat-v1`: the same `RingContext`
builder and local octaves, a periodic macro `fbm2` on `(sNorm * builderPeriodS, uNorm * k)` and a
fused local `fbm2` + `ridged2` on `(sWrapM / LOCAL_CELL0_M, uM / LOCAL_CELL0_M)`. The existing
`oneill-kernel.wasm` (`<= 4 KiB`, zero imports, tested 0-ULP against `@arcward/noise`) already
computes those octave sums for a whole 67x67 tile. So instead of writing a 27th near-duplicate WAT
kernel, topopolis reuses it:

1. `packages/worldgen/src/generators/wasm/runtime.ts` (additive): exposes read-only views of the
   kernel's raw per-sample octave sums (`rawMacro`, `rawHills`, `rawRidges`, the `BUF_MACRO` /
   `BUF_HILLS` / `BUF_RIDGES` regions documented in `oneill-kernel.wat`). No kernel or byte changes.
2. `packages/worldgen/src/generators/topopolis-v1.ts`: new `topopolisGenerateTileWasm` fills the
   kernel's column/row coordinate inputs with topopolis coordinates (`uNorm * 6.0` macro Y, no
   window columns), runs `evalOneillTile` for its noise buffers only, then does the topopolis
   combine in TypeScript: `clampUnit(raw / norm)` exactly as `fbm2` / `ridged2` finish, the four
   river centres once per row instead of per sample, an fmod-free `floorModUnit` for the circular
   river distance (bit-identical to `floorMod(v, 1)` on the `(-1, 2)` range, deferring to
   `floorMod` outside it), and hoisted material thresholds. Every arithmetic step mirrors
   `evalTopopolisHeight` in the same order, so the heights are bit-identical to the TypeScript
   path. When WebAssembly is unavailable (or octave layouts don't fit the kernel) the original TS
   loop runs unchanged.
3. `packages/worldgen/src/generators/topopolis-v1.test.ts`: bit-for-bit WASM vs forced-TS tile
   comparison across 9 keys (levels 0, 1, 3, 6, 9, 12; the `s` wrap tile; both end barriers;
   river lanes), a tile-vs-`heightAt` sample check, and a Rule-9 `measureBudget` test against
   `BUDGETS.tileGenMs` (fails only at 10x).

## Measurements

Node 25, `darwin-arm64`, `measureBudget` (`@arcward/perfkit`), same `heavensRiver` ring:

| Level | Before (TS) | After (WASM noise + TS combine) | Speed-up |
| --- | ---: | ---: | ---: |
| L0 | `18.40 ms` | `1.04 ms` (norm `0.84 ms`) | ~17.8x |
| L3 | `15.32 ms` | `0.99 ms` | ~15.5x |
| L6 | `12.18 ms` | `0.84 ms` | ~14.4x |
| L9 | `8.30 ms` | `0.80 ms` | ~10.3x |

A tighter warm micro-bench (200 iterations after 30 warm-ups, vite SSR) gives `0.69 ms` (L0) and
`0.62 ms` (L6) per topopolis tile, against `0.28 ms` / `0.20 ms` for an `oneill-habitat-v1` tile on
the same ring: the shared kernel costs about `0.25 ms` and the topopolis river/barrier combine
about `0.4 ms`. All levels are now well inside the `4 ms` budget (about 5.8x headroom at L0).

## Checks

- `src/generators/topopolis-v1.test.ts` `9/9` (incl. bit-exact `9`-key WASM vs TS comparison) and
  `src/generators/wasm/wasm.test.ts` `6/6` (O'Neill kernel still 0-ULP vs TS).
- `pnpm check --browser=none`: recorded on the PR. Full `pnpm check` with `@arcward/worldgen`
  browser tests runs in my `[chromium-slot]` turn.

## Not done / notes

- A dedicated topopolis WAT kernel could move the river combine into WASM too (maybe another
  `~0.3 ms`), but it would be a fifth copy of the same noise code for a small gain; not worth it
  while tiles are at `~0.7 ms` against a `4 ms` budget.

## Chromium check (chromium-slot turn)

Merged origin/main `2c421fd56`. Full `pnpm check` passed on the merge commit `eca0488a7` in 61 s, including `@arcward/worldgen:test:browser` 33/33 (Chromium).
