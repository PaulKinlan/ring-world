# @arcward/tool-bench

Benchmark scenes, Playwright runner, baseline comparisons and real-GPU checks (`--gpu-check`).

- **Layer:** 8. May depend only on packages of a lower layer: none.
- **Tasks:** `bench-harness` (see `docs/tasks/bench-harness.md`, GitHub issue #28).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md` (section 13).

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Usage

```bash
pnpm bench                                  # run all four M1 scenes in headless Chromium
pnpm bench great-noon-walk                  # run a single scene
pnpm bench --duration 6                     # scale keyframe timing to 6 s (fast local/CI check)
pnpm bench --save main                      # save baseline to .logs/bench/main.json
pnpm bench --compare main                   # compare against .logs/bench/main.json
pnpm bench --compare main --fail-on-regression 10
pnpm bench --headed                         # run headed on the real hardware GPU
pnpm bench --list                           # list discovered scenes and gpu-check specs
pnpm bench --gpu-check <task-id>            # real-GPU check (refuses software adapters)
pnpm bench --flash-check [scene...]         # WCAG 2.2 SC 2.3.1 <= 3 Hz flash-rate gate (#184)
```

## Scenes (`tools/bench/scenes/*.ts`)

One file per scene, discovered by folder scan (no registry to edit). Each file default-exports
a `BenchScene`:

- `id`: matches filename without `.ts`
- `description`: short summary
- `address`: world URL path and query (e.g. `/r/amber-hollow?class=great&t=0.5`)
- `quality`: `'low' | 'high'`
- `durationS`: nominal scene duration in seconds
- `keyframes`: `BenchKeyframe[]` (`{ atS, pos: { ts0, s, u, h }, look: [yaw, pitch] }`, radians)
- `flags` (optional): extra `?flags=` names to enable

M1 scenes: `great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`, `small-ring-arch`.

## Output format

### Terminal table

Prints run metadata (git SHA, branch, GPU mode, Chrome version), followed by one section per
scene with `p50`, `p95`, `p99`, and `max` (in milliseconds) grouped by `thread` (`render.frame`,
`sim.tickMs`, `ui.update`, `main.loaf`, ...) and `pass` (`render.encode`, `gpu.sky`, `gpu.terrain`,
...). Across 5-second `obs` histogram windows, `p50` is the count-weighted upper median of window
medians while `p95`, `p99`, and `max` take the worst window so slow segments are never averaged
away. When `--compare <baseline>` is given, adds delta percentages (`p50` / `p95`) and marks
regressions exceeding the threshold (default `10%`, subject to `MIN_REGRESSION_ABS_MS = 0.2 ms`).
The baseline is read before writing any new report or `--save` output.
GPU pass timings (`gpu.*`) collected on software adapters (SwiftShader, llvmpipe, etc.) are
omitted from performance tables and never compared as regressions (decision
`2026-12-08-rr4-real-gpu-checks`).

### JSON report (`.logs/bench/latest.json`, never committed)

```json
{
  "v": 1,
  "timestamp": "2026-12-08T04:00:00.000Z",
  "gitSha": "abc123456789",
  "branch": "main",
  "platform": "darwin-arm64",
  "chromeVersion": "159.0.8154.6",
  "gpuMode": "hardware | software | headless",
  "scenes": [
    {
      "scene": "great-noon-walk",
      "address": "/r/amber-hollow?class=great&t=0.5",
      "quality": "high",
      "durationS": 60,
      "elapsedMs": 61420.5,
      "firstFrameMs": 312.4,
      "adapter": { "vendor": "apple", "architecture": "metal-3", "description": "Apple M3 Pro" },
      "isSoftwareAdapter": false,
      "timestamps": true,
      "threads": {
        "render.frame": { "count": 3600, "p50": 1.12, "p95": 1.84, "p99": 2.31, "max": 3.4 },
        "sim.tickMs": { "count": 3600, "p50": 0.14, "p95": 0.28, "p99": 0.42, "max": 0.85 }
      },
      "passes": {
        "gpu.sky": { "count": 3600, "p50": 0.45, "p95": 0.62, "p99": 0.78, "max": 1.12 }
      },
      "hists": {},
      "counts": {},
      "errors": []
    }
  ]
}
```

## Real-GPU checks (`tools/bench/gpu-checks/<task-id>.ts`)

Each render task owns its own file at `tools/bench/gpu-checks/<task-id>.ts` (discovered by
folder scan), default-exporting a `GpuCheckSpec`:

- `taskId`: matches `docs/tasks/<task-id>.md`
- `flags`: optional feature flags enabled for all scenes/shots
- `scenes`: scene ids or inline `BenchScene` objects to measure
- `screenshots`: full-resolution screenshots (`{ name, address, quality?, viewport?, settleMs?, caption? }`)
- `captures`: short WebM video captures (`{ name, scene, viewport?, durationS?, caption? }`)
- `budgetsMs`: optional per-metric budgets in ms

`pnpm bench --gpu-check <task-id>` reads the `## Needs a real GPU` section of
`docs/tasks/<task-id>.md`, verifies the Chromium WebGPU adapter is real hardware (refuses
software adapters), saves PNG screenshots and WebM captures under
`docs/log/gpu/<YYYY-MM-DD>-<task-id>/`, and writes `docs/log/gpu/<YYYY-MM-DD>-<task-id>.md`.

## Test in under 30 seconds

```bash
pnpm test tool-bench
```

or, from this folder, `pnpm vitest run`.

## Do not touch

Files outside `tools/bench/**` (except `apps/web/src/bench/**` and `.github/workflows/nightly.yml`
owned by `bench-harness`). Note that `tools/bench/gpu-checks/<task-id>.ts` files belong to their
own tasks. Root files and the lock file change only in dependency pull requests.
