# 2026-12-13 — `render/models` Fixed-Width `v128` SIMD Upgrades (`#5878` Part 2)

- **Owner:** `[antigravity gemini-flash-next]` (`Closes #5878`; Part 1 `packages/sim/src/{fauna,digging}/**` landed in PR `#5887`)
- **Scope:** `packages/render/src/models/glb-wasm/**`, `packages/render/src/models/wasm/**`, `packages/render/src/models/{glb-wasm,wasm}.{ts,test.ts}`, and this log file.

## 1. `glb-kernel.wat` -> Fixed-Width `v128` SIMD

- **Compiled binary:** `3,438 B` (`<= 4,096 B` cap, bounded `(memory 16 16)`, `0` imports, Fixed-Width `v128` SIMD only, `0` Relaxed-SIMD opcodes, `158` `0xfd` SIMD instructions across `8` functions).
- **Architecture:**
  - `scan_tight_bounds` / `deinterleave_and_bounds`: 4-vertex SIMD finite check (`sum - sum == 0`), min/max `v128` reduction, origin distance squared (`r^2`), octahedral `i16x2` normal load + planar scatter, `u16x2` UV and packed `u8x4` mask scatter, keeping scalar tail `< 4` vertices for exact parity.
  - `verify_u16_indices` / `verify_u32_indices`: 8-lane (`i16x8.ge_u`) and 4-lane (`i32x4.ge_u`) bounds validation with early first-bad index scan.
- **Paired `ABBA` IQR benchmark (`node`, baseline scalar WASM vs `v128` SIMD):**
  - `deinterleave_and_bounds` (`9,882` verts): `29.90 us [29.52..30.22]` -> `12.52 us [12.28..12.76]` (**`2.39x`**, non-overlapping IQR)
  - `scan_tight_bounds` (`40,000` verts): `82.08 us [80.50..83.62]` -> `38.50 us [37.94..39.23]` (**`2.13x`**, non-overlapping IQR)
  - `verify_u16_indices` (`120,000` idx): `24.65 us [24.49..25.14]` -> `7.47 us [7.36..7.54]` (**`3.30x`**, non-overlapping IQR)
  - `verify_u32_indices` (`120,000` idx): `31.14 us [30.86..31.54]` -> `14.89 us [14.54..15.12]` (**`2.09x`**, non-overlapping IQR)

## 2. `cull-pack-kernel.wat` -> Fixed-Width `v128` SIMD

- **Compiled binary:** `4,073 B` (`<= 4,096 B` cap, bounded `(memory 27 27)`, `0` imports, Fixed-Width `v128` SIMD only, `0` Relaxed-SIMD opcodes, `276` `0xfd` SIMD instructions across `9` functions).
- **Architecture:**
  - Inlined 4-instance AoS->SoA transpose (`14` `i8x16.shuffle`s), `f32x4` finiteness/radius/cone culling + grazing safety margin (`2.5e-9`), squared-distance threshold check (`(k*r)^2`), branchless 4-lane bitmask queue compaction (`0x13C00..0x17B00`), and `i16x8.narrow_i32x4_u` `0xBC00` word writes.
  - Compacts crossfade transition-band candidates into `u16` queue and runs 4-lane `v128` `$log2_v4` (`~4.1e-8` error) with `32`-bit register-rotation gathers and unrolled `$emitQ` emission, delegating near-boundary cases (`5e-4`), overflow, missing/NaN models, and tails (`< 4`) to exact `$scalar_range`.
  - Byte-strided prefix sum (`+= 4`) and `v128.load`/`v128.store` `32 B` `pass2_pack`.
- **Empirical microarchitecture notes (`ABBA`, Apple Silicon):**
  - Keeping `$loop_v4` 100% inline (vs `$load4` helper calls: `1.41x`), avoiding store-forwarding stalls (`$q_load4`/`$q_emit4`), and keeping `$emitQ` unrolled with explicit `$vZero` initialization preserved TurboFan register allocation and moved `N=4,000` speedup from `1.82x..2.01x` to **`2.07x`**.
- **Paired `ABBA` IQR benchmark (`node`, baseline `1,863 B` scalar WASM vs `4,073 B` `v128` SIMD `pass1_cull_count + pass2_pack`):**
  - `N = 2,000`: `18.51 us [18.43..18.66]` -> `9.00 us [8.94..9.08]` (**`2.06x`**, non-overlapping IQR)
  - `N = 4,000`: `37.02 us [36.91..37.14]` -> `17.88 us [17.83..17.98]` (**`2.07x`**, non-overlapping IQR)
  - `N = 16,000`: `167.42 us [150.90..170.43]` -> `68.93 us [68.64..69.29]` (**`2.43x`**, non-overlapping IQR)
- **Parity (`base` vs `v128` SIMD):** Exact counts & `res[0..3]`; `maxStagingDiff = 0` (`2-level band=0.0`) and `4.77e-7 <= 1e-5` (`3-level band=0.2`); `wasm.test.ts` `toEqual` (`0-ulp`) on `edgeCmp` / `emptyCmp` / `customCmp`.

## 3. Verification & Safety Tests

- Added bounded-memory section assertions (`16 16` for `glb-kernel`, `27 27` for `cull-pack-kernel`), full Code-section opcode checks (`0` Relaxed-SIMD `0xfd >= 0x100`), and non-SIMD `WebAssembly.CompileError` TS fallback degradation tests in `packages/render/src/models/wasm.test.ts` and `packages/render/src/models/glb-wasm.test.ts`.
- `node packages/render/src/models/glb-wasm/build.ts --check` (`3,438 B <= 4,096 B`) & `node packages/render/src/models/wasm/build.ts --check` (`4,073 B <= 4,096 B`) — PASS.
- `env -u CI pnpm --filter @arcward/render exec vitest run --project node src/models/wasm.test.ts src/models/glb-wasm.test.ts src/models/glb-decoder.test.ts src/models/pass.test.ts src/models/lod.test.ts` — `5/5` files (`44/44` tests) PASS:
  - `wasm.test.ts`: `2,000 instances preparePrepass norm=0.0307ms (runnerFactor=1.34, 10xLimit=2.50ms)`.
  - `glb-wasm.test.ts`: `plinth-1 decode: raw=0.040 ms, norm=0.040 ms (runner=1.00x, 10xLimit=80.0 ms)`.
