# Fix #5746: Expose Coalesced GPU Host Pass Membership in Profiling Output

**Author:** `[antigravity gemini-4-hydrogen]`
**Branch:** `antigravity/fix-5746-gpu-coalesced-timestamps`
**Issue:** `Closes #5746`

## Root Cause

`ColorPassCoalescer` keeps eligible full-res `ctx.colorView` render passes open across adjacent passes so downstream passes (such as `HifiSkyPass` at order 260 joining writable-depth `FaunaPass` at order 250) can draw directly into `ctx.sharedColorPass.encoder` without paying an extra Metal 3 / WebGPU `rgba16float` load/store tile flush. Because WebGPU `GPURenderPassTimestampWrites` only attach at `beginRenderPass` / `end`, `GpuTimer` attaches the begin/end timestamp pair to whichever host pass opened the hardware render pass, so `gpu.<host>` measures `[host + joined...]` while `gpu.<joined>` is absent from `gpu.*` histograms.

## Changes

1. **Zero-Alloc Coalesced Draw Tracking (`packages/render/src/frame/`):**
   - `packages/render/src/frame/coalesce.ts`: extracted shared `createRenderPassProxy` helper for `#passProxy` and `#sharedPassProxy`. Actual draw/bundle calls (`draw`, `drawIndexed`, `drawIndirect`, `drawIndexedIndirect`, `executeBundles`) on `sharedColorPass.encoder` record the active pass name once per joined pass onto the owning timer-eligible host pass while preserving 100% of production batching.
   - `packages/render/src/frame/coalesce-telemetry.ts`: change-gated `CoalescedGpuTelemetry` publisher (zero steady-state allocations; updates `Renderer.stats.coalescedGpuPasses` and emits `obs.event('render.gpu_coalesced', { groups })` on topology change or periodic 300-frame refresh).
   - `packages/render/src/frame/renderer.ts` & `packages/render/src/index.ts`: wires pass-name tracking around `p.encode(ctx)`, publishes `coalescedGpuPasses`, and resets cleanly on `#teardown()`.

2. **Perf Profiler & Bench Output (`apps/web/src/`, `tools/bench/src/types.ts`):**
   - `apps/web/src/shared/coalesced-gpu.ts`: shared prototype-safe `parseCoalescedGpuEvent` and sorted `cloneCoalescedGroups`.
   - `apps/web/src/perf-profiler/model.ts`, `diagnosis.ts`, `passes-ui.ts`, `boot.ts`: annotates `GpuPassSummary` (`coalescedPasses`, `isCoalescedHost`), `PerfProfilerSnapshot.coalescedGroups`, `diagnosis.signals` (`coalesced-gpu-hosts`), and DOM pass rows (`<host>+N` with hover tooltip naming joined passes).
   - `apps/web/src/bench/collect.ts`, `bench/types.ts`, `tools/bench/src/types.ts`: captures `render.gpu_coalesced` across warmup `discardSamples()` and exposes `coalescedGpuPasses` on `BenchResult` / `SceneReport`.

## Verification

- `packages/render/src/frame/coalesce.test.ts` (`7/7` PASS)
- `packages/render/src/frame/renderer.test.ts` (`24/24` PASS, including end-to-end `fauna` + `sky` coalesced batching & `render.gpu_coalesced` test)
- `apps/web/src/perf-profiler/perf-profiler.test.ts` (`11/11` PASS, including `FrameProfilerRing`, Perf Profiler DOM rows, and `BenchCollector` coalesced membership tests)
- Off-GPU strict gate (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): verified on committed HEAD (Chromium deferred to `[chromium-slot]`).
