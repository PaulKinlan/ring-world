# perf(render): glacier-calving WebAssembly placement & packing kernel

- **Tool / Model:** Antigravity (`render-trees`, Claude)
- **Branch:** `antigravity/perf-wasm-render-glacier-calving-kernel`
- **Issue / Task:** `#9158` Step 2 (`Refs #736, #3111`) — zero-import WAT/WASM placement, cliff slope evaluation, and warm-frame packing kernel for `@arcward/render` `glacier-calving`

## What Changed

1. Added `packages/render/src/glacier-calving/wasm/glacier-calving-kernel.wat` (`1,329 B <= 4,096 B`, `0` WASM imports, static 1-page `(memory (export "mem") 1)` = `65,536 B`, fixed size with no dynamic growth):
   - `evalGlacierSpawn(seedLo, isWrap, iu, cellCenterS, cellCenterU, cellSizeM, circ, effectiveSpawn)`: evaluates deterministic 32-bit cell spawn hash and computes jittered `(candAbsS, candAbsU)` into `0..15 B`.
   - `commitGlacierCliff(...)`: verifies finite neighbor heights & tidewater fjord contact (`minNeighbor <= 1.5 m`), computes 2-step terrain gradient & cliff slope (`gradS`, `gradU`, overflow-safe `slope >= minSlope`), normalizes seaward plume vectors, evaluates height/width/surge/phase hashes, and stores anchor `0..1023` into flat linear memory (`64..49215 B`).
   - `packGlacierAnchors(anchorCount, maxInstances, camS, camU, circ, maxDistM)`: wraps deltas on `[ -C/2, +C/2 )`, filters within `maxDistM`, and packs `12` floats per visible instance (`48 B` stride) into `out[96 * 12]` (`49216..53823 B`) with bounds/`NaN` guards.
2. Added `packages/render/src/glacier-calving/wasm/build.ts` + generated `bytes.ts` & compiled `glacier-calving-kernel.wasm` (**`1,329 B`**) with `--check` parity verification.
3. Added `packages/render/src/glacier-calving/wasm/runtime.ts` with pure-JS `B64_LOOKUP` decoder (zero `atob` / `Buffer`), per-cache `WebAssembly.Instance` linear-memory views (`candCoordsF64`, `anchorAbsS`, `anchorAbsU`, `anchorProps`, `out`), pure-TS `ArrayBuffer` fallback matching the exact `53,824 B` layout when `WebAssembly` is missing or throws, and `setForceGlacierCalvingTsFallback` test toggle.
4. Hooked `packages/render/src/glacier-calving/placement.ts` (`GlacierCalvingCellCache`, `packGlacierCalvingInto`) to store anchors in the linear-memory typed views directly (`0` edits to `pass.ts`, `glacier-calving.wgsl`, `index.ts`, or `packages/core`), preserving `0`-probe warm cache & `0`-ULP Float32 parity.
5. Added `packages/render/src/glacier-calving/wasm/wasm.test.ts` verifying binary hygiene (`<= 4,096 B`, `0` imports, `1` static page, `build.ts --check` when `wat2wasm` is installed, `atob === undefined` decode, out-of-range/`NaN` bounds), `0`-ULP `Uint32Array` parity across `glacial-icecap-v1` seam wrap, `alpine-fjord-v1`, selective `ring-v1`, Option B even (`6`) & odd (`3`) strips, low/high instance caps, dual interleaved caches, mid-stream WASM <-> TS toggling, `WebAssembly === undefined` / throwing `Module` fallback, and Rule-9 `measureBudget`.

## Measurements (`2026-12-09`)

- **WASM Binary Size:** `glacier-calving-kernel.wasm` = **`1,329 B`** (budget `<= 4,096 B`, `0` imports, `1` static memory page = `65,536 B`).
- **Checks on committed workspace:**
  - `node packages/render/src/glacier-calving/wasm/build.ts --check` -> PASS (`1,329 B <= 4,096 B`).
  - `biome check packages/render/src/glacier-calving` -> `Checked 8 files in 7ms. No fixes applied.`
  - `pnpm --filter @arcward/render run typecheck` -> `0` errors.
  - `pnpm --filter @arcward/render exec vitest run --project node` -> `259/259` files, `1,589/1,589` tests PASS:
    - `[glacier-calving-wasm] warmPack: WASM=0.52 us vs TS=1.67 us (3.22x), norm=0.52 us`
  - `node tools/check/src/cli.ts` -> `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build` -> built cleanly in `1.04s`.
