# 2026-12-09 — WAT/WASM Thermal Plumes Seeded Generation & GPU Packing Kernel (`Refs #736`)

**Agent / model:** Antigravity swarm worker `light` (Gemini Pro Next)
**Branch:** `antigravity/perf-wasm-render-thermal-plumes-kernel`

## What changed

Replaced the per-frame seeded ambient thermal plume generation (`generateSeededThermalPlumesInto`) and camera-relative uniform/storage buffer packing (`packThermalPlumesInto`) hot paths in `packages/render/src/thermal-plumes/plumes.ts` with a self-contained, zero-import hand-written WebAssembly (WAT) kernel while preserving automatic pure-TS fallback when `WebAssembly` is unavailable or `|yaw|, |pitch| >= 1e9`.

### Files owned & touched

- `packages/render/src/thermal-plumes/wasm/plumes-kernel.wat` — hand-written WAT kernel with static 1-page linear memory (`64 KiB`, `0` `memory.grow`, `0` imports):
  - `generateSeededPlumes`: 9x9 cell grid hashing (`$mixHashU32` with hoisted `seed32 ^ imul(cellS, 0x27d4eb2d)`, exact uint32 threshold `1803886265` for `prob >= 0.42`, exact power-of-two `0x1p-32` / `0x1.70a3d70a3d70ap-33` scaling, trap-free `$toI32` matching JS `ToInt32` for arbitrary `|cellU| >= 2^31`, wrap-safe ring distance cull, O'Neill `ends === 'caps'` height limit, and zero-alloc nearest-`cap` insertion sort into interleaved stride-8 `Float64Array` `GEN_OUT @ 0..767`).
  - `packThermalPlumes`: reads interleaved stride-9 `IN_BUF @ 2048..2911`, applies exact inline/fallback `deltaPosS` seam wrap, finite/clamp/lift/distance culling, single-reduction 4-chunk exact Cody-Waite + fdlibm `$sinCosPair` (`<= 1 ULP` for `|x| < 1e9`), basis vector normalization, `reducedMotion` 0-byte time freeze, and packs `OUT_UNIFORMS @ 1024` (`16` f32s) + `OUT_STORAGE @ 1088` (`<= 96` f32s).
- `packages/render/src/thermal-plumes/wasm/plumes-kernel.wasm` — compiled binary (**`3,529 bytes`**, `<= 4,096 B` budget, `0` imports).
- `packages/render/src/thermal-plumes/wasm/build.ts` — `wat2wasm` build & `--check` verification script enforcing `<= 4,096 B`, `WebAssembly.Module.imports(mod).length === 0`, and byte-for-byte parity with committed `.wasm` and `bytes.ts`.
- `packages/render/src/thermal-plumes/wasm/bytes.ts` — base64-encoded committed WASM module bytes.
- `packages/render/src/thermal-plumes/wasm/runtime.ts` — pure-JS `B64_LUT` `atob`-free decoder (`decodePlumesWasmB64`), lazy singleton instantiation, pre-sliced `outStorageViews[0..12]` for zero-alloc `TypedArray.set` copy-back, and fallback toggle (`setForcePlumesTsFallback`).
- `packages/render/src/thermal-plumes/plumes.ts` — minimal wiring in `generateSeededThermalPlumesInto` (with `cachedSeed` Lo/Hi split to eliminate per-frame BigInt allocations) and `packThermalPlumesInto` (with `circumferenceM >= 1e-100` and `|yaw|, |pitch| < 1e9` guards).
- `packages/render/src/thermal-plumes/wasm/wasm.test.ts` — committed binary validation (no `wat2wasm` child-process spawn in tests), `atob`-free decode test, cold-start `WebAssembly = undefined` pure-TS fallback test, bit-for-bit & `<= 1e-6` differential parity tests across `small`, `great`, `islandThree`, `islandThreeBanded`, `s = 0` wrap seams, O'Neill cap limits, `reducedMotion`, `-0`/`NaN`/`Infinity`, `|viewPos.u| = 1e12`, `|yaw| = 1e12`, and `@arcward/perfkit` `measureBudget` Rule-9 benchmark.

## Measurements (`@arcward/perfkit` `measureBudget`, Node v22 on Apple Silicon, `runnerFactor = 1.00`)

Measured with `rounds: 7, warmups: 3, pauseMs: 10` in `packages/render/src/thermal-plumes/wasm/wasm.test.ts`:

| Workload | Pure TS (`ms` / `normalisedMs`) | WAT/WASM (`ms` / `normalisedMs`) | Speedup | Rule-9 Budget / 10x CI Cap |
| --- | --- | --- | --- | --- |
| `generateSeededThermalPlumesInto` (200x, 8 active plumes) | `0.2553 ms` / `0.2553 ms` | `0.1328 ms` / `0.1328 ms` | `~1.92x` | `0.50 ms` / `5.00 ms` |
| `packThermalPlumesInto` (400x, 8 active plumes) | `0.4100 ms` / `0.4100 ms` | `0.1542 ms` / `0.1542 ms` | `~2.66x` | `0.50 ms` / `5.00 ms` |

- Committed WASM binary size: **`3,529 bytes`** (`<= 4,096 B`, `0` imports, `65,536 B` static linear memory).
- Zero edits outside `owns` (`pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`, lockfile, workflows untouched).

## Verification

- `node packages/render/src/thermal-plumes/wasm/build.ts --check`
- `pnpm exec biome check packages/render/src/thermal-plumes/`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/thermal-plumes/`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
