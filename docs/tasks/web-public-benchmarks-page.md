---
id: web-public-benchmarks-page
title: "Standalone public /benchmarks page with Metal 3 trends, full-game Pure JS/TS vs WASM lifecycle & residency scorecard, live k>=5 community tiers, and /bench/phone/ CTA"
milestone: M4
wave: 37
package: apps/web
owns:
  - apps/web/benchmarks/**
  - apps/web/src/benchmarks/**
  - apps/web/dev/benchmarks.ts
depends_on: [bench-public-ledger-export]
critical_path: false
size: M
design: [69-public-changelog-and-benchmarks.md, 64-perf-dashboard-and-hill-climbing.md, 67-ui-house-style.md, 30-accessibility.md, 32-telemetry-privacy.md]
---

## Goal

Build the standalone public `/benchmarks` web page (`apps/web/benchmarks/index.html` + external ES module `apps/web/src/benchmarks/**`) and Vite data plugin (`apps/web/dev/benchmarks.ts`) with **zero byte impact on bare `/`** and strict CSP compliance (zero inline `<script>`, zero `innerHTML`), showcasing verified Apple Metal 3 GPU frame/pass trends, **all pure JS/TS game subsystems alongside WASM subsystems** (cold fetch/parse/compile/instantiate cost, steady-state latency, amortized break-even `N_amortize`, linear memory pages × resident threads, unbounded-memory indicator, residency class, and honest `4/19` CI `.bench.*` coverage), cold-boot JS bundle diet trends, live anonymized `k >= 5` community GPU-tier summaries from `GET /_/benchmarks/summary` (with graceful static-only fallback), and a prominent **"Run benchmark on your device"** CTA linking to `/bench/phone/` (tracked in `#5629`, decision `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md`).

> **Hold note:** Held per Paul's instruction (`2026-12-13`) pending explicit go-ahead before claiming or dispatching workers.

## Consumes

- `docs/perf/public-benchmarks-snapshot.json` (produced by `#5627` `bench-public-ledger-export`)
- `docs/design/69-public-changelog-and-benchmarks.md` (Section 3.1–3.5 exact UI layout, formulas, community summary JSON contract, and budgets)
- `docs/design/67-ui-house-style.md` (`--aw-*` color/typography/spacing/touch-target/contrast/forced-colors tokens)
- `apps/web/bench/phone/index.html` (existing standalone multi-page HTML entry pattern in `apps/web`)
- `GET /_/benchmarks/summary` response contract (Section 3.4 of Design 69, implemented by `#5628`)

## Produces

- `apps/web/dev/benchmarks.ts` (exporting `benchmarksDataPlugin(repoRoot): Plugin`, wired into `apps/web/vite.config.ts` by `#5630`):
  - Serves `/benchmarks/data.json` from `docs/perf/public-benchmarks-snapshot.json` during `vite dev` and copies it to `dist/benchmarks/data.json` during `vite build`.
- `apps/web/benchmarks/index.html`:
  - Standalone semantic HTML5 page referencing `<script type="module" src="/src/benchmarks/entry.ts"></script>` (zero inline `<script>` tags!), inline `<style>` using `--aw-*` tokens (`67-ui-house-style.md`), OG/Twitter tags, skip link, and static loading shell.
- `apps/web/src/benchmarks/` (modular TypeScript files, every non-test file `<= 600` LOC, zero imports from `@arcward/render`, `@arcward/worldgen`, `@arcward/sim`, `@arcward/audio`, or `apps/web/src/app.ts`):
  - `types.ts`: strict runtime decoders for `/benchmarks/data.json` and `/_/benchmarks/summary` (defensively validates untrusted JSON before rendering).
  - `charts.ts`: safe inline `<svg>` builders (`document.createElementNS('http://www.w3.org/2000/svg', ...)` + `textContent` ONLY — zero `innerHTML`) for:
    - Apple Metal 3 GPU per-pass horizontal bar chart with budget markers vs. `16.67 ms` (`60 fps`) and hardware-tier ceilings (`mobile`, `laptop`, `desktop`, `retina`).
    - Cold-boot JS gzip bundle diet trend chart against `170 kB` initial and `90 kB` `onboarding-boot` ceilings.
  - `subsystems-view.ts`: interactive, accessible **Full-Game Logic Coverage & Apples-to-Apples Pure JS/TS vs. WASM Decision Scorecard**:
    - Runtime filter controls (`All`, `Pure JS/TS`, `WASM + TS`, `GPU WGSL`) and network reference toggle (`50 Mbps Wi-Fi` vs `10 Mbps 4G`) using proper ARIA (`role="radiogroup"` / `aria-pressed`) and non-color indicators (`data-aw-kind="choice"`).
    - Clearly displays ALL 19 workspace packages + `apps/web` + `apps/collector` side by side so visitors see *why* pure JS/TS subsystems stay JS/TS alongside WASM subsystems: rationale, wire raw/gz bytes, cold overhead (`fetch` + `JS parse/eval` + `WASM decode/compile/init`), steady-state TS vs. WASM latency & speedup, amortized break-even `N_amortize` (`∞ — JS/TS wins` when applicable), linear memory pages (`64 KiB` × resident worker threads), unbounded-memory warning badge (`94` tracked), residency class badge (`eager-resident`, `lazy-resident`, `ephemeral-disposable`, `shared-memory-candidate`), and honest CI `.bench.*` coverage meter (`4/19` today).
  - `community-view.ts`: fetches `/_/benchmarks/summary?window=<7d|30d|90d>` with `AbortController` (`5 s` timeout), renders anonymized `k >= 5` community GPU-tier rows + explicit `k >= 5` privacy badge + suppressed-buckets note, and renders a calm static-only fallback card when offline, HTTP error, or `0` buckets meet `k >= 5`.
  - `entry.ts`: orchestrates loading `/benchmarks/data.json` + `/_/benchmarks/summary`, prominent **"Run benchmark on your device"** CTA button -> `/bench/phone/` (`>= 44px` touch target, privacy disclosure), links to `/changelog` and `/`, and zero console errors.
- Tests:
  - `apps/web/src/benchmarks/benchmarks.test.ts` (Node unit tests for JSON decoders, `N_amortize` display formatting, filter/sort logic, zero `innerHTML` usage, graceful fallback states).
  - `apps/web/src/benchmarks/benchmarks.browser.test.ts` (Playwright Chromium test checking rendering of all 5 sections, prominent `/bench/phone/` CTA link, runtime filter switching between `Pure JS/TS` and `WASM + TS`, offline/503 community fallback, WCAG focus & `forced-colors` / `prefers-reduced-motion` media emulation, `>= 44px` coarse touch targets, and zero CSP/page errors).

## Steps

1. Write `apps/web/src/benchmarks/benchmarks.test.ts` first covering schema decoding, XSS-safe DOM rendering (malicious strings rendered strictly as `textContent`), pure JS/TS vs. WASM filtering, and offline fallback.
2. Implement `apps/web/dev/benchmarks.ts`, `apps/web/benchmarks/index.html`, and the modular files under `apps/web/src/benchmarks/`.
3. Write and run `apps/web/src/benchmarks/benchmarks.browser.test.ts` in Chromium (verifying zero CSP violations, keyboard navigation, responsive phone `375×812` & desktop `1280×800` layouts, and offline fallback).
4. Verify `/benchmarks` bundle size (`<= 25 kB` gzip total HTML+CSS+JS) and zero imports from game engine packages.
5. Run `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/web test:browser` (or targeted browser spec), `pnpm --filter @arcward/web typecheck`, `pnpm --filter @arcward/web lint`, and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- Standalone `/benchmarks` page renders all 5 sections cleanly with **zero inline `<script>` tags** and **zero `innerHTML`/`outerHTML`/`insertAdjacentHTML`** calls (`no-innerhtml` & `ui-hygiene` checks pass).
- All 19 packages + `apps/web` + `apps/collector` appear in the apples-to-apples Pure JS/TS vs. WASM Decision & Lifecycle Scorecard with full cold-cost, steady-state, `N_amortize`, `64 KiB` × thread linear memory residency, unbounded-memory count, residency class, and honest CI `.bench.*` coverage metrics.
- Prominent **"Run benchmark on your device"** CTA links cleanly to `/bench/phone/` with `>= 44px` touch target and clear `k >= 5` privacy explanation.
- Live community section handles offline, `503`, `429`, and empty (`0` buckets meeting `k >= 5`) states gracefully without breaking the verified static sections.
- `/benchmarks` total asset weight stays `<= 25 kB` gzip and adds **`+0 B`** to bare `/` cold boot.
- All Node and browser tests and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-web-public-benchmarks-page.md`.

## Out of scope

- Wiring `benchmarks/index.html` and `benchmarksDataPlugin` into `apps/web/vite.config.ts` or collector routing/headers (owned by `#5630` `collector-public-pages-routing`).
- Modifying `/bench/phone/` (`apps/web/src/bench/phone/**`) or bare `/` `apps/web/index.html`.
- Modifying `packages/core` or `apps/collector`.
