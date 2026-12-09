# 2026-12-09 — Live Frame-Time & GPU Pass Profiler Flag (`?flags=perf-profiler`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-web-perf-profiler`
- **Track:** Live Perf Tooling (`#3127`)

## What changed

- Added **`apps/web/src/perf-profiler/model.ts`**:
  - Zero-dependency `FrameProfilerRing` tracking a rolling `300`-frame `Float64Array` ring buffer (`p50`, `p95`, `p99`, `mean`, `worst`, `fpsEst`, `hitches > 20 ms`, `longtask` fallback counter, tab-pause `> 1,000 ms` rejection) and live `@arcward/obs` `gpu.*` + `render.frame` histogram summaries sorted descending by `p50Ms`.
  - Structured JSON serializer (`formatPerfSnapshotJson`) and SVG polyline generator (`buildSparklinePoints`).
- Added **`apps/web/src/perf-profiler/boot.ts`**:
  - Attaches an `@arcward/obs` sink onto `app.hub` + lightweight rAF loop (`4 Hz` UI repaint cadence) + `PerformanceObserver('longtask')` fallback + `window.__arcwardPerfProfiler` programmatic snapshot API.
  - Mounts a compact, default-collapsed bottom-left WCAG 2.2 AA, zero-`innerHTML`, `#5106`-compliant HUD (`left: 12px; bottom: 52px; z-index: 12`) toggled via collision-free **`Alt+Shift+O`** (`KeyO`, verified zero collisions across `apps/web/src/` and `packages/ui/src/`), with capture-phase `Escape` close, SVG sparkline (`16.7 ms` & `20 ms` reference lines), top-6 GPU pass bars, **Copy JSON** button, and full idempotent `stop()` teardown (removing DOM, ref-counted `<style>`, `obs` sink, listeners, and global handle).
- Added cold-boot-diet-safe lazy flag **`apps/web/src/flags/perf-profiler.ts`** (zero eager heavy-package imports; auto-discovered by Flag Hub `#2328`).
- Added unit tests **`apps/web/src/perf-profiler/perf-profiler.test.ts`**.

## Checks Run

- `node tools/check/src/cli.ts`: PASS (14/14 checks incl. `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`)
- `biome check` on all 4 new files: PASS (`0` errors, `0` warnings)
- `@arcward/web tsc --noEmit` (browser + `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web` Node Vitest (`perf-profiler`, `flag-hub/catalog`, `skeleton/flags`): PASS
- `@arcward/web vite build`: PASS
