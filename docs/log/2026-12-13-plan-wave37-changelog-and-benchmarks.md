# 2026-12-13: Wave 37 Planning & Sharding — Public `/changelog` & Public `/benchmarks`

- **Tool / Model:** Antigravity (`[antigravity sharder]`)
- **Branch:** `antigravity/plan-wave37-changelog-and-benchmarks` (from `origin/main` @ `05526d6e8`)
- **Decision:** `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md` (`accepted`, Paul, `2026-12-13`)
- **Design:** `docs/design/69-public-changelog-and-benchmarks.md`
- **Held Issues (`needs-planning` only, zero `task` label, zero assignees):** `#5626`, `#5627`, `#5628`, `#5629`, `#5630`

## What Was Done

Following Paul's `2026-12-13` approval and explicit execution hold gate ("write the design doc, task specs, and GitHub issues first, then wait for my go-ahead before dispatching workers"), this planning-only PR authors zero production code and delivers the complete, codebase-grounded architecture and Wave 37 sharding plan:

1. **Accepted Decision Record:** Added `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md` capturing Paul's approval of `/changelog` (+ `/changelog.xml`, `/changelog.json`), full-stack `/benchmarks` (+ `GET /_/benchmarks/summary` with `k >= 5` anonymity + `/bench/phone/` CTA), full pure JS/TS vs. WASM lifecycle/residency visibility, and the execution hold gate.
2. **Design Doc 69:** Authored `docs/design/69-public-changelog-and-benchmarks.md` and indexed it in `docs/design/README.md`:
   - **Static `/changelog` pipeline:** One-file-per-entry `docs/changelog/YYYY-MM-DD-<slug>.md` with validated frontmatter, safe same-origin `tryUrl` allowlist, plain-English player writing rubric, and deterministic zero-JS static build emitting `dist/changelog/index.html`, RSS 2.0 `dist/changelog.xml`, and `dist/changelog.json`.
   - **Full-Stack `/benchmarks` architecture:**
     - Grounded in real `origin/main` (`05526d6e8`) measurements: verified **`4/19`** workspace packages (`21%`) currently have `.bench.*` suites (`detmath`, `noise`, `rng`, `transport`), while the repo carries **`176` `.wasm` modules** (`516,243 B` / `516.2 kB` raw, `277,678 B` / `277.7 kB` individually gzipped, **`636` initial `64 KiB` linear memory pages = `39.75 MiB` single-instance**, **`94` unbounded** without a `max` cap: `71` worldgen, `41` audio, `29` render, `26` sim, `4` detmath, `3` noise, `1` light, `1` demo).
     - Designed an apples-to-apples **Pure JS/TS vs. WASM Decision & Lifecycle Scorecard** showcasing **all 12 pure JS/TS packages + `apps/web` + `apps/collector` right alongside the 7 WASM-accelerated packages + WebGPU WGSL passes**, exposing wire raw/gz bytes, cold fetch/parse/compile/instantiate cost, steady-state latency & speedup, amortized break-even `N_amortize`, `64 KiB` × resident worker thread linear memory footprint, unbounded-memory count, residency class (`eager-resident`, `lazy-resident`, `ephemeral-disposable`, `shared-memory-candidate`), and honest CI `.bench.*` coverage.
     - Specified privacy-hardened `GET /_/benchmarks/summary` enforcing `k >= 5` on D1 `perf_runs` (`COUNT(*) >= 5`), `COUNT(DISTINCT session) >= 5` on dev/preview `hists`, and `windows >= 25` & `samples >= 500` on optional production `OBS_AE`, with a closed 9-vendor `gpuVendor` allowlist, anti-differencing closed `?window=7d|30d|90d` parameter allowlist, zero session/IP/UA/address/`payload_json`/error fields, `Cache-Control: public, max-age=300`, and per-IP rate limiting reusing `RL_TELEMETRY_IP`.
     - Verified collector routing/CSP/cache headers (`wrangler.jsonc`, `router.ts`, `headers.ts`, `build-for-deploy.mjs`, `csp.browser.mjs`), confirmed `spa-ring-nav.ts` and `sw.ts` (frozen at `1,041` LOC in `god-files-allowlist.json`) already bypass `/changelog*` and `/benchmarks*` without editing `sw.ts`, and scoped in-game links strictly inside lazy-loaded Help (`panels/help/dialog.ts`) and Options (`panels/options/dialog-sections.ts`) dialogs for `+0 B` bare `/` cold-boot impact.
3. **5 Strictly Disjoint Wave 37 Task Specs & Held GitHub Issues:**
   - `#5626` — `docs/tasks/web-public-changelog-generator.md` (`size: M`, Tier 1 parallel)
   - `#5627` — `docs/tasks/bench-public-ledger-export.md` (`size: M`, Tier 1 parallel)
   - `#5628` — `docs/tasks/collector-public-benchmarks-api.md` (`size: M`, Tier 1 parallel)
   - `#5629` — `docs/tasks/web-public-benchmarks-page.md` (`size: M`, Tier 2 after `#5627`)
   - `#5630` — `docs/tasks/collector-public-pages-routing.md` (`size: S`, Tier 3 integration glue after `#5626`, `#5628`, `#5629`)

## What Was Learned

- `apps/web/src/sw.ts` is frozen at `1,041` LOC in `tools/check/src/ratchets/god-files-allowlist.json`, and its existing `isShellNavigationPathname` / `classifySwRequest` already returns `'bypass'` for every path outside `/` and `/r/*` — so Wave 37 only needs regression tests in `sw.test.ts` without modifying `sw.ts`.
- `apps/collector/src/lib/rate-limit-coverage.test.ts` pins the exact 6 `ratelimits` binding names in `wrangler.jsonc`; reusing `env.RL_TELEMETRY_IP` with a dedicated `bench-summary:ip:<ipKey>` key protects `GET /_/benchmarks/summary` without churning `wrangler.jsonc` bindings.
- Production `/_/obs` sends `hist` and `count` records to Cloudflare Workers Analytics Engine (`OBS_AE`, which intentionally omits `session`), whereas `/_/perf-run` writes to D1 `perf_runs` in all environments (`dev`, `preview`, `prod`). Specifying distinct privacy floors for `perf_runs` (`COUNT(*) >= 5`), D1 `hists` (`COUNT(DISTINCT session) >= 5`), and `OBS_AE` (`windows >= 25` & `samples >= 500`) keeps k-anonymity airtight across all environments.

## Verification

- Verified `TURBO_FORCE=true pnpm check --strict --browser=none` passes cleanly on the docs-only branch (including `tasks` and `decisions` linters).
- Zero production code written; all 5 issues remain held under `needs-planning` with zero assignees pending Paul's go-ahead.
