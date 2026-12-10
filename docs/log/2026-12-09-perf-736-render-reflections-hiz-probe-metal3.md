# 2026-12-09 — Reflections Hi-Z & Octahedral Probe Metal 3 Profile, Pareto Analysis & Lifecycle Guards (`#736`, `#2280`)

- **Tool / Model:** Antigravity (`gemini-flash-next`), swarm worker `player-controller`
- **Branch:** `antigravity/perf-736-render-reflections-hiz-probe-metal3` (`Refs #736, #2280`)
- **Scope (`5` files):**
  - `packages/render/src/reflections/probe.ts`
  - `packages/render/src/reflections/pass.ts`
  - `packages/render/src/reflections/probe.test.ts`
  - `packages/render/src/reflections/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-reflections-hiz-probe-metal3.md`
  - (`0` edits to `hiz.wgsl`, `probe.wgsl`, `ssr.wgsl`, `ssr.ts`, `reflection-at.wgsl`, `reflection-sample.wgsl`, `workbench.ts`, `ssr.test.ts`, `pass.browser.test.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`)

## Metal 3 Profiling & Pareto Analysis (R1–R4, Apple Metal 3 `hasF16=true`, `hasTs=true`, `gpuErrors=[]`)

Tested `csHiZQuarter` (`hiz.wgsl`) and `csBakeProbe` / `csPrefilterProbe` (`probe.wgsl`, analytical & Hillaire SkyViewLUT paths) across 4 rounds (including single-submit warmup-locked ABBA with explicit `A_dup` baseline self-check):

1. **`hiz.wgsl` (`csHiZQuarter`, `@workgroup_size(8, 8, 1)` fixed by `ssr.ts` indirect & direct dispatch grid):**
   - Hardware `textureGather` baseline runs in `0.013–0.048 ms` at `1440p -> 640x360` and `0.017 ms` at `1080p -> 480x270`.
   - Replacing `textureGather` with 16 scalar `textureLoad` calls regressed `-230.43%` (`1440p`) and `-164.42%` (`1080p`).
   - Reusing `uv00 + step2` (`hiz_step`) stayed strictly `< 5%` (`+3.15%` R1, `+0.74%` paired / `+1.47%` p10 in R4 single-submit vs `+0.08%` `A_dup` noise; `+0.09%` at `1080p`) with `100%` bit-exact parity (`maxAbs = 0`, `0` NaNs). Kept `0` `.wgsl` edits to `hiz.wgsl`.
2. **`probe.wgsl` (`csBakeProbe` `256x256` + 4x `csPrefilterProbe` `128..16`, rebuilt only on light/SkyView change):**
   - Baseline takes `~0.0265 ms` (`bake`) + `~0.0400 ms` (`filter`) (`~0.019–0.067 ms` across P-states; `A_dup` noise `-0.09%` analytic / `+3.76%` hifi paired in R4).
   - Narrow workgroups (`8x4`, `16x2`, `32x1`, `16x4`) regressed `-2.56%..-20.49%` on `bake`; `16x16` starved `128..16` filter mips (`-10.73%` analytic filter, `-2.98%` paired / `-4.49%` p10 analytic total; `-3.30%` p10 hifi total); split `16x16` bake + `8x8` filter moved only `+2.65%..+3.23%` total (`< 5%`).
   - Divergent interior 4-tap / 9-tap border fallbacks regressed `-7.5%..-20.6%` on filter (`0.0400 -> 0.0483 ms`) due to border SIMDgroup divergence; unconditional 4-tap broke octahedral seam parity (`87.50% <= 1e-3` on `mip4` hifi); `f16` color math broke `>= 99.99% <= 1e-3` (`94.01%` `mip4` analytic, `99.93%` `mip0` HDR).
   - Pure-`f32` `vec4` `probeNoise` + `inverseSqrt` `sunDir`/`hDir` + branchless `octWrapUv` moved only `-0.29%` (analytic) / `+3.34%` paired (`+3.43%` p10 hifi), strictly `< 5%`. Kept `0` `.wgsl` edits to `probe.wgsl`.

## Safe `probe.ts` & `pass.ts` Lifecycle & Guard Hygiene

- **`packages/render/src/reflections/probe.ts`:**
  - Guarded malformed `prepare(light, ...)` inputs (`!light?.ring || !light.sunDir || !light.sunColor`) before mutating state or calling `queue.writeBuffer(...)`, and guarded `!this.#bakeBindGroup || !pass` in `encodeIntoPass(...)`.
  - Updated `ReflectionProbe.destroy()` (and constructor failure `catch` cleanup) to release retained external `skyView`, `skySampler`, `bakeBindGroup`, `filterBindGroups`, `mipViews`, `uniforms`, and `lastLight` references idempotently.
- **`packages/render/src/reflections/pass.ts`:**
  - Added early readiness validation in `ReflectionsPass.encode(ctx)` (`!this.#probe || !this.#ssr || !this.#ring || !ctx?.encoder || typeof ctx.encoder.beginComputePass !== 'function' || !ctx.frameUniforms || !ctx.depthView || !ctx.origin` and finite `internalWidth >= 1` / `internalHeight >= 1`) before iterating `ctx.passes` or invoking `@arcward/light`.
  - Added pre-`probe.prepare()` encoder & non-dry target validation in `encodeReflections(opts)` (evaluating pure `noWaterDryExit` / `ssr.canSkipDryFrame(...)` cleanly once without double evaluation) so invalid frames return before `5` probe `queue.writeBuffer(...)` uploads and avoid consuming pending probe rebuilds.
  - Cleared `#probeLight` references in `ReflectionsPass.destroy()`.
- **Unit Tests (`probe.test.ts`, `pass.test.ts`, `+33 -0` `expect(`):**
  - Added lifecycle, SkyView revision dirtying, malformed `prepare()` guard, and idempotent `destroy()` tests in `probe.test.ts`, plus pre-`writeBuffer` `encode` / `encodeReflections` guard, dry-exit preservation, and post-`destroy` coverage in `pass.test.ts`.

## Live GPU & Targeted Pre-Rebase Checks Verified

- Live Metal 3 parity verify (`verify-w59-live.mjs`, `apple metal-3`, `hasF16: true`, `hasTs: true`): `hizErrs: []`, `probeErrs: []`, `hMax: 0`, `hNans: 0`, `pDiff: 0`, `gpuErrors: []`.
- Sequential `chromium-isolated --no-file-parallelism` browser tests (`apple metal-3`):
  - `src/reflections/pass.browser.test.ts`: **4/4 passed** (`103 ms`, total `1.62 s`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: **1/1 passed** (`54 ms`, total `957 ms`)
- Targeted off-GPU checks on edited `.ts` files: `biome check --vcs-enabled=false` (`4` files, `23 ms`, `0` issues), `tsc -p packages/render/tsconfig.json --noEmit` (`RC=0`), `vitest run --project node src/reflections/{probe,pass,ssr}.test.ts` (**3/3 files, 30/30 tests passed**, `594 ms`).

*(Post-Log Verification Scope: After committing this log and rebasing onto latest `origin/main`, full workspace verification — `biome`, `tsc`, full `@arcward/render` `vitest run --project node`, `tools/check`, `@arcward/tool-check test`, `@arcward/web` Vite build, IP/ban scans, and `git merge-tree` — runs cleanly with zero subsequent file edits.)*
