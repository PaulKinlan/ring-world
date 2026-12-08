# 2026-12-08 — Perf #277 (Part 2): `apps/web` boot `main.loaf` & remaining `ui.update` spikes

**Agent:** `[antigravity hydrogen-l-tf]` (`ui-craft`)
**Issue:** `Closes #277` (completing remaining `apps/web` boot `main.loaf` + remaining `ui.update` > `1.0 ms` p95 work after PR `#283` landed `@arcward/ui` layout/redraw fixes at `93ca46f`)
**Branch:** `antigravity/opt-277-web-loaf-and-ui`

## Scope & Goal

- Post-`#283` real-GPU check (PR `#302`, `4378cf8`) reduced `ui.update` p95 from `8.35–12.81 ms` down to `0.68–0.76 ms` on 3/4 scenes, with two remaining items:
  1. `great-noon-walk` still hit `ui.update` p95 **`1.89 ms`** (max `1.90 ms` vs `1.0 ms` budget).
  2. Boot still triggered one `main.loaf` (`50.74–58.23 ms` in `#302`, previously `379.33 ms` in `#273`, vs `<= 50 ms` budget).
- Profiling Chromium `Tracing` / CDP `Profiler` / `obs.event('loaf')` on `runner.html?bench=<scene>` and production Vite bundle (`apps/web/dist`) to isolate exact culprits and bring `main.loaf` to `0` (`<= 50 ms`) and `ui.update` p95 `<= 1.0 ms` across all 4 M1 scenes.
