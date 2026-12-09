# perf(render): lagoon-manta WebAssembly placement & packing kernel

- **Tool / Model:** Antigravity (`render-trees`, Claude)
- **Branch:** `antigravity/perf-wasm-render-lagoon-manta-kernel`
- **Issue / Task:** `#9158` Step 1 (`Refs #736, #3111`) — zero-import WAT/WASM placement, 64-bit SplitMix64 cell hashing, and warm-frame packing kernel for `@arcward/render` `lagoon-manta`

## What Changed

1. Added `packages/render/src/lagoon-manta/wasm/lagoon-manta-kernel.wat` (`1,419 B <= 4,096 B`, `0` WASM imports, static 1-page `(memory (export "mem") 1)` = `65,536 B`, fixed size with no dynamic growth):
   - `evalLagoonCell(cellS, cellU, centerS, centerU, bedCenter, circ)`: executes 64-bit SplitMix64 `mix64`/`u01` hashing directly in native `i64` registers (zero per-cell `BigInt` allocations), emitting candidate slots into static `0..95 B` exchange memory.
   - `packLagoonMantas(anchorCount, cappedMax, wrappedCamS, camU, hoverH, circ)`: scans flat linear-memory `anchorAbsS`/`anchorU`/`anchorProps` (`128` max anchors) and packs `12` floats (`48 B` stride) directly into `packed[128 * 12]` with wrap-safe circumferential `floorMod` deltas, `smoothstep` distance fade, and out-of-range / `NaN` parameter guards.
2. Added `packages/render/src/lagoon-manta/wasm/build.ts` + generated `bytes.ts` & compiled `lagoon-manta-kernel.wasm` (**`1,419 B`**) with `--check` parity verification.
3. Added `packages/render/src/lagoon-manta/wasm/runtime.ts` with pure-JS `B64_LOOKUP` decoder (zero `atob` / `Buffer`), per-scratch `WebAssembly.Instance` linear-memory views (`seedKeyU64`, `keepThresholdF64`, `candAbsS`, `candU`, `candProps`, `anchorAbsS`, `anchorU`, `anchorProps`, `packed`), pure-TS `ArrayBuffer` fallback matching the exact `14,336 B` layout when `WebAssembly` is missing or throws, and `setForceLagoonMantaTsFallback` toggle.
4. Hooked `packages/render/src/lagoon-manta/placement.ts` (`createLagoonMantaScratch`, `rebuildLagoonMantaCache`, `packLagoonMantaInto`) to share the linear-memory typed views directly (`0` edits to `pass.ts`, `lagoon-manta.wgsl`, `index.ts`, or `packages/core`), eliminating per-anchor JS objects, per-cell `BigInt` allocations during cold rebuilds, and warm-frame heap allocations (`0`-ULP parity).
5. Added `packages/render/src/lagoon-manta/wasm/wasm.test.ts` validating binary hygiene (`<= 4,096 B`, `0` imports, `1` static page, `build.ts --check` when `wat2wasm` is installed, `atob === undefined` decode, out-of-range/`NaN` bounds), `0`-ULP `Uint32Array` parity across `coral-atoll-v1`, `archipelago-v1`, `braided-delta-v1`, `ring-v1`, Option B even (`6`) & odd (`3`) strips, seam crossing, dual interleaved scratches, and mid-stream fallback toggling, `WebAssembly === undefined` / throwing `Module` fallback, and Rule-9 `measureBudget`.

## Measurements (`2026-12-09`)

- **WASM Binary Size:** `lagoon-manta-kernel.wasm` = **`1,419 B`** (budget `<= 4,096 B`, `0` imports, `1` static memory page = `65,536 B`).
- **Checks on committed workspace:**
  - `node packages/render/src/lagoon-manta/wasm/build.ts --check` -> PASS (`1,419 B <= 4,096 B`).
  - `biome check packages/render/src/lagoon-manta` -> `Checked 8 files in 7ms. No fixes applied.`
  - `pnpm --filter @arcward/render run typecheck` -> `0` errors.
  - `pnpm --filter @arcward/render exec vitest run --project node` -> `259/259` files, `1,587/1,587` tests PASS:
    - `[lagoon-manta-wasm] warmPack: WASM=0.49 us vs TS=10.55 us (21.55x), norm=0.49 us`
    - `[lagoon-manta] CPU warm pack: ms=0.0152 normalised=0.0152 (factor=1.00)`
  - `node tools/check/src/cli.ts` -> `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build` -> built cleanly in `948ms`.
