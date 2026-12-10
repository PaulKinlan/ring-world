# Session log: Metal 3 X-Ray & pass hygiene — `trees`, `groundcover`, `caves-lighting` (#736, #2280)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`render-post`)
- **Branch:** `antigravity/perf-736-render-trees-groundcover-caves-metal3`
- **Issue:** `Refs #736, #2280`

## Summary & Scope

Owned files only (`packages/render/src/caves-lighting/pass.ts`, `packages/render/src/caves-lighting/caves-lighting.test.ts`, and this log). Zero edits to `.wgsl` files, `trees/`, `groundcover/`, `packages/render/src/index.ts`, `packages/core`, `tools/check`, `pnpm-lock.yaml`, `placement.ts`, `model.ts`, or `types.ts`.

Across Apple Metal 3 X-Ray rounds R1–R8 and a live worktree parity verification (`verify-tgc-live`), all three shader suites (`caves-lighting`, `trees`, `groundcover`) proved empirically Pareto-optimal: every tested WGSL optimization either yielded less than `5%` repeatable speedup across both `2560x1440` and `1920x1080` or failed the `>= 99.99% <= 1e-3` `rgba16float` numerical parity requirement. All candidate `.wgsl` / `trees/pass.ts` experiments were cleanly reverted (`0` shader churn), while fixing genuine defensive guard & viewport gaps in `caves-lighting/pass.ts`.

## What changed

- `packages/render/src/caves-lighting/pass.ts` (`L486–L557`):
  - Tightened `useShared = Boolean(shared?.encoder && !shared.hasDepth)` so a `sharedColorPass` lacking an `encoder` does not enter the coalesced path.
  - Moved the resource/target guard (`!ctx.frameUniforms || !ctx.depthView || !this.#layout || (!useShared && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))`) ahead of `device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms)` and `#selectPipeline` so missing inputs skip buffer uploads cleanly.
  - Updated `applySharedColorViewport(...)` on both the shared and standalone render-pass paths to pass 5 arguments `(encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` directly, removing duplicate `internalWidth`/`internalHeight` fallback logic in `pass.ts`.
  - Audited `trees/pass.ts` and `groundcover/pass.ts`: both already enforce pre-`writeBuffer` guards, 5-arg `applySharedColorViewport`, and full teardown cleanup, so neither required edits.
- `packages/render/src/caves-lighting/caves-lighting.test.ts` (`L1012–L1075`):
  - Added regression test covering missing `frameUniforms`, `depthView`, standalone `colorView`, `sharedColorPass` missing `encoder`, and missing `encoder.beginRenderPass` before `queue.writeBuffer`, plus invalid `targets.internalWidth`/`internalHeight` fallback to `ctx.width`/`ctx.height` via 5-arg `applySharedColorViewport`.

## Metal 3 Measurements (Apple GPU, `vendor: "apple"`, `arch: "metal-3"`, `hasF16: true`, `hasTS: true`, `gpuErrors: []`)

Standalone headless Chromium WebGPU probes (`rgba16float` targets, ABBA interleaved GPU timestamp pass pairs):

### Baseline & Compute Sub-passes (R1 / R4 / R5)

- **R1 standalone pass baselines (`1440p` / `1080p`):**
  - `clFull`: `2.1129 ms` / `0.8375 ms`
  - `clShallow`: `1.093 ms` / `0.5613 ms`
  - `treeMesh`: `0.5819 ms` / `0.3157 ms`
  - `treeImp`: `0.2374 ms` / `0.1596 ms`
  - `gcGrass`: `0.9019 ms` / `0.5878 ms`
  - `gcRock`: `0.7316 ms` / `0.4209 ms`
- **R4 compute baselines:** `treeCull` `0.0513 ms`, `gcScatter` `0.045 ms`.
- **R5 real-depth `caves-lighting` breakdown (`1440p` / `1080p`):** `full` `1.7988` / `0.6204 ms`, `noPts` `1.447` / `0.5593 ms`, `beamOnly` `1.0064` / `0.4725 ms`, `noShafts` `0.5051` / `0.243 ms`, `noNorm` `1.041` / `0.5162 ms`, `noExp` `1.1636` / `0.6194 ms`.

### Ablations & Parity Rejections (Why `0` `.wgsl` Changes Shipped)

| Round | Variant tested | `2560x1440` delta | `1920x1080` delta | Parity `<= 1e-3` (`1440p` / `1080p`) | Outcome |
| --- | --- | --- | --- | --- | --- |
| R4 | `cl_loop` | `-3.97%` (`1.4369 -> 1.3798 ms`) | `+19.12%` (`0.7074 -> 0.8427 ms`) | `100%` / `100%` | Rejected (`1080p` regression) |
| R5 | `caves_cleanF16` | `+3.60%` (`3.5194 -> 3.6459 ms`) | `-2.66%` (`2.0138 -> 1.9602 ms`) | `99.8365%` / `99.8362%` | Rejected (parity `< 99.99%`) |
| R6 | `caves_splitScope` | `-0.37%` (`4.3899 -> 4.3736 ms`) | `+0.10%` (`1.9949 -> 1.997 ms`) | `99.9822%` / `99.9828%` | Rejected (`< 5%` & parity fail) |
| R6 | `caves_loopSplit` | `+1.93%` (`3.9378 -> 4.0136 ms`) | `+2.13%` (`2.2282 -> 2.2757 ms`) | `99.9822%` / `99.9828%` | Rejected (`< 5%` & parity fail) |
| R6 | `treeImp_fullF16` | `-13.09%` (`0.6506 -> 0.5654 ms`) | `-5.93%` (`0.7664 -> 0.721 ms`) | `99.9674%` / `99.9670%` | Rejected (parity `< 99.99%`) |
| R6 | `gcRock_fullF16` | `+1.07%` (`1.883 -> 1.9031 ms`) | `-0.17%` (`1.1244 -> 1.1226 ms`) | `99.9994%` / `99.9997%` | Rejected (`< 5%`) |
| R7 | `treeImp_hybSafe` (`shCascTex=1.0`) | `-6.57%` (`1.2007 -> 1.1219 ms`) | `-3.03%` (`0.7606 -> 0.7375 ms`) | `100%` / `100%` | Rejected (`< 5%` at `1080p`) |
| R7 | `treeImp_fullF16` (`shCascTex=1.0`) | `+9.82%` (`1.4716 -> 1.616 ms`) | `-4.46%` (`0.7562 -> 0.7224 ms`) | `99.9821%` / `99.9817%` | Rejected (`+9.82%` & parity fail) |
| R7 | `treeMesh_fullF16` (`shCascTex=1.0`) | `+4.04%` (`3.5589 -> 3.7028 ms`) | `-3.12%` (`1.9217 -> 1.8617 ms`) | `99.9263%` / `99.9265%` | Rejected (parity fail) |
| R7 | `treeMesh_safeF16` (`shCascTex=1.0`) | `-0.80%` (`3.2921 -> 3.2657 ms`) | `-2.16%` (`1.918 -> 1.8767 ms`) | `100%` / `100%` | Rejected (`< 5%`) |
| R7 | `gcGrass_hyb` (`shCascTex=1.0`) | `-2.32%` (`1.7013 -> 1.6617 ms`) | `+1.96%` (`1.4417 -> 1.47 ms`) | `100%` / `100%` | Rejected (`< 5%`) |
| R7 | `gcGrass_allF16` (`shCascTex=1.0`) | `-1.72%` (`2.0849 -> 2.0489 ms`) | `-0.56%` (`1.566 -> 1.5573 ms`) | `99.8973%` / `99.8963%` | Rejected (parity `< 99.99%`) |
| R7 | `gcRock_f16` (`shCascTex=1.0`) | `-0.58%` (`2.256 -> 2.2429 ms`) | `-0.54%` (`1.3441 -> 1.3368 ms`) | `99.9850%` / `99.9853%` | Rejected (`< 5%` & parity fail) |
| R8 | `retF16` (`treeImp`, dense sunlit) | `-5.68%` (`1.5005 -> 1.4153 ms`) | `-3.58%` (`1.223 -> 1.1793 ms`) | `99.9923%` / `99.9920%` | Rejected (`< 5%` at `1080p`) |
| R8 | `retHyb` (`treeImp`, dense sunlit) | `-1.86%` (`1.7076 -> 1.6759 ms`) | `-4.38%` (`1.2592 -> 1.204 ms`) | `100%` / `100%` | Rejected (`< 5%`) |
| R8 | `albF16` / `albHyb` (`treeImp`) | `-2.65%` / `-1.07%` | `-2.75%` / `-3.09%` | `99.9921%` / `100%` | Rejected (`< 5%`) |
| Live | `treeImp_f16` (candidate shared `retF16`) | `-1.79%` (`1.2836 -> 1.2606 ms`) | `+2.72%` (`0.9294 -> 0.9546 ms`) | `99.9973%` / `99.9972%` | Reverted (`1080p` regression) |
| Live | `treeMesh_f16` (candidate shared `retF16`) | `-1.62%` (`3.0666 -> 3.0168 ms`) | `-1.56%` (`1.7626 -> 1.735 ms`) | `99.9412%` / `99.9409%` | Reverted (mesh parity `< 99.99%`) |
| Live | `treeImp` / `treeMesh` `f32Fallback` | `-1.86%` / `+0.49%` | `-3.03%` / `-1.99%` | `100%` / `100%` | Preserved intact |

## Verification

Rebased cleanly onto `origin/main` (`b4cdaaf31`, `0` overlap with `caves-lighting/`, `trees/`, `groundcover/`, or `frame/hifi-hooks.ts`):

- **Sequential single-file `chromium-isolated --no-file-parallelism` browser suites (run after final `.ts` edits):** `4/4` files, `26/26` PASS:
  - `src/caves-lighting/pass.browser.test.ts`: `3/3` (`283ms`, `warm frame encode best=0.175 ms, f16=true, software=false`)
  - `src/trees/pass.browser.test.ts`: `11/11` (`337ms`, `warm encode CPU max=0.140 ms`)
  - `src/groundcover/pass.browser.test.ts`: `11/11` (`5823ms`, `Metal 3 1080p high gpu.groundcover (n=4): p50=0.5946 ms p95=1.3713 ms`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` (`45ms`)
- **Off-GPU workspace gates (verified on `d26dd2b1e` pre-log-amendment and re-run on final amended `HEAD`):**
  - `pnpm exec biome check --vcs-enabled=false packages/render/src/caves-lighting/pass.ts packages/render/src/caves-lighting/caves-lighting.test.ts` (`Checked 2 files in 87ms. No fixes applied.`)
  - `pnpm exec tsc -p packages/render/tsconfig.json --noEmit` (`0` errors)
  - `pnpm --filter @arcward/render exec vitest run --project node src/caves-lighting src/trees src/groundcover` (`12/12` files, `93/93` passed)
  - Full `@arcward/render` `vitest run --project node` (`280/280` files, `1767/1767` passed)
  - `node --experimental-strip-types tools/check/src/cli.ts` (all `17` checks passed: `layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`)
  - `pnpm --filter @arcward/web run build` (`2079 modules transformed`, `✓ built in 1.62s`)
  - `git merge-tree --write-tree origin/main HEAD` (`RC=0`)
