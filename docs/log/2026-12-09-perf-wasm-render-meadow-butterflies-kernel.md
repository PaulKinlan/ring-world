# perf(render): meadow-butterflies WebAssembly placement & packing kernel

- **Tool / Model:** Antigravity (`render-trees`, Claude)
- **Branch:** `antigravity/perf-wasm-render-meadow-butterflies-kernel`
- **Issue / Task:** `#9243` Step 1 (`Refs #736, #3111`) — zero-import WAT/WASM placement, 64-bit SplitMix64 hashing, partial selection sort, and warm-frame packing kernel for `@arcward/render` `meadow-butterflies`

## What Changed

1. Added `packages/render/src/meadow-butterflies/wasm/meadow-butterflies-kernel.wat` (`1,955 B <= 4,096 B`, `0` WASM imports, static 1-page `(memory (export "mem") 1)` = `65,536 B`, fixed size with no dynamic growth):
   - `checkButterflyCell(cs, cu)`: runs native `i64` SplitMix64 `mix64`/`u01` cell spawn check without allocating `BigInt`s, storing `curHCell` when accepted.
   - `evalButterflyCell(...)`: validates finite height probes and meadow slope `<= 0.35`, computes 2..4 butterfly candidates with deterministic native `i64` hashes (`hoverHM`, `wanderRadiusM`, `wingspanM`, `phase`, `flapSpeed`, `species`, `headingRad`, `meanderSpeed`) into static `32..223 B`.
   - `packButterflies(recordCount, cap, camAbsS, camU, circ)`: gathers records within `95 m`, executes exact Float32 partial selection sort when `candidateCount > cap`, and packs sorted `12`-float (`48 B` stride) instances into `packed[144 * 12]` with bounds/`NaN` guards.
2. Added `packages/render/src/meadow-butterflies/wasm/build.ts` + generated `bytes.ts` & compiled `meadow-butterflies-kernel.wasm` (**`1,955 B`**) with `--check` parity verification.
3. Added `packages/render/src/meadow-butterflies/wasm/runtime.ts` with pure-JS `B64_LOOKUP` decoder (zero `atob` / `Buffer`), per-scratch `WebAssembly.Instance` linear-memory views (`seedBigU64`, `curHCellU64`, `spawnThresholdF64`, `maxPerCellI32`, `candAbsS`, `candU`, `candProps`, `anchorAbsS`, `anchorU`, `anchorProps`, `sortIdx`, `sortDistSq`, `packed`), pure-TS `ArrayBuffer` fallback matching the exact `23,296 B` layout when `WebAssembly` is missing or throws, and `setForceMeadowButterfliesTsFallback` toggle.
4. Hooked `packages/render/src/meadow-butterflies/placement.ts` (`createMeadowButterfliesScratch`, `packMeadowButterfliesInto`) to bind `packed`, `sortIdx`, and `sortDistSq` directly to linear memory and sync `scratch.records` on cold rebuilds (`0` edits to `pass.ts`, `meadow-butterflies.wgsl`, `index.ts`, or `packages/core`), eliminating per-cell `BigInt` churn and warm-frame allocations (`0`-ULP parity).
5. Added `packages/render/src/meadow-butterflies/wasm/wasm.test.ts` validating binary hygiene (`<= 4,096 B`, `0` imports, `1` static page, `build.ts --check` when `wat2wasm` is installed, `atob === undefined` decode, out-of-range/`NaN` bounds), `0`-ULP `Uint32Array` & `Object.is` record parity across `terraced-garden-v1` (seam wrap + `low`/`high` selection sort), `cloud-forest-v1` (`NaN` holes + negative `u`), `coastal-plain-v1`, Option B even (`6`) & odd (`3`) strips, dual interleaved scratches, and mid-stream TS toggle, `WebAssembly === undefined` / throwing `Module` fallback, and Rule-9 `measureBudget`.

## Measurements (`2026-12-09`)

- **WASM Binary Size:** `meadow-butterflies-kernel.wasm` = **`1,955 B`** (budget `<= 4,096 B`, `0` imports, `1` static memory page = `65,536 B`).
- **Checks on committed workspace:**
  - `node packages/render/src/meadow-butterflies/wasm/build.ts --check` -> PASS (`1,955 B <= 4,096 B`).
  - `biome check packages/render/src/meadow-butterflies` -> `Checked 8 files in 8ms. No fixes applied.`
  - `pnpm --filter @arcward/render run typecheck` -> `0` errors.
  - `pnpm --filter @arcward/render exec vitest run --project node` -> `259/259` files, `1,589/1,589` tests PASS:
    - `[meadow-butterflies-wasm] warmPack: WASM=11.23 us vs TS=34.35 us (3.06x), norm=11.23 us`
    - `cpu.meadow-butterflies warm pack: 0.0197 ms raw (0.0197 ms norm, factor=1.00)`
  - `node tools/check/src/cli.ts` -> `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build` -> built cleanly in `1.06s`.
