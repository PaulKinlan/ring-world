---
id: web-public-changelog-generator
title: "Curated docs/changelog/ entries compiled at build time into static /changelog, /changelog.xml, and /changelog.json"
milestone: M4
wave: 37
package: apps/web
owns:
  - docs/changelog/**
  - apps/web/scripts/build-changelog.mjs
  - apps/web/dev/changelog.ts
  - apps/web/src/changelog/**
depends_on: []
critical_path: false
size: M
design: [69-public-changelog-and-benchmarks.md, 67-ui-house-style.md, 30-accessibility.md, 09-parallel-development.md]
---

## Goal

Create the curated player-facing changelog source folder (`docs/changelog/`) with a plain-English authoring guide and initial milestone entries, plus a deterministic static compiler (`apps/web/scripts/build-changelog.mjs`) and Vite plugin (`apps/web/dev/changelog.ts`) producing zero-JS static `/changelog` (`dist/changelog/index.html`), RSS 2.0 (`/changelog.xml`), and JSON (`/changelog.json`) with clickable same-origin "Try it" world links and strict CSP/XSS guarantees (tracked in `#5626`, decision `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md`).

> **Hold note:** Held per Paul's instruction (`2026-12-13`) pending explicit go-ahead before claiming or dispatching workers.

## Consumes

- `docs/design/69-public-changelog-and-benchmarks.md` (Section 2 schema, writing rubric, `tryUrl` allowlist, RSS/JSON output formats, byte budgets)
- `docs/design/67-ui-house-style.md` (`--aw-*` dark palette tokens, `--aw-accent: #ffc872`, WCAG 2.2 AA focus/contrast/forced-colors/touch-target rules)
- `README.md` and `docs/log/2026-12-*.md` (ground truth for initial shipped player-facing milestones)
- `apps/web/dev/surfaces.ts` & `apps/web/dev/models.ts` (existing Vite plugin conventions in `apps/web/dev/`)

## Produces

- `docs/changelog/README.md`:
  - Documents one-file-per-entry naming (`YYYY-MM-DD-<kebab-slug>.md`), required/optional YAML frontmatter fields (`id`, `date`, `title`, `summary`, `category`, `tryUrl?`, `tryLabel?`, `highlights?`, `milestone?`, `prs?`), safe `tryUrl` rules, and the plain-English player writing rubric (when agents should vs. should not add an entry).
- `docs/changelog/*.md` (6 initial curated player-friendly entries grounded in shipped milestones):
  - `2026-12-12-serene-skies-and-lighter-graphics.md`
  - `2026-12-12-living-ring-seasons-and-wildlife.md`
  - `2026-12-11-ring-of-the-day-and-shared-worlds.md`
  - `2026-12-10-oneill-cylinders-and-closed-habitats.md`
  - `2026-12-09-flycycles-gliders-and-digging.md`
  - `2026-12-08-stand-on-the-ring-in-webgpu.md`
- `apps/web/scripts/build-changelog.mjs` (pure Node ESM, zero new dependencies, `<= 600` LOC):
  - Exports `parseChangelogEntry`, `validateTryUrl`, `renderSafeMarkdown`, `buildChangelogArtifacts`, and `writeChangelogDist(repoRoot, distDir)`.
  - Enforces strict frontmatter validation (matching `id`, ISO `YYYY-MM-DD`, allowed `category` enum, length bounds, safe same-origin `tryUrl` allowlist matching `/`, `/r/*`, `/w/*`, `/day*`, or `/bench/phone/` with zero control chars or `..` traversal).
  - Renders Markdown safely (headings/paragraphs/lists/bold/italic/code/safe links only; full HTML & XML entity escaping; zero raw HTML passthrough; strips/rejects `javascript:` and `data:` URIs).
  - Emits deterministic `dist/changelog/index.html` (`0 B` JavaScript — zero `<script>` tags, inline `<style>` referencing `--aw-*` tokens, `forced-colors`, `prefers-contrast: more`, `prefers-reduced-motion`, `>= 44px` touch targets on "Try it" links, `<link rel="alternate">` for RSS & JSON, OG/Twitter tags, header/footer links to `/`, `/benchmarks`, `/changelog.xml`, `/changelog.json`), `dist/changelog.xml` (valid RSS 2.0 + Atom `self` link + RFC-822 `pubDate`), and `dist/changelog.json` (`v: 1`).
- `apps/web/dev/changelog.ts` (exporting `changelogPlugin(repoRoot): Plugin`, ready for wiring into `apps/web/vite.config.ts` in `#5630`):
  - Serves `/changelog`, `/changelog/`, `/changelog.xml`, and `/changelog.json` live during `vite dev`.
  - Emits all three static artifacts into `outDir` during `vite build` (`closeBundle` or `generateBundle`).
- `apps/web/src/changelog/changelog.test.ts` (Node Vitest unit suite covering frontmatter validation, `tryUrl` rejection of XSS/traversal/cross-origin URLs, HTML/XML escaping, zero `<script>` tags, RSS 2.0 + JSON v1 schema checks, deterministic sorting, and `dist/changelog/index.html <= 48 kB` raw / `<= 14 kB` gzip).

## Steps

1. Write `apps/web/src/changelog/changelog.test.ts` first covering schema validation, `tryUrl` security rejection (`javascript:`, `//evil.example`, `/../admin`), raw HTML escaping, RSS XML well-formedness, JSON `v: 1` shape, zero `<script>` tags, and byte budgets.
2. Author `docs/changelog/README.md` and the 6 initial plain-English curated entries under `docs/changelog/`.
3. Implement `apps/web/scripts/build-changelog.mjs` and `apps/web/dev/changelog.ts`, keeping every non-test `.ts`/`.mjs` file cleanly modular and `<= 600` LOC.
4. Run `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/web typecheck`, `pnpm --filter @arcward/web lint`, and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- All 6 initial entries under `docs/changelog/` compile cleanly and read in plain player-friendly English with verified clickable `tryUrl` links.
- Emitted `changelog/index.html` contains **zero `<script>` tags** (`0 B` JS), passes strict CSP (`script-src 'self'`), uses `--aw-*` tokens with WCAG 2.2 AA contrast, `forced-colors: active`, `prefers-contrast: more`, and `>= 44px` touch targets, and stays `<= 48 kB` raw / `<= 14 kB` gzip.
- Emitted `changelog.xml` is valid RSS 2.0 with Atom `self` link and escaped XML; `changelog.json` matches the `v: 1` schema.
- Build compile time for 100 synthetic entries measures `< 50 ms` (printed in tests; asserted only at `10×` budget per `AGENTS.md` Rule 9).
- All tests and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-web-public-changelog-generator.md`.

## Out of scope

- Wiring `changelogPlugin` into `apps/web/vite.config.ts`, `apps/collector/src/router.ts`, `headers.ts`, `wrangler.jsonc`, or lazy Help/Options links (owned by `#5630` `collector-public-pages-routing`).
- Any edits to `apps/web/index.html` or bare `/` runtime JS (`+0 B` cold-boot impact).
- Adding new npm dependencies or modifying `packages/core`.
