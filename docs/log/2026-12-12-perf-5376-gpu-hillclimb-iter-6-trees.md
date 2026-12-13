# Track B GPU Auto-Research Hill-Climbing Iteration #6: TreePass Wave-Aggregated Subgroup Compaction & `tf16` Lighting (`Refs #5376, Refs #4722`)

- **Date:** 2026-12-12
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Scope:** Strictly inside `packages/render/src/trees/**` + this log (`0` edits to `terrain/`, `water/`, `shadows/`, `ambient/`, `reflections/`, `frame/`, `groundcover/`, `atmosphere-hifi/`, `terrain-clipmap/`, or `apps/web/**`).

## 1. Hypotheses Staged

1. **`H1` (`packages/render/src/trees/subgroups.ts`, `cull.wgsl`, `shadow-cull.wgsl`, `pass.ts`, `shadow-caster.ts`):**
   - Hardware `subgroups` (`deviceHasSubgroups(device)`) wave-aggregated bucket compaction inside `csScatter` (`cull.wgsl`) and `csShadowScatter` (`shadow-cull.wgsl`), gated cleanly behind runtime fallback to the baseline scalar scatter path and exposing `cullUsingSubgroups` / `usingSubgroups` (plus `TreePassOptions.cullSubgroups` for clean paired testing).
   - Replaces non-uniform early returns inside `csScatter` / `csShadowScatter` with converged lane masks (`subgroupAny` exit on empty waves) and coalesces `reserveTreeSlotSubgroup` / `reserveShadowSlotSubgroup` via `subgroupMin` + `subgroupAdd` + `subgroupExclusiveAdd` + leader `atomicAdd` / `atomicLoad` + `subgroupOr`, issuing one set of global storage atomics per active unique bucket per subgroup instead of per surviving instance.
2. **`H2` (`packages/render/src/trees/lighting.ts`):**
   - Evaluates `rawNdotL = dot(tvec3(N), tvec3(L))`, `ndotlH`, `wrapLeafH`, and `litTermH` inside `shadeTreeLit` in native `tf16` (`f16` when `shader-f16` is active) while preserving every `pass.ts` string-replacement hook intact.

## 2. File LOC & Static Guards

- `packages/render/src/trees/subgroups.ts`: `492 <= 600` LOC
- `packages/render/src/trees/pass.ts`: `2774 <= 2782` (frozen allowlist cap)
- `packages/render/src/trees/shadow-caster.ts`: `754 <= 765` (frozen allowlist cap)
- `packages/render/src/trees/lighting.ts`: `283 <= 600` LOC
- `packages/render/src/trees/subgroups.test.ts`: `261 <= 600` LOC
- `packages/render/src/trees/subgroups.browser.test.ts`: `144 <= 600` LOC

## 3. Verification Status

- **Off-GPU Node & Static Guards:**
  - `packages/render/src/trees/` Node suite (`9` test files incl. `subgroups.test.ts`) + `tools/check` `wgsl` static `select(matCxR)` / `enable` checks via `TURBO_FORCE=true pnpm check --strict --browser=none`.
- **Apple Metal 3 WebGPU Hardware Benchmarks & Visual Parity (`[chromium-slot]` queued):**
  - Pending `[chromium-slot]` turn for paired Design 64 `ABBAABBA` (`macbook-into-the-ground-high`, `macbook-coastal-high`, `great-forest-walk` + DVFS `/ gpu.resolve`), `17/17` `visual.test.ts`, `subgroups.browser.test.ts`, and final `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`.
