# Public `/changelog` and Public `/benchmarks` Pages (Wave 37)

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (2026-12-13)

## Context

Arcward is live at `https://arcward.app` with rapid daily progress across rendering, procedural
worldgen, audio, shared worlds, accessibility, and performance engineering, yet two public
surfaces are missing for players and engineering visitors:

1. **Player-facing release notes (`/changelog`):** Work logs in `docs/log/` and commit histories
   are written for contributors and AI agents rather than players standing on the ring. There is no
   public page or RSS/JSON feed explaining what actually changed in plain English with clickable
   links to try new sights and modes.
2. **Public performance transparency (`/benchmarks`):** Verified Apple Metal 3 frame/pass
   measurements (`tools/bench/src/ledger/`, `docs/log/gpu/`), cold-boot JS bundle ratchets
   (`COLD_BOOT_BUDGET_BYTES`), `/bench/phone/` user benchmark uploads (`/_/perf-run`), and our
   JS/TS-vs-WASM engineering tradeoffs (`docs/design/64-perf-dashboard-and-hill-climbing.md`,
   `docs/perf/2026-12-10-wat-wasm-uplift-and-marginal-kernels.md`) currently live only inside the
   repository or behind Cloudflare Access at `/admin/perf`.

An audit of `origin/main` (`05526d6e8`) also established a major coverage and lifecycle gap that
a public benchmark surface must represent honestly rather than hiding:

- Only **`4/19`** workspace packages currently carry Vitest `.bench.*` suites (`detmath`, `noise`,
  `rng`, `transport`), leaving `15/19` packages plus `apps/web` and `apps/collector` without
  automated micro-benchmarks.
- Meanwhile, the repo carries **`176` separate `.wasm` modules** (`516,243 B` / `516.2 kB` raw,
  `277,678 B` / `277.7 kB` individually gzipped) declaring **`636` initial `64 KiB` linear memory
  pages (`39.75 MiB` per single instantiation; `94` unbounded without a `max` page cap)** across
  `worldgen` (`71`), `audio` (`41`), `render` (`29`), `sim` (`26`), `detmath` (`4`), `noise` (`3`),
  `light` (`1`), and `demos/terminator-weather-lab` (`1`) — many instantiated independently per
  worker thread (`main` + `4× worldgen` + `sim` + `render` + `audio worklets`).
- Conversely, `12/19` packages plus `apps/web` and `apps/collector` intentionally remain **pure
  JS/TS** because cold fetch/parse/compile/instantiate overhead, DOM/WebGPU/Worker host calls,
  small per-session invocation counts, or `workerd` compatibility make pure JS/TS faster or cleaner
  than WASM.

## Decision

Paul approved building both public pages under Design 69
(`docs/design/69-public-changelog-and-benchmarks.md`) with three binding constraints:

1. **Public `/changelog` (+ `/changelog.xml` + `/changelog.json`):**
   - Author curated, player-friendly release entries in one-file-per-entry Markdown files under
     `docs/changelog/YYYY-MM-DD-<slug>.md` with validated YAML frontmatter and optional clickable
     same-origin "Try it" world links (`/r/...`, `/w/...`, `/day/...`, or `/?flags=...`).
   - Compile deterministically at build time into static `dist/changelog/index.html` (`0 B` JS,
     strict CSP without `'unsafe-inline'` scripts), RSS 2.0 `dist/changelog.xml`, and
     `dist/changelog.json`.
   - Contributors and agents add a plain-English entry whenever a user-facing milestone or
     player-visible feature ships.

2. **Public `/benchmarks` (+ `GET /_/benchmarks/summary` + `/bench/phone/` CTA):**
   - Ship a standalone `/benchmarks` page (`+0 B` added to bare `/` cold-boot HTML or preload
     graph; strict CSP without `'unsafe-inline'` scripts; zero `innerHTML`).
   - Cover **all aspects of the game's logic** across all 19 workspace packages, `apps/web`, and
     `apps/collector`:
     - Verified Apple Metal 3 GPU frame & per-pass scoreboard trends vs. `16.67 ms` (`60 fps`) and
       hardware-tier budgets (`mobile` / `laptop` / `desktop` / `retina`), rejecting software
       adapters.
     - An **apples-to-apples Pure JS/TS vs. WASM Decision & Lifecycle Scorecard** displaying **all
       pure JS/TS subsystems alongside WASM subsystems** with rationale ("why JS/TS" vs. "why
       WASM"), wire raw/gz bytes, cold `fetch` + `JS parse/eval` + `WASM decode/compile/instantiate`
       cost, steady-state latency & speedup, amortized break-even call count (`N_amortize`), linear
       memory pages (`64 KiB` × resident worker threads), unbounded-memory flags, residency class
       (`eager-resident`, `lazy-resident`, `ephemeral-disposable`, `shared-memory-candidate`), and
       honest CI `.bench.*` coverage (`4/19` today).
     - Cold-boot JS bundle diet & first-frame waterfall trends against `COLD_BOOT_BUDGET_BYTES`.
     - Live anonymized community GPU-tier summary from read-only `GET /_/benchmarks/summary`,
       strictly enforcing **`k >= 5` anonymity threshold** per bucket, canonical coarse `gpuVendor`
       allowlist, zero session IDs / IPs / User-Agents / raw `payload_json` / world addresses /
       error text / PII, `Cache-Control: public, max-age=300`, rate limiting, and graceful
       static-only fallback when offline or empty.
     - Prominent **"Run benchmark on your device"** CTA linking to `/bench/phone/`.

3. **Execution Hold Gate (Wave 37):**
   - Author the decision record, Design 69 (`docs/design/69-public-changelog-and-benchmarks.md`),
     5 strictly disjoint Wave 37 task specs (`#5626`–`#5630`), and matching GitHub issues labeled
     `needs-planning` (no `task` label, no assignees, prominent hold banner) **first**.
   - **Wait for Paul's explicit go-ahead** before flipping issues to `task`, claiming them, or
     dispatching implementation workers.

### Wave 37 Task Sharding (Strictly Disjoint `owns`)

| Issue | Task ID | Size | Package | Depends on |
| --- | --- | --- | --- | --- |
| `#5626` | `web-public-changelog-generator` | M | `apps/web` | none |
| `#5627` | `bench-public-ledger-export` | M | `tools/bench` | none |
| `#5628` | `collector-public-benchmarks-api` | M | `apps/collector` | none |
| `#5629` | `web-public-benchmarks-page` | M | `apps/web` | `bench-public-ledger-export` |
| `#5630` | `collector-public-pages-routing` | S | `apps/collector` | `web-public-changelog-generator`, `collector-public-benchmarks-api`, `web-public-benchmarks-page` |

## Consequences

- **Privacy boundary preserved (`docs/design/32-telemetry-privacy.md`):** Raw telemetry, `/admin`,
  session timelines, error stacks, browser reports, and individual `/r/` world addresses remain
  private behind Cloudflare Access. Only strictly k-anonymized (`k >= 5`), coarse-bucketed,
  session-free aggregate benchmark summaries are served at `GET /_/benchmarks/summary`.
- **Zero cold-boot regression on bare `/`:** Static `/changelog` ships `0 B` JS; `/benchmarks` is a
  separate Vite entry point with zero imports from game engine packages; in-game discovery links
  live exclusively inside the lazy-loaded Help and Options dialogs (`+0 B` on bare `/`
  `COLD_BOOT_BUDGET_BYTES`).
- **Transparent engineering discipline:** Showing all pure JS/TS subsystems side by side with WASM
  modules — including cold compile cost, `N_amortize`, and `64 KiB` × thread linear memory
  residency — prevents blind "port everything to WASM" cargo-culting and makes our `4/19`
  benchmark coverage gap and `94` unbounded WASM memories visible until resolved.
- **Zero `@arcward/core` contract churn:** All 5 Wave 37 tasks stay strictly outside
  `packages/core`.
- **Parallel-safe authoring:** One Markdown file per changelog entry under `docs/changelog/` avoids
  the merge conflicts of a single shared `CHANGELOG.md` (`docs/design/09-parallel-development.md`).
