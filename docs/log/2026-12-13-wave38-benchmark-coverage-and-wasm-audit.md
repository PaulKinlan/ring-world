# 2026-12-13 — Wave 38: Full-Game Benchmark Coverage, 176-WASM Lifecycle Audit, LLM WASM Decision Framework & 10 Disjoint Issues

- **Tool / Model:** `[antigravity wave38-auditor-sharder]`
- **Branch:** `antigravity/plan-wave38-full-benchmarks-and-wasm-audit` (cut from `origin/main` `49f0dff4a`)
- **Decision:** `docs/decisions/2026-12-13-full-game-benchmark-coverage-and-wasm-lifecycle.md` (`status: accepted`, Paul approval `2026-12-13 09:22 UTC`)
- **Design Framework (externally shareable with the WASM team):** `docs/design/70-llm-wasm-decision-framework.md`
- **Empirical Audit Report:** `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md`

---

## 1. What Was Done

1. **Built `@arcward/web` production bundle (`vite v8.3.8`, `990` JS chunks in `apps/web/dist/assets/`) and ran a full empirical Node/V8 (`v26.8.2`, `darwin-arm64`) audit across the entire repository:**
   - Parsed binary WebAssembly sections (`0..11`) across all **`176` checked-in `.wasm` modules** (`175` in `packages/`, `1` in `demos/`).
   - Matched every `.wasm` module against `apps/web/dist/assets/*.js` via exact SHA-256 hashes of embedded `AGFzbQE...` blobs AND hidden `.js.map` source paths.
   - Measured real cold V8 decode + `new WebAssembly.Module` + `new WebAssembly.Instance` across **6 fresh alternating forward/reverse V8 isolates** (`0` failures across all `176` modules), warming an 8-byte empty module first to separate V8 one-time WASM engine init (`0.0715 ms`).
   - Measured real cold V8 ESM parse (`vm.SourceTextModule`) across all **`990` built production JS chunks** across **4 fresh alternating forward/reverse isolates**.
   - Audited benchmark coverage across all **`21` monorepo workspaces** (`19` packages + `apps/web` + `apps/collector`).
2. **Authored accepted decision record, externally shareable design framework, empirical audit review, and 10 strictly disjoint Wave 38 task specs:**
   - `docs/decisions/2026-12-13-full-game-benchmark-coverage-and-wasm-lifecycle.md`
   - `docs/design/70-llm-wasm-decision-framework.md` (plus `docs/design/README.md` entry `70`)
   - `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md`
   - 10 disjoint `docs/tasks/<id>.md` specs (`wave: 38`, `depends_on: []`, pure JS/TS benchmarking FIRST across every subsystem)
3. **Created 10 live, immediately claimable GitHub issues (`#5636`–`#5645`)** labelled `task,perf,size-M` / `size-L` (+ `critical-path` on `#5636` and `#5645`), with zero `needs-planning` hold labels and zero overlap across `owns` paths.

---

## 2. Headline Empirical Measurements (`origin/main` `49f0dff4a`)

- **All `176` `.wasm` modules:** `504.1 KiB` (`516,243 B`) raw / `271.2 KiB` gzip-9 / `672.4 KiB` base64.
- **Shipped vs. dead:** `161` shipped in `apps/web/dist`, **`14` tree-shaken/dead in `packages/`** (`noise` `3`, `audio` `4`, `sim` `4`, `worldgen` `2`, `render` `1`), `1` demo-only.
- **Bundler duplication across Vite ES worker sub-builds:** `161` unique shipped WASMs emitted as **`519` embedded base64 blobs (`3.44×`)**, wasting **`1,523.3 KiB` (`1.49 MiB`) raw JS** (`159/176` loaders also duplicate `decodeBase64` / `B64_LUT`, `8` eagerly decode at module top-level).
- **Cold V8 WASM decode + compile + instantiate (all `176`):** **`9.70 ms` total** (`1.23 ms` decode + `5.53 ms` compile + `2.94 ms` instantiate; p50 `0.052 ms`, p95 `0.084 ms`, max `0.149 ms`, engine init `0.072 ms`).
- **Cold V8 JS ESM parse (`990` dist chunks, `20.15 MiB` raw / `7.49 MiB` gz):** **`246.5 ms` total**; desktop boot worker graph sum = **`112.6 ms` CPU** (`index.html` `6.72 ms`, `4× worldgen` `70.26 ms`, `sim` `12.29 ms`, `render` `13.41 ms`, `net` `1.28 ms`, `audio` `8.63 ms`).
- **Linear Memory Residency:** `631` initial `64 KiB` pages (`39.44 MiB` single-instance) -> **`126.19 MiB` estimated desktop resident linear RAM** (`103.75 MiB` on boot-reachable graphs; `packages/worldgen` = `109.38 MiB` / `86.7%`) and **`59.63 MiB` mobile**. `92/176` declare unbounded `maxPages`; only `1/176` (`footsteps-kernel.wasm`) has an explicit `dispose()` path.
- **Top RAM offenders:** `carve-kernel.wasm` (`2,431 B` -> `96 pg × 6 = 36.00 MiB`), `pass2-batch` (`4` split kernels -> `50 pg × 4 = 12.50 MiB`), `transit-kernel.wasm` (`16 pg × 5 = 5.00 MiB`), `overview/plants` (`12 pg × 4 = 3.00 MiB`), `render/{cull-pack,world-markings/atlas,building,glb}` (`27 + 22 + 16 + 16 = 81 pg = 5.06 MiB`), `probe-waterfall-kernel.wasm` (`230 B` -> `640 KiB`, `2,849×` RAM-to-code bloat).
- **Monorepo Benchmark Coverage:** `4` `.bench.ts` files across `3 / 21` workspaces (`14.3%`; `98.9%` of `974,800` runtime TS LOC unbenchmarked).

---

## 3. Created Wave 38 GitHub Issues (Ready Immediately)

| # | Issue | Task ID | Size | Package / Scope |
| ---: | --- | --- | :---: | --- |
| 1 | `#5636` | `bench-wasm-js-lifecycle-harness` | M (`critical-path`) | `tools/bench` |
| 2 | `#5637` | `bench-worldgen-suite` | M | `packages/worldgen` |
| 3 | `#5638` | `bench-sim-suite` | M | `packages/sim` |
| 4 | `#5639` | `bench-audio-suite` | M | `packages/audio` |
| 5 | `#5640` | `bench-render-cpu-suite` | M | `packages/render` |
| 6 | `#5641` | `bench-math-light-ringspec-suite` | M | `packages/{detmath,noise,rng,light,ringspec,address,content}` |
| 7 | `#5642` | `bench-platform-packages-suite` | M | `packages/{transport,input,obs,ui,capabilities}` |
| 8 | `#5643` | `bench-web-boot-parse-fetch` | M | `apps/web` |
| 9 | `#5644` | `bench-collector-edge-do-mcp` | M | `apps/collector` |
| 10 | `#5645` | `perf-wasm-residency-and-consolidation` | L (`critical-path`) | `packages/{worldgen,render,sim,audio}` WASM loaders |

---

## 4. Verification & Checks

- Strict hygiene check verified zero local filesystem paths, worktree paths, or secrets across the entire git diff and all 10 created GitHub issues.
- `TURBO_FORCE=true pnpm check --strict --browser=none` run on final PR head (docs-only PR, `0` Chromium, all repo checks including `task files`, `decisions`, `ip-hygiene`, `pr-quality-guards` passed).
- Per `#5351`, PR opened as Ready with `ready` label and check receipt posted on head SHA; never self-merged.
