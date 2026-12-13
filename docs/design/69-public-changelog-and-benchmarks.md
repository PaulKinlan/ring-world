# 69. Public `/changelog` and Public `/benchmarks`

- **Status:** Accepted direction — **HELD** pending Paul's go-ahead before worker dispatch (`2026-12-13`)
- **Decision:** [`docs/decisions/2026-12-13-public-changelog-and-benchmarks.md`](../decisions/2026-12-13-public-changelog-and-benchmarks.md) (`accepted`, Paul, `2026-12-13`)
- **Tracked issues (Wave 37, held under `needs-planning`):** `#5626`, `#5627`, `#5628`, `#5629`, `#5630`
- **Related:** [`07-world-addresses.md`](07-world-addresses.md), [`08-performance-and-observability.md`](08-performance-and-observability.md), [`09-parallel-development.md`](09-parallel-development.md), [`30-accessibility.md`](30-accessibility.md), [`32-telemetry-privacy.md`](32-telemetry-privacy.md), [`34-rendering-pipeline.md`](34-rendering-pipeline.md), [`40-security-and-agent-threat-model.md`](40-security-and-agent-threat-model.md), [`64-perf-dashboard-and-hill-climbing.md`](64-perf-dashboard-and-hill-climbing.md), [`67-ui-house-style.md`](67-ui-house-style.md)

---

## 1. Purpose, Audience & Non-Negotiable Invariants

Arcward ships two public, standalone web surfaces alongside the WebGPU game:

1. **`https://arcward.app/changelog`** (+ **`/changelog.xml`** RSS 2.0 + **`/changelog.json`**):
   Plain-English, player-friendly release notes compiled statically at build time from curated
   one-file-per-entry Markdown files in `docs/changelog/`, with clickable "Try it" links straight
   into live rings, presets, and modes.
2. **`https://arcward.app/benchmarks`** (+ read-only **`/_/benchmarks/summary`** + **`/bench/phone/`** CTA):
   A transparent, full-stack performance ledger covering **every aspect of the game's logic** —
   verified Apple Metal 3 GPU passes, **all pure JS/TS game subsystems alongside WASM subsystems**
   (apples-to-apples cold fetch/parse/compile/instantiate cost, steady-state latency, amortized
   break-even `N_amortize`, and `64 KiB` × thread memory residency), cold-boot JS bundle diet,
   honest CI benchmark coverage (`4/19` packages today), and a strictly k-anonymized (`k >= 5`)
   community GPU-tier summary with a prominent **"Run benchmark on your device"** button linking to
   `/bench/phone/`.

### Hard Invariants (Verified by Automated Tests & Ratchets)

| Invariant | Requirement | Enforcement |
| --- | --- | --- |
| **Zero bare `/` cold-boot impact** | `+0 B` added to bare `/` `index.html` + initial preload graph (`COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz <= 170,000 B`, baseline `159,584 B`) and `onboarding-boot` (`<= 90,000 B`, baseline `84,129 B`). | `tools/check/src/ratchets/bundle-budget.ts`; in-game links live only in lazy Help/Options dialogs. |
| **Strict enforced CSP** | `script-src 'self' 'wasm-unsafe-eval' <speculation-hash>` — **zero `'unsafe-inline'` scripts**, zero `eval`, zero third-party origins. `/changelog` ships `0 B` JS; `/benchmarks` loads one small external ES module from `'self'`. | `apps/collector/src/headers.ts` (`documentPolicy`) + `apps/collector/scripts/csp.browser.mjs`. |
| **Zero DOM XSS sinks** | Static Markdown compiler escapes all HTML/XML and rejects non-allowlisted URLs; `/benchmarks` builds every DOM node and `<svg>` element exclusively with `createElement` / `createElementNS` / `textContent` (zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`). | `tools/check/src/no-innerhtml.ts` + unit XSS tests. |
| **Strict privacy & `k >= 5` anonymity** | `GET /_/benchmarks/summary` enforces `MIN_ANONYMITY_K = 5` on every public bucket, normalizes `gpuVendor` to a closed allowlist, rejects arbitrary filter parameters that allow differencing attacks, and **never** selects or returns `id`, `session`, IP, User-Agent, `payload_json`, `address`, `ring`, or error text. | `apps/collector/src/routes/benchmarks-summary-privacy.test.ts` + Threat Model 40. |
| **UI House Style & WCAG 2.2 AA** | Reference `--aw-*` design tokens (`--aw-accent: #ffc872`, dark surfaces, `tabular-nums`, `67-ui-house-style.md`); `>= 4.5:1` contrast, `2px solid var(--aw-accent)` `:focus-visible`, non-color status cues, `prefers-contrast: more`, `forced-colors: active`, `prefers-reduced-motion: reduce`, `>= 44px` touch targets under `(pointer: coarse)`, responsive from `360px` phones to wide desktops. | Node & Playwright browser tests (`apps/web/src/benchmarks/*.browser.test.ts`). |
| **Clean navigation & SW isolation** | `/changelog*`, `/benchmarks*`, and `/_/benchmarks/summary` are never intercepted by `spa-ring-nav.ts` or cached as game-shell HTML by `sw.ts` (keeping `sw.ts` untouched at its frozen `1,041` LOC cap). | Regression tests in `spa-ring-nav.test.ts` and `sw.test.ts`. |
| **Zero `@arcward/core` churn** | All Wave 37 schemas live in `apps/web`, `tools/bench`, and `apps/collector` without touching `packages/core`. | Disjoint `owns` in Wave 37 task specs. |

---

## 2. Public `/changelog` Architecture

### 2.1 Source of Truth: One File per Entry (`docs/changelog/`)

Following `docs/design/09-parallel-development.md` ("one thing per file, no hand-edited index tables"),
curated player-facing release notes live in `docs/changelog/`:

- `docs/changelog/README.md` — schema reference and plain-English writing rubric (ignored by compiler).
- `docs/changelog/YYYY-MM-DD-<kebab-slug>.md` — one file per user-facing release or milestone note.

#### Frontmatter Schema (Strictly Validated at Build Time)

```yaml
---
id: 2026-12-12-serene-skies-and-lighter-graphics  # required, matches filename without .md, kebab-case
date: 2026-12-12                                  # required, ISO YYYY-MM-DD (UTC)
title: "Calmer skies and automatic lighter graphics"  # required, <= 90 chars, plain English
summary: "Default views now focus on the ringworld arch, weather, and landscape while keeping extra sky effects one click away." # required, <= 220 chars
category: visuals                                 # required: world | visuals | audio | performance | multiplayer | controls | accessibility
tryUrl: "/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38"  # optional, safe same-origin allowlist ONLY
tryLabel: "Stand on the lake overlook"            # optional (defaults to "Try it in Arcward" when tryUrl is set)
highlights:                                       # optional, 1..4 short player-facing bullets (<= 120 chars each)
  - "Cleaner default sky framing the overhead ring arch"
  - "Faster load with 55 fewer optional render passes on startup"
  - "Automatic quality step-down keeps laptops smooth at 60 fps"
milestone: "M2 / M3"                              # optional display badge
prs: [5374, 5409]                                 # optional integer PR numbers for GitHub trace links
---
```

#### `tryUrl` Security & Validation Rules

`tryUrl` MUST be validated strictly at compile time (failing the build on any violation):

1. Must start with `/` and NEVER `//` or `/\`.
2. Must contain zero ASCII control characters (`<= 0x1f`, `0x7f..0x9f`) and zero `..` traversal segments.
3. Pathname must match one of the safe playable routes:
   - `/` (with optional safe `?flags=...` or `?q=...`),
   - `/r/...` (solo ring address),
   - `/w/...` (shared ring address),
   - `/day` or `/day/...` (Ring of the Day),
   - `/bench/phone/` (device benchmark).
4. Resolved against `https://arcward.app` for canonical RSS/JSON links (`https://arcward.app<tryUrl>`).

#### Plain-English Writing Rubric (When Agents Add Entries)

- **When to add an entry:** Whenever a PR or wave ships a **player-visible** feature, visual
  upgrade, new world type, audio improvement, accessibility improvement, control improvement, or
  measurable player-felt performance win. Do **not** add entries for internal refactors, CI/lint
  fixes, test-only PRs, or developer-only tooling.
- **Voice:** Write for a person visiting `arcward.app` to explore a ringworld — not for someone
  reading git diffs.
  - *Avoid:* "Demoted 50 `SCENERY_DEFAULT_FLAGS` entries out of `wire.ts` and hoisted `wxSafeNorm3`
    into vertex varyings."
  - *Prefer:* "Rainstorms on laptops now stay smooth at 60 frames per second, and default worlds
    open onto a calmer, clearer view of the ring arch overhead."
- **Length:** 1 short summary (`<= 220` chars) + 2–4 concise plain-English paragraphs or bullets.
- **Try it:** Whenever the change can be experienced directly, include a verified `tryUrl` that
  opens a scenic ring or enables the relevant flag cleanly.

#### Realistic Initial Curated Entries (Seeded in `#5626`)

Grounded in shipped milestones in `README.md` and `docs/log/2026-12-*.md`:

1. `2026-12-12-serene-skies-and-lighter-graphics.md` (`visuals`) — Serene default sky, 55 fewer
   startup render passes, smooth 60 fps laptop rainstorms, and 4-tier quality presets (`Low` /
   `Medium` / `High` / `Ultra`). `tryUrl: "/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38"`.
2. `2026-12-12-living-ring-seasons-and-wildlife.md` (`world`) — Whole-ring seasonal land colors,
   migrating wildlife flocks, instanced ground fauna, and spatial ambient chorus.
   `tryUrl: "/?flags=ecology,fauna"`.
3. `2026-12-11-ring-of-the-day-and-shared-worlds.md` (`multiplayer`) — Daily shared ring
   (`/day/today`) with collaborative atlas surveys and postcards, plus live shared worlds (`/w/`)
   with cairns, signal fires, and echo-stones. `tryUrl: "/day/today"`.
4. `2026-12-10-oneill-cylinders-and-closed-habitats.md` (`world`) — Closed O'Neill cylinders with
   mirrored window strips, end-cap atmospheric depth, and instant ring-class switching (`1`–`9`).
   `tryUrl: "/?flags=oneill-cylinder"`.
5. `2026-12-09-flycycles-gliders-and-digging.md` (`controls`) — Gliders, Flycycles, personal ships,
   terrain digging, modular shelters, and device-aware keyboard & touch controls.
   `tryUrl: "/?flags=craft,digging"`.
6. `2026-12-08-stand-on-the-ring-in-webgpu.md` (`visuals`) — Launch of Arcward's raw WebGPU
   atmosphere, curved overhead ring arch, procedural rivers/seas/waterfalls, and shareable world
   links. `tryUrl: "/"`.

### 2.2 Deterministic Static Build Pipeline

- Compiler script: `apps/web/scripts/build-changelog.mjs` (pure Node ESM, zero new dependencies —
  uses existing `yaml` workspace dependency or tiny strict frontmatter parser + safe Markdown
  renderer with full HTML/XML escaping and zero raw HTML passthrough).
- Vite integration plugin: `apps/web/dev/changelog.ts` exporting `changelogPlugin(repoRoot)`:
  - In `vite dev` (`serve`): serves `/changelog`, `/changelog/`, `/changelog.xml`, and
    `/changelog.json` dynamically from `docs/changelog/` so authors preview edits live without a
    full build.
  - In `vite build`: emits deterministic static files into `apps/web/dist/`:
    - `dist/changelog/index.html` — complete standalone semantic HTML5 document, **`0 B` JS**
      (zero `<script>` tags!), inline `<style>` referencing `--aw-*` tokens (`67-ui-house-style.md`),
      reverse-chronological `<article id="<id>">` cards with category badges (paired text + border
      style, never color alone), clickable "Try it" CTA buttons (`min-height: 44px`), `<link
      rel="alternate" type="application/rss+xml" href="/changelog.xml">`, `<link rel="alternate"
      type="application/json" href="/changelog.json">`, Open Graph / Twitter Card tags, and calm
      header/footer links to `/` ("Play Arcward"), `/benchmarks` ("Benchmarks"), `/changelog.xml`
      ("RSS"), and `/changelog.json` ("JSON").
    - `dist/changelog.xml` — valid RSS 2.0 XML (`xmlns:atom="http://www.w3.org/2005/Atom"`,
      `<atom:link href="https://arcward.app/changelog.xml" rel="self" type="application/rss+xml" />`),
      properly XML-escaped `<title>`, `<link>`, `<guid isPermaLink="true">`, RFC-822 `<pubDate>`,
      and plain-text + link `<description>`.
    - `dist/changelog.json` — machine-readable feed:
      ```json
      {
        "v": 1,
        "siteUrl": "https://arcward.app",
        "feedUrl": "https://arcward.app/changelog.json",
        "rssUrl": "https://arcward.app/changelog.xml",
        "entries": [
          {
            "id": "2026-12-12-serene-skies-and-lighter-graphics",
            "date": "2026-12-12",
            "title": "Calmer skies and automatic lighter graphics",
            "summary": "...",
            "category": "visuals",
            "url": "https://arcward.app/changelog#2026-12-12-serene-skies-and-lighter-graphics",
            "tryUrl": "/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38",
            "tryLabel": "Stand on the lake overlook",
            "highlights": ["..."],
            "bodyHtml": "<p>...</p>",
            "prs": [5374, 5409]
          }
        ]
      }
      ```

#### `/changelog` Budgets

- `dist/changelog/index.html`: **`<= 48 kB` raw / `<= 14 kB` gzip**, **`0 B` JS**.
- `dist/changelog.xml` & `dist/changelog.json`: **`<= 64 kB` raw** each for initial 50 entries.
- Build compile time: **`< 50 ms`** for 100 entries.

---

## 3. Public `/benchmarks` Architecture

`/benchmarks` combines two strictly separated data sources so the page is rich, instant, and works
even offline while still reflecting live community hardware once enough devices participate:

```
  [Build-Time Verified Repo Snapshot]                 [Live Edge Anonymized API]
  tools/bench/src/public-export/                      apps/collector/src/routes/benchmarks-summary.ts
    - tools/bench/src/ledger/ (Metal 3 NDJSON)          - D1 perf_runs (COUNT(*) >= 5)
    - docs/log/gpu/ (verified Apple Metal 3 runs)       - D1 hists (dev/preview: COUNT(DISTINCT session) >= 5)
    - All 19 packages/* + apps/{web,collector}          - Prod OBS_AE (optional: windows >= 25 & samples >= 500)
    - Static scan of all 176 .wasm + .wat modules       - Closed gpuVendor allowlist; ZERO PII/session/IP/UA/address
    - COLD_BOOT_BUDGET_BYTES & Deep Sweep timeline      - Cache-Control: public, max-age=300; per-IP RL
                    |                                                       |
                    v                                                       v
       /benchmarks/data.json (static)                        GET /_/benchmarks/summary (live JSON)
                    \                                                       /
                     +------------------------+----------------------------+
                                              |
                                              v
                       Standalone /benchmarks page (apps/web/benchmarks/)
                       - Separate Vite entry (+0 B on bare / cold boot!)
                       - External ES module only (strict CSP, zero inline JS, zero innerHTML)
                       - Prominent "Run benchmark on your device" CTA -> /bench/phone/
```

### 3.1 Full-Game Logic Coverage & Ground-Truth Baseline (`origin/main` @ `05526d6e8`)

A critical design goal from Paul is that `/benchmarks` must **cover ALL aspects of the game's
logic**, expose honest CI benchmark coverage gaps, and show **all pure JS/TS subsystems right
alongside WASM subsystems** with full lifecycle and memory residency accounting.

#### Current Ground Truth on `origin/main` (`05526d6e8`)

- **CI Micro-Benchmark Coverage (`*.bench.*`):** Only **`4 / 19`** workspace packages (`21%`)
  currently have automated Vitest benchmark suites:
  - `packages/detmath` (`speed.bench.ts`, `wasm-compare.bench.ts`)
  - `packages/noise` (`noise.bench.ts`)
  - `packages/rng` (`rng.bench.ts`)
  - `packages/transport` (`transport.bench.browser.ts`)
  - **Explicitly tracked gaps (`15 / 19` packages + `2` apps):** `worldgen`, `audio`, `render`
    (CPU encode), `sim`, `light`, `ringspec`, `address`, `obs`, `ui`, `input`, `content`,
    `capabilities`, `core`, `perfkit`, `testkit`, plus `apps/web` (boot/worker orchestration) and
    `apps/collector` (edge routing, D1/DO, MCP).
- **WASM Module Fleet & Linear Memory Inventory (`origin/main` @ `05526d6e8`):**

| Package / Location | `.wasm` Modules | Raw Bytes | Indiv. Gzip Bytes | Initial `64 KiB` Pages | Single-Instance Linear Mem | Unbounded `(memory)` (No `max`) | Resident Worker Threads | Worst-Case Multi-Thread Linear Mem |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `packages/worldgen` | `71` | `230,437 B` | `121,400 B` | `364` | `22.75 MiB` | `44` | `4×` worldgen pool (+ `1×` sim/main subset) | `91.00 MiB` (4× pool) |
| `packages/audio` | `41` | `109,556 B` | `59,739 B` | `43` | `2.69 MiB` | `19` | `1–N×` AudioWorklets | `2.69+ MiB` |
| `packages/render` | `29` | `75,065 B` | `41,065 B` | `167` | `10.44 MiB` | `15` | `1×` render worker | `10.44 MiB` |
| `packages/sim` | `26` | `76,725 B` | `42,648 B` | `39` | `2.44 MiB` | `8` | `1×` sim worker | `2.44 MiB` |
| `packages/detmath` | `4` | `10,343 B` | `5,464 B` | `8` | `0.50 MiB` | `4` | `main` + `4× wg` + `sim` + `render` (`7×`) | `3.50 MiB` |
| `packages/noise` | `3` | `9,530 B` | `4,598 B` | `11` | `0.69 MiB` | `2` | `4× wg` + `sim` + `render` (`6×`) | `4.13 MiB` |
| `packages/light` | `1` | `4,052 B` | `2,395 B` | `2` | `0.13 MiB` | `1` | `1×` render / `sim` | `0.13 MiB` |
| `demos/terminator-weather-lab` | `1` | `535 B` | `369 B` | `2` | `0.13 MiB` | `1` | standalone demo only | `0.13 MiB` |
| **Total** | **`176`** | **`516,243 B` (`516.2 kB`)** | **`277,678 B` (`277.7 kB`)** | **`636`** | **`39.75 MiB`** | **`94`** | multi-worker fleet | **`114.3+ MiB` worst-case** |

*Note:* Every binary under `packages/` is enforced `<= 4,096 B` by `tools/check/src/wasm-budget.ts`
so synchronous `new WebAssembly.Module(bytes)` works in AudioWorklets and workers without making
APIs async. However, on 64-bit V8 trap-handler builds, each independent `(memory ...)` reserves a
multi-gigabyte virtual guard region — motivating our explicit tracking of `unbounded` modules
(`94`) and `shared-memory-candidate` classification (see `#3686` and
`docs/perf/2026-12-10-wat-wasm-uplift-and-marginal-kernels.md`).

### 3.2 Apples-to-Apples Pure JS/TS vs. WASM Decision, Lifecycle & Residency Model

Every subsystem across all 19 packages + `apps/web` + `apps/collector` appears in one unified,
filterable **Subsystem Decision & Lifecycle Scorecard** on `/benchmarks`, so visitors and engineers
see **every pure JS/TS subsystem right alongside every WASM subsystem** and understand *why* each
choice was made:

| Subsystem / Package | Runtime Mode | Why Pure JS/TS or Why WASM | Wire Size (Raw / Gz) | Cold Cost (`fetch` + `parse/eval` + `WASM compile/init`) | Steady-State (TS vs. WASM) | Amortized Break-Even (`N_amortize`) | Memory Residency (`pages × threads`, Class) | CI `.bench.*` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `packages/worldgen` | `wasm+ts-fallback` | 71 SoA terrain/water/climate/overview kernels (`18×–54.7×` over TS); TS orchestration for province graphs & generator dispatch | `230.4 kB` / `121.4 kB` WASM + TS chunks | Decode+compile ~`4.0 ms` total if all loaded; lazy per-generator | e.g. `archipelago`: `17.51 ms -> 0.34 ms` (`51.6×`); `oneill-banded`: `203.5 -> 3.72 ms` (`54.7×`) | `1` call (overview/tile amortizes on 1st invocation) | `364` pages × `4` workers (`44` unbounded); mixed `eager-resident`, `lazy-resident`, `ephemeral-disposable`, `shared-memory-candidate` | Gap tracked |
| `packages/audio` | `wasm+ts-fallback` | 41 GC-free 128-frame AudioWorklet DSP kernels (`2×–11×` over TS, zero audio glitches); TS `AudioDirector` & routing | `109.6 kB` / `59.7 kB` WASM | Lazy per-worklet (`~0.06 ms`/module) | `footsteps` 128f: `146 µs -> 13.4 µs` (`11.0×`) | `~1` block (`2.67 ms` audio) | `43` pages × AudioWorklets (`19` unbounded); `lazy-resident` | Gap tracked |
| `packages/render` (CPU encode & passes) | `wgsl-gpu` + `wasm+ts-fallback` | GPU fragment/compute shaders in WGSL; 29 WASM CPU culling/LUT/matrix helpers; pure TS WebGPU command encoding (`<= 3.0 ms/frame`) | `75.1 kB` / `41.1 kB` WASM + WGSL/TS | Lazy per active render pass | `luts`/`cascades` SIMD WASM; WebGPU API calls must stay JS/TS | `1–5` frames | `167` pages × `1` render worker (`15` unbounded); `eager-resident` / `lazy-resident` | Gap tracked (GPU via `pnpm bench`) |
| `packages/sim` | `wasm+ts-fallback` | 26 deterministic flight/fauna/ecology/atlas kernels (`8.6×–29.5×`); TS ECS/loop/state glue (`<= 2.0 ms/frame`) | `76.7 kB` / `42.6 kB` WASM | Lazy per active system (`~0.06 ms`/mod) | `craft` 600 ticks: `595 µs -> 20 µs` (`29.5×`); `fauna`: `277 µs -> 32 µs` (`8.64×`) | `1–4` ticks | `39` pages × `1` sim worker (`8` unbounded); `eager-resident` / `lazy-resident` | Gap tracked |
| `packages/detmath` | `wasm+ts-fallback` | 4 `fdlibm` trig/exp/log kernels guaranteeing `0-ULP` cross-engine determinism across V8/SpiderMonkey/JSC | `10.3 kB` / `5.5 kB` WASM | `~0.25 ms` eager compile | Bit-exact `dsin`/`dcos`/`dexp` (`3–4 ns` WASM-to-WASM) | `< 50` calls (crossed in frame 1) | `8` pages × `7` threads (`4` unbounded); `eager-resident`, `shared-memory-candidate` | **Yes** (`2` suites) |
| `packages/noise` | `wasm+ts-fallback` | 3 `v128` SIMD `65×65` fractal/warp tile kernels (`27.8×–45.2×` over TS) | `9.5 kB` / `4.6 kB` WASM | `~0.20 ms` eager compile | `fbm2Tile 65×65`: `3.19 ms -> 0.071 ms` (`45.2×`) | `1` tile | `11` pages × `6` threads (`2` unbounded); `eager-resident` | **Yes** (`1` suite) |
| `packages/light` | `wasm+ts-fallback` | 1 artificial/cave lighting kernel (`4,052 B`); TS sky/sun helper | `4.1 kB` / `2.4 kB` WASM | `~0.06 ms` lazy compile | Sub-ms batch lighting | `1` batch | `2` pages × `1` thread (`1` unbounded); `lazy-resident` | Gap tracked |
| `packages/rng` | **`pure-ts`** | Tiny Mulberry32/SplitMix/xxHash32 helpers (`< 2 kB` gz); JS-to-WASM boundary overhead exceeds inline JS cost for scalar draws (`N_amortize = ∞`) | Measured from package JS | `< 0.1 ms` JS parse/eval | Sub-ns/few-ns scalar PRNG in TurboFan | `∞` (pure TS wins scalar calls) | `0` WASM pages; tiny JS closures; `eager-resident` | **Yes** (`1` suite) |
| `packages/transport` | **`pure-ts`** | `SharedArrayBuffer` ring buffers, `Atomics`, `MessagePort` job pools, and WebSocket framing — browser host APIs inaccessible from WASM | Measured from package JS | `< 0.3 ms` JS parse/eval | Zero-copy SAB snapshot swaps (`< 0.05 ms`) | `∞` (host API bound) | `0` WASM pages; bounded SAB snapshots; `eager-resident` | **Yes** (`1` browser suite) |
| `packages/ringspec` | **`pure-ts`** | Cold-path ring physics & preset derivation (runs once per world load, `< 0.5 ms`); `N_amortize` never reached in a session | Measured from package JS | `< 0.3 ms` JS parse/eval | `< 0.5 ms` once per ring load | `∞` (`1` call/session; cold path) | `0` WASM pages; plain JS objects; `ephemeral-disposable` | Gap tracked |
| `packages/address` | **`pure-ts`** | URL parsing, canonical ring/sector formatting & validation — string/regex heavy where UTF-8 marshaling to WASM loses | Measured from package JS | `< 0.2 ms` JS parse/eval | `< 10 µs` string parse/format | `∞` (string/UTF-8 bound) | `0` WASM pages; `eager-resident` | Gap tracked |
| `packages/obs` | **`pure-ts`** | Structured ring buffers, histograms, PerformanceObserver/LoAF hooks, and `fetch`/`sendBeacon` batching — browser host APIs + object queues | Measured from package JS | `< 0.4 ms` JS parse/eval | `< 0.05 ms/frame` (`0` allocs steady-state) | `∞` (host API & GC-light JS) | `0` WASM pages; fixed ring buffers; `eager-resident` | Gap tracked |
| `packages/ui` | **`pure-ts`** | Accessible DOM panels, dialogs, `Intl`/i18n formatting, WCAG adaptive scrims (`<= 1.0 ms/frame`) — direct DOM API calls | Measured from package JS | Lazy-hydrated per panel/dialog | `0.11 ms` p50 / `0.98 ms` p95 `ui.update` | `∞` (DOM API bound) | `0` WASM pages; `lazy-resident` dialogs | Gap tracked |
| `packages/input` | **`pure-ts`** | Pointer Lock, Keyboard, Gamepad, Touch & Flight-Stick DOM event listeners — browser input APIs | Measured from package JS | `< 0.2 ms` JS parse/eval | `< 0.05 ms` event dispatch | `∞` (DOM event bound) | `0` WASM pages; `eager-resident` | Gap tracked |
| `packages/content` | **`pure-ts`** | Procedural name/lore/script string generation — UTF-16 string tables & templates run once per discovery | Measured from package JS | Lazy chunk parse | `< 0.2 ms` per discovery | `∞` (cold string generation) | `0` WASM pages; `lazy-resident` | Gap tracked |
| `packages/capabilities` | **`pure-ts`** | Feature/capability registry & WebMCP schema descriptors — declarative JSON metadata | Measured from package JS | Lazy chunk parse | `< 0.1 ms` lookup | `∞` (metadata/JSON bound) | `0` WASM pages; `lazy-resident` | Gap tracked |
| `packages/core` | **`pure-ts`** | Shared Layer-0 contracts, budgets (`FRAME_BUDGET_MS`, `GPU_PASS_BUDGETS_MS`), and pure math constants | Measured from package JS | `< 0.1 ms` tree-shaken | Compile-time types + tiny constants | `∞` (constants/types only) | `0` WASM pages; `eager-resident` | Gap tracked |
| `packages/perfkit` & `packages/testkit` | **`pure-ts`** | Dev/bench/test harnesses only — **0 bytes shipped** to production players | `0 B` shipped | `0 ms` in prod | Harness/probe utilities | `N/A` (dev/CI only) | `0` WASM pages in prod | Dev-only |
| `apps/web` (boot & shell) | **`pure-ts`** | Worker spawning, WebGPU adapter/canvas setup, SPA solo-ring nav (`< 50 ms`), Service Worker (`/sw.js`) | `159.6 kB` gz initial bare `/` (`<= 170 kB` cap) | `boot.*` waterfall tracked | `< 50 ms` SPA hop; `< 2 ms` main thread | `∞` (browser orchestration) | `0` WASM pages directly; coordinates worker pool; `eager-resident` | Gap tracked |
| `apps/collector` (edge Worker) | **`pure-ts`** | Cloudflare Worker (`workerd`) routing, headers/CSP, D1/AE queries, Hibernating WebSocket Durable Objects (`RegionShardDO`/`RingPresenceDO`), Streamable HTTP MCP — **zero WASM** for fast `workerd` cold starts & portability | Edge bundle only | Sub-ms Worker isolate start | Low-ms edge JSON/HTML & binary DO relay | `∞` (`workerd` I/O + pure TS worldgen fallback) | `0` WASM pages; stateless Worker + hibernating DOs | Gap tracked |

#### Explicit Formulas Exposed on `/benchmarks`

1. **Cold Overhead Delta (`T_cold_delta`):**
   - `T_cold_wasm = T_fetch(wasm_gz, refBandwidthMbps) + T_wasm_decode + T_wasm_compile + T_wasm_instantiate`
   - `T_cold_ts = T_fetch(ts_gz, refBandwidthMbps) + T_js_parse_eval`
   - Reference network tiers selectable/annotated: `Fast Wi-Fi (50 Mbps)` and `4G Mobile (10 Mbps)` so users see how wire bytes affect cold break-even!
2. **Amortized Break-Even Call Count (`N_amortize`):**
   - If `T_ts_call > T_wasm_call`:
     `N_amortize = max(0, ceil((T_cold_wasm - T_cold_ts) / (T_ts_call - T_wasm_call)))`
   - If `T_ts_call <= T_wasm_call` (or pure JS/TS subsystem where WASM would be slower due to host API / string marshaling):
     `N_amortize = null` (rendered as `∞ (JS/TS wins)`).
   - Paired with `typicalSessionCalls` and boolean `amortizesInSession` so marginal kernels whose cold compile cost never pays off in a normal 5-minute session stand out visually!
3. **Total Linear Memory Residency (`totalResidentLinearKiB`):**
   - `totalResidentLinearKiB = initialPages * 64 * residentThreads`
   - Explicitly flags `unboundedMemoryCount` (modules lacking a `max` page limit in `(memory <init> <max>)`) and assigns one of four canonical residency classes:
     - `eager-resident`: loaded at startup and retained for the full session.
     - `lazy-resident`: loaded on demand (biome/craft/panel/voice) and retained thereafter.
     - `ephemeral-disposable`: instantiated for a one-shot burst (overview generation, telescope snapshot) and eligible for release/pooling.
     - `shared-memory-candidate`: sibling modules owning duplicate private `(memory ...)` declarations that should consolidate onto shared linear memory.

### 3.3 Verified Repo Snapshot Schema (`/benchmarks/data.json`)

Generated deterministically by `tools/bench/src/public-export/` (`pnpm --filter @arcward/tool-bench export:public`) and committed at `docs/perf/public-benchmarks-snapshot.json` (served at `/benchmarks/data.json`):

```ts
export interface PublicBenchmarksSnapshot {
  readonly v: 1;
  readonly generatedAt: string;           // ISO timestamp
  readonly commit: string;                // short or full git SHA of snapshot
  readonly hardwareBudgets: {
    readonly frameBudgetMs: number;       // 16.6 (60 fps)
    readonly tiers: ReadonlyArray<{
      readonly id: 'mobile' | 'laptop' | 'desktop' | 'retina';
      readonly target: string;
      readonly resolution: string;
      readonly gpuBudgetMs: number;       // 8 | 8 | 12 | 12
      readonly stretchGpuBudgetMs?: number;
    }>;
    readonly passBudgetsMs: Readonly<Record<'laptop' | 'hero', Readonly<Record<string, number>>>>;
  };
  readonly gpuLedger: ReadonlyArray<{
    readonly commit: string;
    readonly recordedAt: string;
    readonly adapter: string;             // e.g. "apple · metal-3" (NEVER software adapter!)
    readonly hostClass: string;
    readonly scene: string;
    readonly quality: 'low' | 'medium' | 'high' | 'ultra';
    readonly resolution: string;
    readonly frameP50Ms: number;
    readonly frameP95Ms: number;
    readonly gpuSumP50Ms: number;
    readonly gpuSumP95Ms: number;
    readonly passes: ReadonlyArray<{
      readonly pass: string;
      readonly p50Ms: number;
      readonly p95Ms: number;
      readonly budgetMs: number | null;
      readonly verdict: 'pass' | 'over' | 'unknown';
    }>;
  }>;
  readonly coverage: {
    readonly benchmarkedPackages: number; // e.g. 4
    readonly totalPackages: number;       // 19
    readonly pct: number;                 // 21.1
    readonly suites: ReadonlyArray<{
      readonly package: string;
      readonly files: readonly string[];
    }>;
    readonly gaps: readonly string[];
  };
  readonly subsystems: ReadonlyArray<{
    readonly id: string;                  // e.g. "packages/worldgen", "packages/transport", "apps/collector"
    readonly domain: 'gpu' | 'worldgen' | 'sim' | 'audio' | 'math-noise' | 'runtime-ui' | 'edge-server';
    readonly runtimeMode: 'pure-ts' | 'wasm+ts-fallback' | 'wgsl-gpu';
    readonly rationale: string;
    readonly hasBenchSuite: boolean;
    readonly wasmModules: number;
    readonly wireBytesRaw: number;
    readonly wireBytesGz: number;
    readonly coldOverheadMs: {
      readonly fetchFastWifiMs: number;   // 50 Mbps ref
      readonly fetchMobile4gMs: number;   // 10 Mbps ref
      readonly jsParseEvalMs: number;
      readonly wasmDecodeCompileInitMs: number;
    };
    readonly steadyState: {
      readonly benchmarkLabel: string;
      readonly pureTsUs: number | null;
      readonly wasmUs: number | null;
      readonly speedupX: number | null;
      readonly budgetLabel: string;
    };
    readonly breakEven: {
      readonly amortizeCalls: number | null; // null => ∞ (JS/TS wins or non-applicable)
      readonly typicalSessionCalls: number | null;
      readonly amortizesInSession: boolean | null;
    };
    readonly residency: {
      readonly wasmLinearPages: number;   // 64 KiB each
      readonly unboundedMemoryCount: number;
      readonly residentThreads: number;
      readonly threadNote: string;
      readonly totalResidentLinearKiB: number;
      readonly residencyClass:
        | 'eager-resident'
        | 'lazy-resident'
        | 'ephemeral-disposable'
        | 'shared-memory-candidate';
    };
  }>;
  readonly wasmFleetSummary: {
    readonly totalModules: number;        // 176
    readonly maxModuleBytesCap: number;   // 4096
    readonly rawBytes: number;            // 516243
    readonly gzipSumBytes: number;        // 277678
    readonly totalInitialPages: number;   // 636
    readonly singleInstanceLinearMiB: number; // 39.75
    readonly unboundedMemoryModules: number;  // 94
    readonly simdModules: number;
    readonly zeroImportModules: number;
  };
  readonly coldBootTimeline: {
    readonly budgets: {
      readonly initialHtmlAndPreloadGz: number; // 170000
      readonly onboardingBootGz: number;        // 90000
      readonly firstViewMs: number;             // 5000
    };
    readonly points: ReadonlyArray<{
      readonly date: string;
      readonly commit: string;
      readonly label: string;
      readonly initialHtmlAndPreloadGz: number;
      readonly onboardingBootGz: number;
      readonly firstFrameP50Ms: number | null;
      readonly note: string;
    }>;
  };
}
```

### 3.4 Live Anonymized Edge API (`GET /_/benchmarks/summary`)

Implemented in `apps/collector/src/routes/benchmarks-summary.ts` (read-only `GET` / `HEAD`, wired
into `router.ts` in Slice 5 `#5630`):

#### Privacy & Anti-Differencing Contract (Threat Model 40 + Design 32)

1. **Strict `k >= 5` Minimum Anonymity Threshold (`MIN_ANONYMITY_K = 5`):**
   - **D1 `perf_runs` (phone & device benchmarks, all environments):**
     - Query selects ONLY aggregate statistics (`gpu_vendor`, `device_class`, `quality`,
       `COUNT(*) AS runs`, averaged/percentile `fps_p50`, `frame_p50_ms`, `frame_p95_ms`,
       `over20_ratio`, `cold_boot_ms`).
     - **NEVER** selects `id`, `payload_json`, `scene_id`, `gpu_arch`, `build`, or raw `received_at`.
     - Canonicalizes `gpu_vendor` before grouping into a closed 9-value allowlist:
       `apple | nvidia | amd | intel | qualcomm | arm | google | mesa | other`.
       Any unknown/crafted vendor string folds into `other`, blocking both re-identification via
       unique strings and XSS/text injection via `POST /_/perf-run`.
     - Any `(gpuVendor, deviceClass, quality)` bucket with `runs < 5` is **suppressed** (omitted
       from `communityTiers`). We report only `suppressedBuckets` (integer count) — never emitting
       counts `1..4` per bucket!
   - **D1 `hists` (dev/preview RUM fallback):**
     - Grouped strictly by canonical `gpuVendor` for `name IN ('render.interval', 'render.frame')`.
     - Requires **`COUNT(DISTINCT session) >= 5` AND `SUM(count) >= 100`** so a single device
       flushing 50 windows can never satisfy `k >= 5`!
   - **Production Analytics Engine (`OBS_AE`, optional best-effort when `hasAnalyticsEngineConfig(env)`):**
     - Because `OBS_AE` intentionally omits `session` (`docs/design/32-telemetry-privacy.md`),
       enforce a stricter privacy floor: **`windows >= 25` AND `samples >= 500`**, grouped strictly
       by canonical `gpuVendor` alone (never `build × gpu`).
2. **Closed Query-Parameter Allowlist (Anti-Differencing):**
   - Accepts ONLY `?window=7d|30d|90d` (default `30d`).
   - Unknown or custom filter parameters (`since`, `before`, `build`, `session`, `gpu`, `deviceClass`,
     `address`) are rejected (`400`) or strictly ignored so an attacker cannot subtract two slightly
     shifted time windows to isolate one newly submitted device run!
3. **Zero PII / Zero Sensitive Fields in Response:**
   ```json
   {
     "v": 1,
     "generatedAt": "2026-12-13T09:30:00.000Z",
     "windowDays": 30,
     "minK": 5,
     "source": "d1+ae",
     "communityTiers": [
       {
         "gpuVendor": "apple",
         "deviceClass": "phone",
         "quality": "low",
         "runs": 14,
         "fpsP50": 59.8,
         "frameP50Ms": 16.7,
         "frameP95Ms": 18.4,
         "over20Ratio": 0.012,
         "coldBootP50Ms": 1820
       }
     ],
     "rumGpuTiers": [
       {
         "gpuVendor": "apple",
         "windows": 120,
         "samples": 18400,
         "fpsP50": 60.0,
         "frameP50Ms": 16.7,
         "frameP95Ms": 17.8
       }
     ],
     "suppressedBuckets": 3
   }
   ```
   - Zero `id`, `session`, `ip`, `userAgent`, `address`, `ring`, `build`, `error`, `stack`, or
     `payload_json` keys anywhere in the payload.
   - All floats rounded (`1` decimal for ms/fps, `3` decimals for ratios) to reduce micro-fingerprinting.
4. **Caching & Rate Limiting:**
   - Response headers: `Cache-Control: public, max-age=300, stale-while-revalidate=60`,
     `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`,
     `Cross-Origin-Resource-Policy: same-origin` (and NO `Vary: Cookie, Sec-GPC` so Cloudflare edge
     serves all visitors from one shared 5-minute cache entry).
   - Consults per-IP rate limiting before querying D1/AE on cache miss: in-memory
     `RateLimiter(60, 1)` + existing `env.RL_TELEMETRY_IP` binding with key
     `bench-summary:ip:<ipKey>` (zero changes to `wrangler.jsonc`'s `ratelimits` array!).

### 3.5 Standalone `/benchmarks` UI (`apps/web/benchmarks/`)

- Entry HTML: `apps/web/benchmarks/index.html` (added to `apps/web/vite.config.ts`
  `rolldownOptions.input` in Slice 5 `#5630`, mirroring `apps/web/bench/phone/index.html`).
- Entry module: `/src/benchmarks/entry.ts` — external ES module (strict CSP `'self'`, zero inline
  `<script>`), zero imports from game engine packages (`@arcward/render`, `@arcward/worldgen`,
  `@arcward/sim`, `@arcward/audio`, `apps/web/src/app.ts`).
- Bundle budget for `/benchmarks` itself: **`<= 25 kB` gzip** total (HTML + CSS + JS module), and
  **`+0 B`** on bare `/` `index.html` + preload graph.
- Visual layout & sections (referencing `--aw-*` tokens from `67-ui-house-style.md`):
  1. **Header & Primary CTA:** Title, snapshot commit & date badge, calm links to `/` ("Play
     Arcward") and `/changelog` ("Changelog"), plus a prominent **`"Run benchmark on your device"`**
     button linking to `/bench/phone/` (`min-height: 44px`, warm amber `--aw-accent` highlight,
     concise privacy caption explaining `k >= 5` anonymity & GPC/telemetry opt-out).
  2. **Executive Scorecards:** 4 compact KPI tiles (`tabular-nums`): Verified Metal 3 Frame p50/p95
     vs `16.67 ms`, Bare `/` Cold-Boot Gzip vs `170 kB`, WASM Fleet (`176` modules / `516.2 kB` raw
     / `39.75 MiB` linear pages), and CI Benchmark Coverage (`4/19` packages).
  3. **Verified Apple Metal 3 GPU Frame & Pass Breakdown:** Interactive tier/scene switcher +
     accessible inline `<svg>` horizontal pass bars with vertical budget ticks against
     `SCOREBOARD_PASS_BUDGETS_MS` (`8 ms` laptop / `12 ms` hero) and `16.67 ms` `60 fps` frame line,
     paired with non-color status badges (`Pass` solid / `Over` dashed+1.5px).
  4. **Full-Game Logic Coverage & Pure JS/TS vs. WASM Decision Scorecard:** Filter chips (`All` /
     `Pure JS/TS` / `WASM + TS` / `GPU WGSL`, proper `role="radiogroup"` or `aria-pressed`) +
     sortable responsive table showing **every pure JS/TS subsystem alongside every WASM
     subsystem**: rationale, wire raw/gz bytes, cold overhead (`fetch` @ 50 Mbps/10 Mbps + JS
     parse/eval + WASM compile/init), steady-state TS vs. WASM latency & speedup, amortized
     break-even `N_amortize` (`∞` when JS/TS wins!), linear memory pages × resident threads,
     unbounded-memory badge (`94` tracked), residency class badge (`eager-resident`,
     `lazy-resident`, `ephemeral-disposable`, `shared-memory-candidate`), and CI `.bench.*`
     coverage badge.
  5. **Cold-Boot & Bundle Diet Timeline:** Inline `<svg>` trend chart + milestone table tracking
     bare `/` `initialHtmlAndPreloadGz` vs `170 kB` ceiling and `onboarding-boot` vs `90 kB`.
  6. **Live Community GPU-Tier Summary (`k >= 5` Anonymized):** Fetches `/_/benchmarks/summary`
     with a short timeout (`5 s`) and renders coarse `(GPU Vendor, Device Class, Quality)` rows
     (`Runs`, `FPS p50`, `Frame p50/p95 ms`, `>20ms %`, `Cold Boot ms`), window selector
     (`7d` / `30d` / `90d`), and a calm fallback card when offline, unavailable, or before any tier
     reaches `k >= 5` devices.

---

## 4. Edge Routing, Headers, CSP, Service Worker & In-Game Discovery

### 4.1 Route & Header Matrix

| Path | `run_worker_first` | `Content-Type` | `Cache-Control` | `CORP` | `Vary` | CSP / Isolation |
| --- | --- | --- | --- | --- | --- | --- |
| `/changelog`, `/changelog/` | **Yes** | `text/html; charset=utf-8` | `no-cache` | `same-origin` | `Cookie, Sec-GPC` | Full `documentPolicy` CSP (`script-src 'self'`, zero inline JS), `nosniff`, COOP/COEP |
| `/changelog.xml` | **Yes** | `application/rss+xml; charset=utf-8` | `public, max-age=300` | `cross-origin` | *(omitted)* | `nosniff`; cookie-independent so RSS readers & CDN cache cleanly |
| `/changelog.json` | **Yes** | `application/json; charset=utf-8` | `public, max-age=300` | `cross-origin` | *(omitted)* | `nosniff`; cookie-independent feed |
| `/benchmarks`, `/benchmarks/` | **Yes** | `text/html; charset=utf-8` | `no-cache` | `same-origin` | `Cookie, Sec-GPC` | Full `documentPolicy` CSP (`script-src 'self'`, zero inline JS), `nosniff`, COOP/COEP |
| `/benchmarks/data.json` | Static Asset (`_headers`) | `application/json; charset=utf-8` | `public, max-age=300` | `same-origin` | *(omitted)* | `nosniff`, COEP `require-corp` |
| `/_/benchmarks/summary` | **Yes** (`/_/*`) | `application/json; charset=utf-8` | `public, max-age=300, stale-while-revalidate=60` | `same-origin` | *(omitted)* | `nosniff`, rate-limited, `k >= 5` anonymous JSON |

- **Missing static files never fall back to SPA `index.html`:** `router.ts` already guards
  `looksLikeFile` (segments containing `.`) and explicitly returns `404` JSON if `/changelog.xml`,
  `/changelog.json`, or `/benchmarks/data.json` is absent or returns `text/html`.
- **`_headers` rule budget:** `apps/collector/scripts/build-for-deploy.mjs` keeps total rules
  strictly `< 100` (currently ~`63` rules with the `50`-rule RFC 9842 dictionary cap; adding `3`
  rules for `/changelog.xml`, `/changelog.json`, `/benchmarks/data.json` stays well under `70`).
- **SPA Ring-Hop & Service Worker Isolation:**
  - `apps/web/src/skeleton/spa-ring-nav.ts` (`isSoloRing`) already restricts in-place ring swaps to
    `/` and `/r/*`, so `/changelog*` and `/benchmarks*` perform real full-page navigation.
  - `apps/web/src/sw.ts` (`isShellNavigationPathname` & `classifySwRequest`) already returns
    `'bypass'` for every non-`/` / non-`/r/*` navigation and every non-asset JSON/XML/API path.
    `sw.ts` sits at its frozen `1,041` LOC cap in `god-files-allowlist.json` and therefore needs
    **zero code edits** — Slice 5 (`#5630`) adds explicit bypass regression tests in
    `spa-ring-nav.test.ts` and `sw.test.ts`.

### 4.2 Calm In-Game Discovery Links (`+0 B` Bare `/` Cold Boot)

Consistent with `docs/decisions/2026-12-12-minimal-default-hud.md` (zero new resting corner pills
on bare `/`) and `COLD_BOOT_BUDGET_BYTES`:

- **Help dialog footer (`packages/ui/src/panels/help/dialog.ts`, lazy-loaded on open):** Place
  quiet `Changelog` (`/changelog`) and `Benchmarks` (`/benchmarks`) links alongside the existing
  `/health` link (`target="_blank" rel="noopener noreferrer"`).
- **Options dialog (`packages/ui/src/panels/options/dialog-sections.ts`, lazy-loaded on open):**
  Place quiet `Benchmarks` (`/benchmarks`) and `Changelog` (`/changelog`) links near `Performance
  Report` / footer (keeping `dialog-sections.ts` strictly `< 600` LOC; currently `523` LOC).

Because both dialogs are dynamically imported only when the player opens Help or Options, bare `/`
cold-boot JS/HTML stays strictly **`+0 B`**.

---

## 5. Wave 37 Task Sharding & Dependency Graph (Held Pending Go-Ahead)

```
  [Wave 37 — Parallel Tier 1 (ready immediately upon Paul's go-ahead)]
   ├── #5626 web-public-changelog-generator    (apps/web + docs/changelog)     [M]
   ├── #5627 bench-public-ledger-export        (tools/bench + docs/perf)       [M]
   └── #5628 collector-public-benchmarks-api   (apps/collector route only)     [M]
                                 │
                                 ▼
  [Wave 37 — Tier 2]
   └── #5629 web-public-benchmarks-page        (apps/web/benchmarks/**)        [M]
        depends_on: [bench-public-ledger-export]
                                 │
                                 ▼
  [Wave 37 — Tier 3 (Integration Glue)]
   └── #5630 collector-public-pages-routing    (collector router/headers/wrangler + vite + lazy UI links + CSP/SW tests) [S]
        depends_on: [web-public-changelog-generator, collector-public-benchmarks-api, web-public-benchmarks-page]
```

Every task's `owns` list is **100% file-disjoint**, so Tiers 1 and 2 can run concurrently across
multiple workers with zero merge conflicts once Paul gives the go-ahead.
