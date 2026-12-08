# 2026-12-08: implementation plan and task breakdown (Claude, Opus 5.5)

- Paul asked for a concrete implementation plan and a breakdown into async tasks that
  many agents can build in parallel. Wrote `docs/plan/2026-12-08-implementation-plan.md`
  (packages and layers, contracts, determinism rules, coordinates and tiles, thread and
  message layout, worldgen, rendering, light, telemetry and collector, tooling, Cloudflare,
  benchmarks, waves and critical path) and 30 task files in `docs/tasks/`, format in
  `docs/tasks/README.md`.
- Folded in the core loop and player movement design from PR 8 (sections 20 and 21):
  debug fly camera on a log speed scale, capsule controller in the sim worker, the
  survey pointer, float64 positions in shared buffers, one wrapped-difference function,
  floating origin with tiles relative to their corner, sky set-up in float64 on the CPU.
- New determinism rule worth knowing: `Math.sin/cos/exp/log/pow` are not exactly
  specified in ECMAScript and may differ between engines, so generation code uses a
  `detmath` package built from exactly specified operations. Proposed, enforced by a lint check.
- Circumference is quantised to multiples of 2^18 m so every terrain tile level wraps
  exactly; this is a small change to ring radii, recorded in the plan.
- Checked: Cloudflare Workers static assets support `run_worker_first`, so the Worker
  can add isolation and reporting headers to every asset response. Not checked here:
  headless WebGPU on CI runners, the exact name of the `Document-Policy` crash stack
  option, and `not_found_handling` option names; each is a step in its task.
- Left open for Paul: P1 to P5 in the plan's last section. No tasks started; no issues created.
