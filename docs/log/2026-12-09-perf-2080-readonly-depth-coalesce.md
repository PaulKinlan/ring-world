# 2026-12-09 — Perf #2080: Expose `hasReadOnlyDepth` on `SharedColorPass` / `ColorPassCoalescer`

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Closes:** `#2080` (`Refs #736`, discovered during `#1982` / `PR #1985`)
- **Branch:** `antigravity/perf-2080-readonly-depth-coalesce` (from `origin/main@feda7b80`)

## Root Cause & Motivation
- `AtmospherePass` (`order = 300`, `depthReadOnly: true`) and read-only-depth opaque passes open a coalesceable `ctx.colorView` render pass with `depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true }`.
- Previously `SharedColorPass` only exposed `{ encoder, hasDepth }`. Downstream full-screen/instanced overlay passes that do not test hardware depth could not tell whether `hasDepth: true` was read-only or writable (`WaterPass` at `280`), forcing `if (shared && !shared.hasDepth)` checks to flush the shared pass and reopen standalone depthless `rgba16float` render passes with full tile store+load barriers on Apple Metal 3 TBDR GPUs.

## Changes
- **Core Coalescing Infrastructure (`packages/render/src/frame/`):**
  - `hifi-hooks.ts`: Added `readonly hasReadOnlyDepth?: boolean` on `SharedColorPass`, `READ_ONLY_DEPTH_STENCIL` (`format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always'`), `createSharedColorPipelines` (sequential async pipeline creation with `shouldAbort()` guards so single-resolve async-cancellation mocks continue to work cleanly without Frame-0 compile hitches), `resolveSharedColorPipeline` (guards `!shared?.encoder` so a flushed reused `ColorPassCoalescer` slot never binds a stale depthless pipeline), and `applySharedColorViewport` (falls back from non-finite/`<= 0` `targets.internal*` to `ctx.width/height`).
  - `coalesce.ts`: Tracks `descriptor.depthStencilAttachment?.depthReadOnly === true` in `#activeReadOnlyDepth` and exposes `hasReadOnlyDepth` on `#sharedSlot` (reset cleanly in `begin`, `flush`, and `abandon`).
  - `coalesce.test.ts` & `coalesce.browser.test.ts`: Unit and live WebGPU (`ColorPassCoalescer` + full `Renderer` behind `AtmospherePass`) verification of `hasReadOnlyDepth: true` coalescing vs writable-depth standalone fallback with `0` validation errors.
- **Opted-in Post-Atmosphere Passes (`0` overlaps with open PRs):**
  - `clouds/pass.ts` (`CloudsPass`, order `310`, composite `#compPipeReadOnly`) + `clouds/lifecycle.test.ts`
  - `micro-life/pass.ts` (`MicroLifePass`, order `320`) + `micro-life/pass.test.ts` + `micro-life/pass.browser.test.ts` (updated `test-depth-atmo-host` `depthReadOnly: true` assertion to expect `lastCoalesced = true` and added a `depthReadOnly: false` writable-depth fallback check)
  - `ecology/pass.ts` (`EcologyPass`, order `325`) + `ecology/pass.test.ts`
  - `signal-cairns/pass.ts` (`SignalCairnsPass`, order `328`) + `signal-cairns/pass.test.ts`
  - `transit-ride/pass.ts` (`TransitRidePass`, order `328`) + `transit-ride/transit-ride.test.ts`
  - `weather/pass.ts` (`WeatherPass`, order `330`) + `weather/weather.test.ts`
  - `survey-lens/pass.ts` (`SurveyLensPass`, order `785`) + `survey-lens/pass.test.ts`
- **Explicitly Deferred (Disjoint-Scope Discipline):**
  - `waterfalls/pass.ts` (`PR #1985` open) and `weather-terminator/pass.ts` (`PR #2105` open on `weather-terminator/pass.browser.test.ts`) are deferred cleanly to a tiny follow-up once those PRs land on `main`. `packages/core` and `pnpm-lock.yaml` were not modified.

## Measurements (Real Apple Metal 3, `--headless` Chromium, `GpuTimer` `n = 14`, `0` uncaptured errors)
Measured across the full post-atmosphere stack (`AtmospherePass` + all 7 opted-in passes: `Clouds`, `MicroLife`, `Ecology`, `SignalCairns`, `TransitRide`, `Weather`, `SurveyLens`):

### Run 1 (`09:35:06Z` baseline / optimized sweep)

| Resolution & Mode | Render Passes / Frame | GPU `p50` (ms) | GPU `p95` (ms) | Delta vs `before-2080` | Delta vs `standalone` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `1080p` standalone (no coalescing) | `8` | `2.209` | `14.434` | — | — |
| `1080p` `before-2080` (depthless-only) | `2` | `1.145` | `2.099` | — | `-48.2%` |
| **`1080p` `after-2080` (`hasReadOnlyDepth`)** | **`1`** | **`0.456`** | **`0.532`** | **`-0.689 ms (-60.2%)`** | **`-1.753 ms (-79.3%)`** |
| `1440p` standalone (no coalescing) | `8` | `3.246` | `4.114` | — | — |
| `1440p` `before-2080` (depthless-only) | `2` | `1.452` | `2.194` | — | `-55.3%` |
| **`1440p` `after-2080` (`hasReadOnlyDepth`)** | **`1`** | **`0.782`** | **`1.906`** | **`-0.670 ms (-46.1%)`** | **`-2.464 ms (-75.9%)`** |

### Run 2 (`09:37:59Z` paired timing + fresh 4-frame IEEE-754 `f16` `rgba16float` parity)

| Resolution & Mode | Render Passes / Frame | GPU `p50` (ms) | GPU `p95` (ms) | Delta vs `before-2080` | Delta vs `standalone` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `1080p` standalone (no coalescing) | `8` | `4.705` | `10.483` | — | — |
| `1080p` `before-2080` (depthless-only) | `2` | `1.127` | `3.313` | — | `-76.0%` |
| **`1080p` `after-2080` (`hasReadOnlyDepth`)** | **`1`** | **`0.840`** | **`2.582`** | **`-0.287 ms (-25.5%)`** | **`-3.865 ms (-82.2%)`** |
| `1440p` standalone (no coalescing) | `8` | `7.971` | `11.418` | — | — |
| `1440p` `before-2080` (depthless-only) | `2` | `2.041` | `3.402` | — | `-74.4%` |
| **`1440p` `after-2080` (`hasReadOnlyDepth`)** | **`1`** | **`1.097`** | **`2.936`** | **`-0.944 ms (-46.2%)`** | **`-6.874 ms (-86.2%)`** |

- **Bit-exact IEEE-754 `float16` parity (`1920x1080` `rgba16float`, fresh 4-frame standalone vs `hasReadOnlyDepth` coalesced):** **`diffPixels = 0` (`0.00%` of `2,073,600` pixels), `maxAbsDiff = 0`**, `0` uncaptured WebGPU validation errors.

## Verification
- `pnpm exec biome check` on all touched files: PASS (`0` fixes).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec vitest --project node run`: PASS (`126/126` files, `834/834` tests).
- `pnpm --filter @arcward/render exec vitest --project chromium-isolated run` (`coalesce`, `renderer`, `clouds`, `micro-life`, `weather`, `weather-terminator`, `ecology`, `signal-cairns`, `survey-lens`, `transit-ride`): PASS (`10/10` files, `32/32` tests in `4.07s` on Apple Metal 3 `--headless`).
- `pnpm turbo run typecheck lint --affected` (`4/4` tasks): PASS.
- `pnpm --filter @arcward/web run build` (`757` modules, `650ms`): PASS.
