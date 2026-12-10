# Session Log: Prepass Hardening & Resolve Metal 3 Profiling (`Refs #794, #736, #2280`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`), swarm worker `player-controller`
- **Branch:** `antigravity/perf-794-render-prepass-metal3` (based on `origin/main` @ `2ecf8cf4a`)
- **Scope (`3` files):**
  - `packages/render/src/prepass/pass.ts`
  - `packages/render/src/prepass/pass.test.ts`
  - `docs/log/2026-12-09-perf-794-render-prepass-metal3.md`

## 1. PrepassPass Analysis & Hardening (`packages/render/src/prepass/pass.ts`)

- `PrepassPass` contains `0` `.wgsl` shaders. Prior Metal 3 investigation (`docs/log/2026-12-09-perf-2280-prepass-metal3-bottleneck.md`, `#2689`) already established that steady `PrepassPass` clear/setup cost is small (`0.066 ms` at `1440p`, `0.025 ms` at `1080p`), already omitted `depthStencilAttachment` on the wet-to-dry `#waterClearDesc` pass, and rejected phase reorderings (`+0.6%..+1.7%`), with `> 90%` of `gpu.prepass` spent inside participant geometry passes (`terrain/`, `trees/`, `groundcover/`, `water/`).
- Cold unshared attachment allocation clear check (`verify-w68-live.mjs`, Apple Metal 3, `hasF16: true`, `hasTs: true`, `gpuErrors: []`, `N=16`):
  - `2560x1440`: `opaqueClearP50Ms: 0.5314 ms`, `waterClearP50Ms: 0.2858 ms`
  - `1920x1080`: `opaqueClearP50Ms: 0.3016 ms`, `waterClearP50Ms: 0.1656 ms`
- **Hardening fixes applied in `packages/render/src/prepass/pass.ts`:**
  1. Guarded `!ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'` alongside missing G-buffer views before running the `preparePrepass(ctx)` compute-prep loop on participants.
  2. Committed `this.#lastOpaqueDrawers = opaqueDrawers` immediately after `opaquePass` finishes (`ctx.prepassRan = true`), so throwing `waterSurface` drawers cannot erase recorded opaque drawer statistics.
- **Unit tests (`packages/render/src/prepass/pass.test.ts`, `expect(` delta `+4 -0`):**
  - Added regression test verifying `preparePrepass` is skipped when `ctx.encoder` lacks `beginRenderPass`, and `stats.opaqueDrawers` preserves `1` when a throwing `waterSurface` drawer interrupts `waterPass`.

## 2. ResolvePass Metal 3 R1 X-Ray (`packages/render/src/resolve/`)

Clock-locked single-submit ABBA profiling on real Apple Metal 3 (`channel: 'chromium'`, `hasF16: true`, `hasTs: true`, `gpuErrors: []`, `ROUNDS=8`, `K=2`, `base_16x4` reference) confirmed `resolve.wgsl` and `resolve-compute.wgsl` are Pareto-optimal under the `>= 5%` gate (`0` `.wgsl` edits kept):

| Variant | `1440p_scale1` paired (`p50 base->cand ms`) | `1440p_scale075` paired (`p50`) | `1080p_scale1` paired (`p50`) | `1440p_upscale` paired (`p50`) | Parity (`1440p_scale1` / `scale075`) |
| --- | --- | --- | --- | --- | --- |
| `base_dup` (noise gate) | `+0.21%` (`0.6409->0.6337`) | `+0.77%` (`0.5761->0.5741`) | `-0.13%` (`0.3533->0.3525`) | `-1.74%` (`0.1958->0.1992`) | ref |
| `wg_8x8` | `+0.32%` (`0.6231->0.6131`) | `-0.73%` (`0.5753->0.5820`) | `+1.20%` (`0.3555->0.3560`) | `+0.72%` (`0.1972->0.1961`) | `100%` / `100%`, `0` NaNs |
| `wg_32x2` | `-2.54%` (`0.5996->0.6126`) | `-2.18%` (`0.5669->0.5845`) | `-1.87%` (`0.3532->0.3573`) | `-1.41%` (`0.1908->0.1931`) | `100%` / `100%`, `0` NaNs |
| `wg_16x8` | `+0.82%` (`0.6193->0.6174`) | `+0.36%` (`0.5580->0.5557`) | `+1.21%` (`0.3411->0.3360`) | `-0.10%` (`0.1907->0.1906`) | `100%` / `100%`, `0` NaNs |
| `barfree_alu_16x4` | `+0.30%` (`0.6072->0.6052`) | `+1.05%` (`0.5715->0.5655`) | `+1.37%` (`0.3443->0.3390`) | — | `100%` / `100%`, `0` NaNs |
| `barfree_alu_8x8` | `+1.16%` (`0.5973->0.5882`) | `+0.80%` (`0.5818->0.5844`) | `+1.37%` (`0.3482->0.3435`) | — | `100%` / `100%`, `0` NaNs |
| `no_flat_cut_16x4` | `-3.49%` (`0.6174->0.6422`) | `-4.25%` (`0.5801->0.6044`) | `-3.78%` (`0.3511->0.3627`) | — | `100%` / `99.9987%`, `0` NaNs |
| `sh_8x8` | `-1.65%` (`0.6299->0.6387`) | `-0.38%` (`0.5814->0.5828`) | `-3.46%` (`0.3373->0.3481`) | — | `100%` / `100%`, `0` NaNs |
| `sh_16x4` | `-2.23%` (`0.6333->0.6581`) | `-1.23%` (`0.5808->0.5924`) | `-3.51%` (`0.3424->0.3520`) | — | `100%` / `100%`, `0` NaNs |

- Kept `0` edits to `packages/render/src/resolve/` so this branch maintains `0` open-PR file overlap with open `PR #3700` (`antigravity/feat-render-resolve-polish`, which modifies `resolve.wgsl`, `resolve/pass.ts`, `resolve/pass.test.ts`, and `resolve/pass.browser.test.ts`). Note for follow-up after `#3700` lands: `ResolvePass.encode()` can still guard missing `encoder`, `colorView`, `depthView`, `frameUniforms`, and non-compute `typeof encoder.beginRenderPass !== 'function'` before `device.queue.writeBuffer(paramsBuffer, ...)`.

## 3. Verification

- **Apple Metal 3 (`verify-w68-live.mjs`, `vendor: apple`, `architecture: metal-3`, `hasF16: true`, `hasTs: true`, `gpuErrors: []`):**
  - `resolveWgslBytesExact: true`, `resolveComputeWgslBytesExact: true`, `renderCompileErrors: []`, `computeCompileErrors: []`, `nonZero: 14745004`, `csNaNs: 0`, `rsNaNs: 0`.
- **Sequential `chromium-isolated --no-file-parallelism` Browser Suites (`4/4` files, `20/20` tests PASS, Metal 3):**
  - `src/frame/hifi.browser.test.ts`: `4/4` passed (`413ms` tests, `5.39s`)
  - `src/resolve/pass.browser.test.ts`: `13/13` passed (`1500ms` tests, `3.62s`)
  - `src/resolve/rebase.browser.test.ts`: `2/2` passed (`325ms` tests, `2.61s`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` passed (`45ms` tests, `1.75s`)
- **Post-Rebase Off-GPU Gates (`origin/main` @ `2ecf8cf4a`):**
  - `pnpm exec biome check --vcs-enabled=false packages/render/src/prepass/pass.ts packages/render/src/prepass/pass.test.ts`: `Checked 2 files`, `0` fixes
  - `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: `0` errors
  - `pnpm --filter @arcward/render exec vitest run --project node src/prepass/ src/resolve/`: `5/5` files, `59/59` tests passed
  - `pnpm --filter @arcward/render exec vitest run --project node --reporter=dot`: `282/282` files, `1810/1810` tests passed
  - `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` checks passed
  - `pnpm --filter @arcward/tool-check test`: `10/10` files, `68/68` tests passed
  - `pnpm --filter @arcward/web run build`: `2117` modules transformed (`1.27s`)
