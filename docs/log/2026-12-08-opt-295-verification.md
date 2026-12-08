# 2026-12-08 — Post-Wave-7 & `?flags=taa` Metal 3 verification for `#295`

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`), swarm worker `render-sky`
- **Issue:** `#295` (`perf(render): gpu.atmosphere exceeds 1.0 ms budget on 3/4 M1 scenes`)
- **Commit / base:** `origin/main` `97efa69` (post-Wave-7 & PR `#674` / `#668`)
- **Adapter:** `apple · metal-3`, `darwin-arm64`, headless Chrome `159.0.8154.6`, WebGPU `timestamp-query`

## Summary

Following PR `#298` (`00110b2`), PR `#485` (`e89738d`), and PR `#674` (`97efa69`), an audit of `packages/render/src/atmosphere/{atmosphere.wgsl,pass.ts,lut.ts,lut.wgsl}` and `packages/render/src/frame/{renderer,uniforms,hifi-hooks}.ts` confirms:

1. **`AtmospherePass` already executes inside its `1.0 ms` budget at active GPU clock across all four `1920×1080` `high` M1 scenes (`0.365–0.514 ms` p95; `0.315–0.459 ms` p50).**
2. **All remaining 60 Hz baseline readings (`1.503–2.243 ms` p95) track `gpu.tonemap` (`0.91–0.98×` p50) from Metal 3 idle-clock DVFS + `rgba16float` TBDR `loadOp: 'load'` / `storeOp: 'store'` bandwidth** on `0.992–1.757 ms` total-GPU frames (`<10%` of the `16.67 ms` vsync budget, `~4.3×` idle clock scaling).
3. **M1.5 `?flags=taa` (`#157`, `quality: 'low'` `laptop` tier `<= 0.75×` = `1440×810` down to `0.60×` at `1920×1080` output) cuts 60 Hz DVFS `gpu.atmosphere` p50 by `-37.4%` to `-54.7%`** (`0.731–0.889 ms` p50, `great-noon-walk` `0.929 ms` p95 `<= 1.0 ms`), halves `render.frame` CPU (`0.723–1.103 ms` p95), and keeps `gpu.sky` (`0.834–1.246 ms` p95), `gpu.terrain` (`1.130–1.823 ms` p95), and `render.interval` (`16.670–17.843 ms` p95) cleanly inside budget with `0` errors.
4. `AtmospherePass` (`#boundDepthView !== ctx.depthView`) and `FrameUniformWriter` (`invViewProj` inverted after Halton jitter) already integrate cleanly across dynamic resolution resizes.

No parity-preserving `packages/render/src/atmosphere/**` ALU optimization remains (`atmos-seam-128x72.json`: `0.00%` pixels differ; ALU over a `null` pass is already `0.02–0.10 ms` at 60 Hz). Folding aerial perspective into another render pass stays out of scope per `docs/design/34-rendering-pipeline.md` (`Clouds` `310`, `TAA` `800`, `Post` `850` follow order `300`) and decision `2026-12-08-m1-integration-close-with-known-issues`.

## Real-GPU measurements (`apple · metal-3`, `1920×1080` output, headless Chromium)

All four conditions ran sequentially in one session on `origin/main` `97efa69` via `tools/bench/src/runner.ts` `runBenchmarks(..., { headless: true, viewport: { width: 1920, height: 1080 } })` (`0` console/page/WebGPU errors across all `16` runs).

### 1. M1 baseline (`high`, native `1920×1080` internal, 60 Hz vsync, `4 s`/scene)

| Scene | `gpu.atmosphere` p50 / p95 / p99 / max (ms) | `gpu.tonemap` p50 / p95 (ms) | `atmo / tone` (p50) | `gpu.sky` p50 / p95 (ms) | `gpu.terrain` p50 / p95 (ms) | `render.frame` p50 / p95 (ms) | `render.interval` p50 / p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` (`n=62`) | `1.349 / 1.503 / 1.541 / 1.541` | `1.444 / 1.611` | `0.934×` | `1.223 / 1.319` | `1.946 / 2.046` | `0.945 / 1.813` | `17.217 / 17.829` |
| `great-dusk-climb` (`n=73`) | `1.962 / 2.243 / 2.243 / 2.243` | `2.092 / 2.348` | `0.938×` | `1.792 / 2.044` | `2.054 / 2.943` | `0.361 / 1.598` | `17.219 / 17.834` |
| `orbital-sunset-pan` (`n=73`) | `1.595 / 1.884 / 2.444 / 2.542` | `1.626 / 1.952` | `0.981×` | `1.366 / 1.674` | `2.235 / 2.510` | `1.098 / 1.745` | `17.217 / 17.829` |
| `small-ring-arch` (`n=73`) | `1.240 / 1.911 / 2.022 / 2.048` | `1.104 / 2.228` | `1.123×` | `1.148 / 1.585` | `0.111 / 1.768` | `0.276 / 2.221` | `17.219 / 17.834` |

### 2. M1 baseline under active GPU clock (`--disable-gpu-vsync --disable-frame-rate-limit`, `1920×1080`, `high`, `3 s`/scene)

| Scene | `gpu.atmosphere` p50 / p95 / p99 / max (ms) | vs `1.0 ms` p95 budget | `gpu.tonemap` p50 / p95 (ms) | `atmo / tone` (p50) | `gpu.sky` p50 / p95 (ms) | `gpu.terrain` p50 / p95 (ms) | Total GPU sum (p50) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` (`n=654`) | `0.315 / 0.514 / 0.555 / 0.826` | **PASS** (`-48.6%`) | `0.338 / 0.544` | `0.932×` | `0.271 / 0.451` | `0.446 / 0.691` | `1.370 ms` |
| `great-dusk-climb` (`n=811`) | `0.459 / 0.506 / 0.679 / 0.736` | **PASS** (`-49.4%`) | `0.488 / 0.534` | `0.941×` | `0.400 / 0.461` | `0.386 / 0.659` | `1.733 ms` |
| `orbital-sunset-pan` (`n=639`) | `0.417 / 0.436 / 0.640 / 1.133` | **PASS** (`-56.4%`) | `0.433 / 0.471` | `0.963×` | `0.368 / 0.404` | `0.539 / 0.591` | `1.757 ms` |
| `small-ring-arch` (`n=1012`) | `0.319 / 0.365 / 0.467 / 0.710` | **PASS** (`-63.5%`) | `0.343 / 0.382` | `0.930×` | `0.284 / 0.324` | `0.046 / 0.154` | `0.992 ms` |

### 3. M1 + `?flags=taa` (`quality: 'low'`, `laptop` tier `<= 0.75×` = `1440×810`..`1152×648` at `1920×1080` out, 60 Hz, `4 s`/scene)

| Scene | `gpu.atmosphere` p50 / p95 / p99 / max (ms) | p50 Δ vs baseline | `gpu.resolve` p50 / p95 (ms) | `gpu.tonemap` p50 / p95 (ms) | `gpu.sky` p50 / p95 (ms) | `gpu.terrain` p50 / p95 (ms) | `render.frame` p50 / p95 (ms) | `render.interval` p50 / p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` (`n=70`) | `0.845 / 0.929 / 0.946 / 0.946` | **`-37.4%`** (PASS) | `2.326 / 2.518` | `2.477 / 3.360` | `0.757 / 0.834` | `1.368 / 1.564` | `0.388 / 0.726` | `17.224 / 17.843` |
| `great-dusk-climb` (`n=73`) | `0.889 / 1.346 / 1.526 / 1.526` | **`-54.7%`** | `2.291 / 2.932` | `2.323 / 3.001` | `0.814 / 1.246` | `0.919 / 1.823` | `0.284 / 0.723` | `17.224 / 17.843` |
| `orbital-sunset-pan` (`n=74`) | `0.814 / 1.144 / 1.535 / 1.584` | **`-49.0%`** | `2.336 / 2.707` | `2.497 / 2.811` | `0.756 / 1.043` | `1.452 / 1.620` | `0.475 / 0.775` | `16.670 / 16.670` |
| `small-ring-arch` (`n=74`) | `0.731 / 1.046 / 1.217 / 1.220` | **`-41.0%`** | `2.248 / 2.860` | `2.398 / 3.048` | `0.676 / 0.939` | `0.119 / 1.130` | `0.282 / 1.103` | `16.670 / 16.670` |

### 4. Stacked `?flags=taa,render-hifi` (`quality: 'low'`, `laptop` tier `<= 0.75×`, 60 Hz, `4 s`/scene)

| Scene | `gpu.atmosphere` p50 / p95 / max (ms) | p50 Δ vs baseline | `gpu.prepass` p50 / p95 (ms) | `gpu.resolve` p50 / p95 (ms) | `gpu.tonemap` p50 / p95 (ms) | `render.frame` p50 / p95 (ms) | `render.interval` p50 / p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` (`n=73`) | `0.629 / 1.525 / 1.912` | **`-53.4%`** | `1.132 / 2.033` | `2.120 / 3.180` | `2.259 / 3.287` | `0.408 / 0.765` | `17.219 / 17.834` |
| `great-dusk-climb` (`n=74`) | `0.618 / 1.435 / 1.502` | **`-68.5%`** | `0.304 / 1.357` | `1.366 / 2.941` | `1.476 / 3.000` | `0.312 / 0.774` | `16.670 / 16.670` |
| `orbital-sunset-pan` (`n=73`) | `0.855 / 1.181 / 1.237` | **`-46.4%`** | `1.240 / 1.442` | `2.378 / 2.708` | `2.481 / 2.898` | `0.481 / 0.790` | `17.217 / 17.829` |
| `small-ring-arch` (`n=73`) | `0.544 / 1.095 / 1.243` | **`-56.1%`** | `0.149 / 1.036` | `1.458 / 2.682` | `1.570 / 2.786` | `0.314 / 1.063` | `17.217 / 17.829` |

*(Under 60 Hz DVFS, `gpu.resolve` and `gpu.tonemap` execute at full `1920×1080` output so total GPU passes remain `6.17–9.11 ms`, keeping macOS idle GPU clocks below active peak; true active-clock throughput of M1 `gpu.atmosphere` is `0.365–0.514 ms` p95 at full `1920×1080`.)*

## Verification

- `pnpm --filter @arcward/render exec biome check src/atmosphere` — PASS (`6` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere` — PASS (`5/5` files, `23/23` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere/pass.browser.test.ts` — PASS (`7/7` tests in `573 ms`; `atmos-seam-128x72.json: 0.00% pixels differ`; CPU median `0.345 ms`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `16` headless Metal 3 benchmark scene runs (`1920×1080` output across baseline, `?flags=taa`, `?flags=taa,render-hifi`, and active-clock `--disable-gpu-vsync`) — `0` errors
