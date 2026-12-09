# perf(render): ocean-dolphins WebAssembly placement & packing kernel

- **Tool / Model:** Antigravity (`render-trees`, Claude)
- **Branch:** `antigravity/perf-wasm-render-ocean-dolphins-kernel`
- **Issue / Task:** `#9158` Step 3 (`Refs #736, #3111`) — zero-import WAT/WASM placement, 64-bit SplitMix64 pod hashing, and warm-frame packing kernel for `@arcward/render` `ocean-dolphins`

## What Changed

1. Added `packages/render/src/ocean-dolphins/wasm/ocean-dolphins-kernel.wat` (`1,889 B <= 4,096 B`, `0` WASM imports, static 1-page `(memory (export "mem") 1)` = `65,536 B`, fixed size with no dynamic growth):
   - `evalDolphinPod(cellS, cellU, centerS, centerU, circ)`: runs 64-bit SplitMix64 `mix64`/`u01` pod gating and echelon pod formation (`3..4` members with quadrant-folded `$sin`/`cos` pod headings and phase stagger) natively in `i64` registers (`0` per-cell `BigInt` allocations), emitting candidate slots into static `0..207 B` exchange memory.
   - `packOceanDolphins(anchorCount, cappedMax, wrappedCamS, camU, circ)`: scans flat linear-memory `anchorAbsS`/`anchorU`/`anchorProps` (`128` max anchors), computes wrap-safe circumferential deltas and smoothstep near/far fades (`3..10 m`, `416..640 m`), and packs `12` floats (`48 B` stride) directly into `packed[128 * 12]` with bounds/`NaN` guards.
2. Added `packages/render/src/ocean-dolphins/wasm/build.ts` + generated `bytes.ts` & compiled `ocean-dolphins-kernel.wasm` (**`1,889 B`**) with `--check` parity verification.
3. Added `packages/render/src/ocean-dolphins/wasm/runtime.ts` with pure-JS `B64_LOOKUP` decoder (zero `atob` / `Buffer`), per-scratch `WebAssembly.Instance` linear-memory views (`seedKeyU64`, `keepThresholdF64`, `candAbsS`, `candU`, `candProps`, `anchorAbsS`, `anchorU`, `anchorProps`, `packed`), pure-TS `ArrayBuffer` fallback matching the exact `14,336 B` layout when `WebAssembly` is missing or throws, and `setForceOceanDolphinsTsFallback` test toggle.
4. Hooked `packages/render/src/ocean-dolphins/placement.ts` (`createOceanDolphinsScratch`, `rebuildOceanDolphinsCache`, `packOceanDolphinsInto`) to share the linear-memory typed views directly (`0` edits to `pass.ts`, `ocean-dolphins.wgsl`, `index.ts`, or `packages/core`), eliminating per-anchor JS objects, per-cell `BigInt` allocations during cold rebuilds, and warm-frame heap allocations (`0`-ULP parity).
5. Added `packages/render/src/ocean-dolphins/wasm/wasm.test.ts` validating binary hygiene (`<= 4,096 B`, `0` imports, `1` static page, `build.ts --check` when `wat2wasm` is installed, `atob === undefined` decode, out-of-range/`NaN` bounds), `0`-ULP `Uint32Array` parity across `archipelago-v1`, `basalt-columns-v1`, `coral-atoll-v1`, `ring-v1`, Option B even (`6`) & odd (`3`) strips, seam crossing, low/high caps, dual interleaved scratches, and mid-stream TS toggle, `WebAssembly === undefined` / throwing `Module` fallback, and Rule-9 `measureBudget`.

## Measurements (`2026-12-09`)

- **WASM Binary Size:** `ocean-dolphins-kernel.wasm` = **`1,889 B`** (budget `<= 4,096 B`, `0` imports, `1` static memory page = `65,536 B`).
- **Checks on committed workspace:**
  - `node packages/render/src/ocean-dolphins/wasm/build.ts --check` -> PASS (`1,889 B <= 4,096 B`).
  - `biome check packages/render/src/ocean-dolphins` -> `Checked 8 files in 7ms. No fixes applied.`
  - `pnpm --filter @arcward/render run typecheck` -> `0` errors.
  - `pnpm --filter @arcward/render exec vitest run --project node` -> `259/259` files, `1,589/1,589` tests PASS:
    - `[ocean-dolphins-wasm] warmPack: WASM=0.60 us vs TS=10.86 us (18.22x), norm=0.60 us`
    - `[ocean-dolphins] CPU warm pack: ms=0.0093 normalised=0.0093 (factor=1.00)`
  - `node tools/check/src/cli.ts` -> `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build` -> built cleanly in `1.06s`.
