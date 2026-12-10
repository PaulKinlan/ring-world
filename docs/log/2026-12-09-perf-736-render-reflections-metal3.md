# 2026-12-09 — Reflections (`packages/render/src/reflections/`) Apple Metal 3 X-Ray & Optimization (`Refs #736, #2280`)

**Agent:** `render-post` (`[antigravity gemini-4-neon-high]`)
**Branch:** `antigravity/perf-736-render-reflections-metal3`

## Summary

Profiled every compute kernel in `packages/render/src/reflections/` (`probe.wgsl`, `hiz.wgsl`, `ssr.wgsl`, `SSR_CLASSIFY_WGSL`, `SSR_RESOLVE_WGSL`) on real Apple Metal 3 (`timestamp-query` + `shader-f16`, clock-locked ABBA at `2560x1440` and `1920x1080`, `rgba16float` readback parity).

Kept ONLY the empirically verified `>= 5%` Apple Metal 3 wins — **100.0000% bit-exact (`maxAbs = 0, gt1 = 0, nans = 0`)** across both `shader-f16` (`buildSsrWgsl(true)`) and pure-`f32` fallback (`SSR_WGSL`) — and left every Pareto / sub-5% kernel untouched (`0` churn to `hiz.wgsl`, `probe.wgsl`, `SSR_RESOLVE_WGSL`, `pass.ts`, `probe.ts`).

## What Changed

1. **`packages/render/src/reflections/ssr.wgsl` (`traceSsr` `useHiZ == true` loop):**
   - Upgraded the scalar 1-wide `hizMip1` loop to an **8-wide exact-order parallel `hizMip1` prefetch** (`sA..sH`, 8 concurrent `textureLoad(hizMip1, ...)` into `cA..cH` and `mA..mH`, exact `A -> H` hit precedence calling `depthTex` + `refineSsrHit` only on coarse hits, with a scalar tail `for (; i < effSteps; i++)`).
   - Preserves the exact scalar `sCur += sStep` floating-point addition order and hit precedence (`0` bit differences vs scalar Hi-Z march) while hiding texture fetch latency across the `1/16`-size L2-resident quarter Hi-Z mip (`921 KB` vs `14.7 MB` for full-res `depthTex` at `2560x1440`).
   - Kept the `!useHiZ` fallback at its empirically optimal 4-wide `depthTex` prefetch (ablation showed 8-wide full-res `depthTex` regressed `+2.30%..+4.33%` from DRAM pressure).
2. **`packages/render/src/reflections/ssr.ts` (`prepare()`):**
   - Re-enabled quarter Hi-Z (`this.#runHiZ = !opts.probeOnly && Math.min(sceneW, sceneH) >= 32;`) on temporal frames as well (`csWaterSsrChecker`, `csWaterSsrQuarter`, `csWetOpaqueSsr`).
   - Previously Hi-Z was disabled when `temporalWanted` was true because the old 1-wide scalar `hizMip1` loop lost to 4-wide `depthTex`; with 8-wide parallel `hizMip1` prefetch, enabling Hi-Z on temporal frames delivers a large net GPU win even including the `csHiZQuarter` dispatch in the same compute pass (and `csClassifyTiles` still skips `csHiZQuarter` via `indirect[0] == 0` on dry non-water frames).
3. **`packages/render/src/reflections/ssr.test.ts` & `packages/render/src/reflections/pass.test.ts`:**
   - Added unit tests pinning the 8-wide exact-order parallel `hizMip1` prefetch + scalar tail in both `SSR_WGSL` and `buildSsrWgsl(true)`, and verifying temporal frames enable `reflections.hiz.init` + `SSR_HIZ_ENABLED: 1` while `probeOnly: true` disables Hi-Z.

## Real Apple Metal 3 Measurements (`hasF16: true`, `timestamp-query`, `gpuErrors: []`)

### Live Worktree HEAD vs `origin/main` (`verify-reflections-live.mjs`, clock-locked ABBA, 8 blocks)

| Pass / Mode | Resolution | Variant | `origin/main` (ms) | Live HEAD (ms) | Delta | `rgba16float` Parity |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `csWaterSsr` (`fullHiz`, 8-wide vs 1-wide) | `2560x1440` | `f16` | `1.5466` | `1.3380` | **`-13.49%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWaterSsr` (`fullHiz`, 8-wide vs 1-wide) | `2560x1440` | `f32` | `1.5542` | `1.3302` | **`-14.41%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWaterSsr` (`fullHiz`, 8-wide vs 1-wide) | `1920x1080` | `f16` | `1.0833` | `0.9214` | **`-14.94%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWaterSsr` (`fullHiz`, 8-wide vs 1-wide) | `1920x1080` | `f32` | `1.1158` | `0.9327` | **`-16.41%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrChecker` vs `!HiZ` (`chkE2e`) | `2560x1440` | `f16` | `0.2131` | `0.1808` | **`-15.13%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrChecker` vs `!HiZ` (`chkE2e`) | `2560x1440` | `f32` | `0.2097` | `0.1803` | **`-14.02%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrChecker` vs `!HiZ` (`chkE2e`) | `1920x1080` | `f16` | `0.1008` | `0.0943` | **`-6.45%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrChecker` vs `!HiZ` (`chkE2e`) | `1920x1080` | `f32` | `0.1004` | `0.0937` | **`-6.74%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrQuarter` vs `!HiZ` (`qE2e`) | `2560x1440` | `f16` | `0.2340` | `0.2092` | **`-10.61%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrQuarter` vs `!HiZ` (`qE2e`) | `2560x1440` | `f32` | `0.2355` | `0.2113` | **`-10.29%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrQuarter` vs `!HiZ` (`qE2e`) | `1920x1080` | `f16` | `0.1280` | `0.1246` | **`-2.68%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csHiZQuarter + csWaterSsrQuarter` vs `!HiZ` (`qE2e`) | `1920x1080` | `f32` | `0.1259` | `0.1225` | **`-2.67%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWetOpaqueSsr` (`wetHiz`, 8-wide vs 1-wide) | `2560x1440` | `f16` | `0.0260` | `0.0227` | **`-12.51%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWetOpaqueSsr` (`wetHiz`, 8-wide vs 1-wide) | `2560x1440` | `f32` | `0.0267` | `0.0232` | **`-13.13%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWetOpaqueSsr` (`wetHiz`, 8-wide vs 1-wide) | `1920x1080` | `f16` | `0.0210` | `0.0197` | **`-6.15%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |
| `csWetOpaqueSsr` (`wetHiz`, 8-wide vs 1-wide) | `1920x1080` | `f32` | `0.0218` | `0.0200` | **`-7.86%`** | `100.0000%` (`maxAbs=0`, `nans=0`) |

*(In the R2 grazing-ray ocean horizon ablation scene with deeper open-sky water marches, the same 8-wide Hi-Z + temporal Hi-Z enablement measured **`-44.95%`** / **`-44.73%`** on `csWaterSsr`, **`-41.76%`** / **`-48.78%`** net incl. `csHiZQuarter` on `csWaterSsrChecker`, and **`-51.68%`** / **`-47.09%`** net incl. `csHiZQuarter` on `csWaterSsrQuarter` at `1440p` / `1080p`, all `100.0000%` bit-exact `maxAbs = 0`.)*

### Empirically Verified Pareto / Rejected Candidates (Left Untouched)

- `probe.wgsl` (`csPrefilterProbe` `f16`): `+3.18%` (`0.0065 -> 0.0067 ms`, parity `99.91%`) — left untouched.
- `hiz.wgsl` (`@workgroup_size(16, 4)` vs `(8, 8)`): `-0.38%` (`0.0441 -> 0.0439 ms` at `1440p`) — left untouched.
- `SSR_RESOLVE_WGSL` (`csResolveQuarter` & `csResolve` `f16`): `+0.29%..+1.12%` (bandwidth-bound on `rgba16float`) — left untouched.
- `ssr.wgsl` `!useHiZ` pre-scaled `pStep` (`-0.11% / +0.69%`) and `!useHiZ` 8-wide `depthTex` (`+2.30%..+4.33%`) — rejected.

## Verification

- `pnpm exec biome check packages/render/src/reflections/{ssr.ts,ssr.test.ts,pass.test.ts}`: `3/3` clean (`0` errors).
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections`: `3/3` files, `28/28` tests PASS.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/reflections/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `2/2` files, `5/5` tests PASS on real Apple Metal 3.
- `node tools/check/src/cli.ts`: `17/17` PASS.
- `pnpm --filter @arcward/web run build`: PASS.
