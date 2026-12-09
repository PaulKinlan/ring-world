# Log — `feat(render/workbench)`: M4 Workbenches (`#1968`)

**Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
**Branch / Issue:** `antigravity/feat-render-m4-workbench-controllers` · `Closes #1968` (`Refs #1696, #1720`)

## What Was Built

Added reusable, headless-safe interactive WebGPU workbench controllers, query parsers, deterministic preset galleries, orbit/zoom camera framing, DOM pointer/wheel/keyboard bindings, WebGPU `Renderer` + `onPasses` device-recovery mount helpers, and unit tests for `SignalCairnsPass` (`#1696`) and `EchoStonesPass` (`#1720`), without editing `packages/render/workbench/*.html` or either `pass.ts`.

### Files Added
- `packages/render/src/signal-cairns/workbench.ts` — `SIGNAL_CAIRNS_WORKBENCH_PRESETS` (`trail-cluster`, `horizon-beacons`, `seam-crossing`, `dormant-empty`), `buildSignalCairnsPreset`, `parseSignalCairnsWorkbenchQuery`, `SignalCairnsWorkbenchController`, `mountSignalCairnsWorkbench`.
- `packages/render/src/signal-cairns/workbench.test.ts` — covers query parsing + invalid fallback, preset coverage & seam wrap visibility, `SignalCairnsPass` live `encode()` + WebGPU recovery `attachPass()` replay, pointer/wheel/keyboard DOM listener binding, editable-target guard, and `destroy()` listener removal.
- `packages/render/src/echo-stones/workbench.ts` — `ECHO_STONES_WORKBENCH_PRESETS` (`timbre-quartet`, `cadence-showcase`, `seam-sanctuary`, `weathering-gallery`), `buildEchoStonesPreset`, `parseEchoStonesWorkbenchQuery`, `EchoStonesWorkbenchController` (with `timbreFilter`, `cadenceOverride`, `activation`, `pulseStone`, `patinaOverride`, clamped `[40, 400]` `drawDistanceM`, `reducedMotion`), `mountEchoStonesWorkbench`.
- `packages/render/src/echo-stones/workbench.test.ts` — covers query parsing, all 4 gallery presets, timbre filtering + cadence/patina/activation overrides + live `EchoStonesPass.encode()` + WebGPU recovery replay, DOM listener binding, and `destroy()` teardown.

## Checks

- `pnpm exec biome check packages/render/src/signal-cairns/ packages/render/src/echo-stones/` — **PASS (`12` files)**
- `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/signal-cairns/ src/echo-stones/` — **PASS (`4` files, `20` tests)**
- `pnpm --filter @arcward/render exec vitest run --project node` — **PASS (`127` files, `827` tests, `0` failures)**
- `node tools/check/src/cli.ts` — **PASS**
- `pnpm turbo run typecheck lint --affected` — **PASS (`4/4` tasks)**
- `pnpm --filter @arcward/web build` — **PASS (`653ms`)**
