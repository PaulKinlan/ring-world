# Metal 3 Optimization & Pass Hardening Audit: `ecology`, `craft`, `digging`, `fauna` (`Refs #736, #2280`)

- **Date:** 2026-12-09
- **Agent:** `worldgen-terrain` (`[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-736-render-craft-digging-fauna-ecology-metal3`
- **Base Commit:** `a80c3ec91b01276b1cc1ed72b472b560f3134b96` (merged latest `origin/main` `d8b1277cd7f46a78dd00d0c931b23e5197a3be9d` including `#3651` `ecology` and `#3669` `digging`)
- **Owned Scope:**
  - `packages/render/src/ecology/pass.ts`, `packages/render/src/ecology/pass.test.ts`
  - `packages/render/src/craft/pass.ts`, `packages/render/src/craft/pass.test.ts`
  - `packages/render/src/digging/pass.ts`, `packages/render/src/digging/pass.test.ts`
  - `packages/render/src/fauna/pass.ts`, `packages/render/src/fauna/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-craft-digging-fauna-ecology-metal3.md`
  - (`0` `.wgsl` edits across all 4 passes; `0` edits to `craft.test.ts`, `fauna.test.ts`, `packages/core`, `tools/check`, or `pnpm-lock.yaml`.)

## 1. Apple Metal 3 Shader Profiling Summary (`0` `.wgsl` Edits Kept)

All four shaders were profiled natively on Apple Metal 3 (`adapter: "apple metal-3 "`, `hasF16: true`, `hasTs: true`, `gpuErrors: []`) across four rounds (`xray-w66-r1`..`xray-w66-r4`) covering `2560x1440` and `1920x1080`, paired `[A, B, B, A]` timestamp probes with an internal `A_dup` noise gate and `rgba16float` full-frame parity checks against unmodified baselines (`>= 99.99% <= 1e-3`, `0` NaNs):

### `ecology/ecology.wgsl` — Pareto (`0` edits)
- **R1 (`depthCompare: 'greater-equal'` + `ECO_HW_DEPTH=1`):** Regressed **`+27.44%` IQM** (`+26.59%` p50, `+27.97%` paired; `0.004757 -> 0.006062 ms`, parity `99.9997%`) at `2560x1440` and **`+21.58%` IQM** (`+21.50%` p50, `+21.64%` paired; `0.003227 -> 0.003924 ms`, parity `99.9998%`) at `1920x1080`, with pure-`f32` showing identical `+26.76%` / `+21.92%` regressions due to Metal TBDR `greater-equal` depth interaction.
- **R2 (`ec_f` FS-only under `depthCompare: 'always'`):** `pairMed = +1.00%` (`2560x1440`, `99.9997%` parity) and `+0.27%` (`1920x1080`, `99.9997%` parity).
- **R4 (`32` draws/pass, `2560x1440`, `Base = 0.03681 ms` IQM):** `Opt` (`0.03649 ms` IQM) measured **`-0.87%` IQM / `+0.05%` `pairMed`** (below `A_dup` noise `+9.07%` / `+9.45%`).

### `craft/craft.wgsl` — Pareto (`0` edits)
- **R1 (`cf16` color-only `craftOpt`):** `craft_ship` (`0.5940 ms` IQM @ `1440p`, `1.0796 ms` @ `1080p`) measured `pairMed = -0.23%` (`1440p`) / `-0.25%` (`1080p`) and missed `>= 99.99%` HDR parity (`99.9766%` / `99.9760%`, `maxAbs = 0.003906`); `craft_trails` (`0.05226 ms` @ `1440p`, `0.07999 ms` @ `1080p`) measured `pairMed = -0.05%` / `+0.02%` (`99.9826%` / `99.9863%` parity).
- **R2 (`craftSplit`: `crFastTanh` + 7th-order `crSin4Turns` + `exp2` + early discard before `tanh`):** `100.0000%` parity (`gt1e3 = 0`, `maxAbs = 0.000977` @ `1440p`, `0.000488` @ `1080p`, `0` NaNs) with **`pairMed = -0.07%`** (`1440p`) and **`+0.15%`** (`1080p`). `craftF16Alu` missed parity (`99.9802%`, `maxAbs = 0.05542` @ `1440p`; `99.9872%` @ `1080p`).
- **R3 & R4 (`2560x1440`, dedicated `fsFrameShip`, `NoEndDiscard`, `F16Light`, same-encoder 8x warmup `[A, B, B, A]`):** `Base = 1.8082 ms` IQM (`p50 = 1.8368 ms`), `A_dup` noise **`+0.82%` IQM / `+0.06%` `pairMed`**, and full `Opt` **`+1.58%` IQM / `-0.07%` `pairMed`** (`100%` parity, `0` NaNs) — confirming `CraftPass` on Apple Metal 3 is TBDR blend/ROP-bound with zero measurable ALU headroom.

### `digging/digging.wgsl` — Pareto (`0` edits)
- **R1 (`+3` flat varyings + `hf` foundation):** `Base = 0.10598 ms` IQM (`1440p`), `0.17880 ms` (`1080p`); `digOpt` `pairMed = -0.16%` (`1440p`, `99.9927%` parity) and `+0.37%` (`1080p`, `99.9951%` parity).
- **R2 (`0` extra varyings, `vec4` `digHash24`, `hf` `tangGrad`/`N`/`H`):** `digNorm` `pairMed = +2.71%` (`1440p`, `99.9975%` parity) / `-0.15%` (`1080p`, `99.9978%`); `digAll` `pairMed = -0.81%` (`1440p`) / `-1.47%` (`1080p`).
- **R4 (`2560x1440`, clock-locked `[A, B, B, A]`):** `Base = 0.03241 ms` IQM, `A_dup = -2.75%` IQM / `+0.23%` `pairMed`, `Opt = +0.89%` IQM / `+3.39%` `pairMed`.

### `fauna/fauna.wgsl` — Pareto (`0` edits)
- **R1 (`+3` flat varyings + `ff16` direct):** Regressed **`+6.83%` IQM / `+12.62%` `pairMed`** at `2560x1440` (`0.03755 -> 0.04011 ms`) and **`+25.60%` IQM / `+24.64%` `pairMed`** at `1920x1080` (`0.03126 -> 0.03927 ms`), while pure-`f32` `faunaOptF32` regressed **`+116.93%` IQM / `+110.14%` `pairMed`** (`0.08146 ms` @ `1440p`), proving existing `ff16` precision gives `> 2x` speed over `f32` and extra varyings bloat TBDR parameter cache.
- **R2 (`0` new varyings + pure `ff16` direct):** `pairMed = -0.49%` (`1440p`) and `+6.86%` (`1080p`, `100%` parity, `maxAbs = 0`).
- **R4 (`2560x1440`, clock-locked `[A, B, B, A]`):** `Base = 0.04117 ms` IQM, `A_dup = -2.06%` IQM / `+0.07%` `pairMed`, `Opt = +3.86%` IQM / `+0.83%` `pairMed`.

All four `.wgsl` shaders hit the `< 5%` Metal 3 Pareto threshold and remain untouched (`0` `.wgsl` edits).

## 2. Pass Guard & Lifecycle Hardening (`pass.ts` + `pass.test.ts`)

- **`packages/render/src/ecology/pass.ts` + `pass.test.ts`:**
  - Guarded `!ctx`, `!this.#layout`, `!ctx.depthView`, `!ctx.encoder`, and `!ctx.view` up front in `encode()`, and moved shared/standalone readiness resolution (`!canCoalesce && !canStandalone`) ahead of `computeEcologyCameraWrapInto()`, `packEcologyUniformsInto()`, `device.queue.writeBuffer(...)`, and `device.createBindGroup(...)` while preserving domain skip reasons (`'inactive'`, `'zero-viewport'`, `'vacuum'`, `'altitude'`, `'low-gain'`).
  - Appended regression tests verifying `0` `writeBuffer` and `0` `createBindGroup` calls on missing targets/encoders/non-coalescible `sharedColorPass` plus `readOnlyDepth` coalescing.
- **`packages/render/src/craft/pass.ts` + `pass.test.ts`:**
  - Added `!this.#layout` and pre-integration/pre-`writeBuffer` `!canCoalesce && !canStandalone` (`shared && !shared.hasDepth && shared.encoder` vs. `ctx.colorView && typeof ctx.encoder.beginRenderPass === 'function'`) checks in `encode()`, preventing spurious `queue.writeBuffer`, `createBindGroup`, or async specialization queuing when neither path is renderable.
  - Added `packages/render/src/craft/pass.test.ts` covering pass discovery (`?flags=craft`), `f32`/`f16` WGSL composition, pre-`writeBuffer` guards, depthless `sharedColorPass` coalescing + 5-arg viewport fallback, standalone OOM/draw-throw attachment cleanup, and idempotent `destroy()`.
- **`packages/render/src/digging/pass.ts` + `pass.test.ts`:**
  - Hardened both `prepass()` and `encode()` before `#prepareFrame(ctx)` (protecting `#drainUploads`, `#instanceData` `queue.writeBuffer`, `#bindGroup` creation, and async specialization queues) on missing `ctx`, `frameUniforms`, `encoder`, `ring`, `view`, `pass`, GPU resources/BGL, non-coalescible `sharedColorPass` / missing standalone `colorView`+`depthView`+`beginRenderPass`, non-positive effective viewport (`fbW <= 0 || fbH <= 0`), and missing lit fallback pipelines.
  - Replaced both 3-arg `applySharedColorViewport(...)` calls in `encode()` with the canonical 5-arg `(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` form.
  - Appended regression tests confirming `pendingUploads` remains untouched (`0` extra `writeBuffer` / `0` `createBindGroup` calls) across all guard paths and drains cleanly once targets are valid.
- **`packages/render/src/fauna/pass.ts` + `pass.test.ts`:**
  - Marked failed `init()` as destroyed cleanly (`if (token === this.#initToken) this.#destroyed = true;` inside `catch` after buffer/shadow/ambient release), guarded null `ctx` and `!ctx.view` ahead of `packFaunaBatchInto()`, and added `typeof ctx.encoder.beginRenderPass === 'function'` to the pre-`writeBuffer`/pre-`shadows.flush()` standalone check.
  - Added `packages/render/src/fauna/pass.test.ts` covering `?flags=fauna` discovery, `f32`/`f16` WGSL variants, pre-`writeBuffer` & pre-`shadows.flush()` guards, writable-depth `sharedColorPass` coalescing with 5-arg viewport fallback, failed `init()` cleanup, standalone draw-throw attachment cleanup, and idempotent `destroy()`.

## 3. Verification Results

- **Serialized Apple Metal 3 Browser Suites (`--project chromium-isolated --no-file-parallelism`, `f16=true`, `sw/software=false`, `5/5` files, `13/13` tests PASS):**
  - `src/ecology/pass.browser.test.ts`: `2/2` PASS (`frame CPU+submit: best=0.110 ms`, `4.83s`).
  - `src/craft/pass.browser.test.ts`: `3/3` PASS (`worst-case 60-instance frame encode best=0.1200 ms`, `f16=true, sw=false`, `1.85s`).
  - `src/digging/pass.browser.test.ts`: `4/4` PASS (`64-chunk warm frame CPU best=0.150 ms`, `2.23s`).
  - `src/fauna/pass.browser.test.ts`: `3/3` PASS (`f16=true, software=false`, `gpu.fauna` `1080p` `p50=0.1892 ms p95=0.2016 ms`, `1440p` `p50=0.2716 ms p95=0.2788 ms`, `1.87s`).
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`0.983s`).
- **Off-GPU Checks (re-run post-merge on `8c11ea977`, `origin/main` `d8b1277cd7f4`):**
  - `pnpm exec biome check --vcs-enabled=false` (`8` touched `.ts` files): `Checked 8 files`, `0` fixes/errors.
  - `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
  - Targeted `@arcward/render` node (`src/ecology src/craft src/digging src/fauna`): **`18/18` files, `104/104` tests PASS** (`expect(` delta `+104 -0`, `0` dropped assertions).
  - Full `@arcward/render` node (`vitest run --project node`): **`284/284` files, `1825/1825` tests PASS** (`23.84s`).
  - `node --experimental-strip-types tools/check/src/cli.ts`: all `17` repo checks passed.
  - `pnpm --filter @arcward/tool-check test`: **`10/10` files, `68/68` tests PASS** (`25.86s`).
  - `pnpm --filter @arcward/web run build`: Vite build succeeded (`2117` modules transformed, `4.13s`).
