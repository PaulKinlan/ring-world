# Static GitHub Pages Homepage (`main:/docs`, Zero GitHub Actions)

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (2026-12-13)

## Context

Arcward's live WebGPU game runs on Cloudflare Workers at `https://arcward.app/`, while the
project's design documents, architectural decisions, performance research, and engineering logs
live in `PaulKinlan/ring-world`. Visitors arriving from GitHub or engineering write-ups need a
calm, cohesive public homepage showcasing Arcward's vision, WebGPU & worker architecture, Design
64 auto-research hill-climbing benchmarks, the LLM "When to WASM or Not" decision framework,
accepted design decisions, and player-friendly changelog — with direct links to launch the live
game on `https://arcward.app/`.

Because GitHub Actions is disabled on this repository to avoid CI minute costs, an
Actions-based `deploy-pages` workflow cannot be used.

## Decision

1. **Classic branch-based GitHub Pages (`branch: main`, `path: /docs`):**
   Publish the static homepage directly from `docs/` on `main` using `docs/.nojekyll` so GitHub
   Pages serves static HTML, CSS, SVG, and image assets with **zero `.github/workflows/*.yml`
   files** and zero GitHub Actions usage.
2. **Deterministic zero-dependency static generator (`tools/site/`):**
   Generate `docs/site.css`, `docs/index.html`, `docs/architecture/index.html`,
   `docs/research/index.html`, `docs/decisions/index.html`, and `docs/changelog/index.html`
   directly from canonical repository sources (`docs/decisions/*.md`, `docs/design/README.md`, and
   `docs/changelog/*.md` once Wave 37 lands) using Node built-ins only (`node tools/site/build.ts`,
   verified with `node --test tools/site/build.test.ts`).
3. **Zero client-side JavaScript & subpath-safe relative URLs:**
   Emit strictly static, accessible (WCAG 2.2 AA, `prefers-reduced-motion`, `forced-colors`)
   HTML/CSS with zero `<script>` tags and strictly relative asset/navigation links (`./`, `../`,
   `./site-assets/...`) so every route works identically under
   `https://paulkinlan.github.io/ring-world/` and local preview servers.
4. **Gemini Nano Banana 3 editorial artwork:**
   Store the three text-free editorial plates in `docs/site-assets/` (`hero-ringworld.jpg`,
   `architecture-plate.jpg`, `research-lattice.jpg`), each optimized `< 250 kB` alongside exact
   prompts and provenance in `docs/site-assets/README.md` (`AGENTS.md` Rule 5).

## Consequences

- `https://paulkinlan.github.io/ring-world/` updates automatically whenever `docs/` changes land
  on `main`, with `$0` GitHub Actions cost and zero impact on `apps/web` cold-boot budgets.
- Every accepted decision in `docs/decisions/*.md` and every future Wave 37 changelog entry in
  `docs/changelog/*.md` can be re-rendered deterministically via `node tools/site/build.ts`.
- Because `docs/decisions/index.html` is `.html` rather than `.md`, `tools/check/src/decisions.ts`
  continues enforcing `AGENTS.md` Rule 4 on `docs/decisions/*.md` unaffected.
