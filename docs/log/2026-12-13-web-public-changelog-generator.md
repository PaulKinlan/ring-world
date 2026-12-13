# 2026-12-13 — Wave 37: Public `/changelog` Generator (`#5626`)

- Agent: `[antigravity gemini-flash-next]`
- Branch: `antigravity/feat-5626-public-changelog`
- Issue: `Closes #5626`
- Draft PR: `#5770`

## What Was Built

Implemented the curated player-facing changelog source schema, zero-dependency static compiler, Vite dev/build plugin, initial curated entries, and unit tests strictly inside `#5626` (`docs/tasks/web-public-changelog-generator.md` and `docs/design/69-public-changelog-and-benchmarks.md` §2):

- **Curated source directory (`docs/changelog/`):**
  - `docs/changelog/README.md` documenting frontmatter validation rules, allowed `category` values, safe relative `tryUrl` allowlist, and plain-English player voice rubric.
  - Six initial curated entries (`2026-12-08-stand-on-the-ring-in-webgpu.md`, `2026-12-09-flycycles-gliders-and-digging.md`, `2026-12-10-oneill-cylinders-and-closed-habitats.md`, `2026-12-11-ring-of-the-day-and-shared-worlds.md`, `2026-12-12-living-ring-seasons-and-wildlife.md`, `2026-12-12-serene-skies-and-lighter-graphics.md`). Verified compatibility with `tools/site/parse-docs.ts` (`parseChangelogEntries('.')` parsed all 6 entries cleanly).
- **Zero-dependency compiler (`apps/web/scripts/build-changelog.mjs`, `550 <= 600` LOC):**
  - Strict pure-Node frontmatter parser (zero third-party runtime/build deps, `Object.create(null)` prototype-pollution safe, exact ISO calendar date validation + filename date/id parity, bounded field lengths).
  - Safe Markdown subset renderer (`h3`, `p`, `ul/li`, `strong`, `em`, `code`, validated links) with HTML/XML escaping and dangerous URI protocol rejection (`javascript:`, `data:`, cross-origin `tryUrl`, path traversal, control characters).
  - Deterministic emissions for `dist/changelog/index.html` (`0 B` JS / zero `<script>` tags, strict Design 67 `--aw-*` dark palette, distinct border styles paired with category labels, skip-to-main link, single `<h1>`, `>= 44px` coarse touch targets, `:focus-visible`, `prefers-contrast: more`, `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce`, `forced-colors: active`), `dist/changelog.xml` (RSS 2.0 + Atom `self`), and `dist/changelog.json` (`v: 1`).
- **Vite dev/build plugin (`apps/web/dev/changelog.ts`, `117 <= 600` LOC):**
  - Exports `resolveChangelogRoute` and `changelogPlugin(repoRoot)` serving `/changelog`, `/changelog/`, `/changelog.xml`, and `/changelog.json` on dev requests and emitting static artifacts on build (`+0 B` bare `/` cold-boot impact; `#5630` handles production Vite/collector wiring).
- **Node unit test suite (`apps/web/src/changelog/changelog.test.ts`, `500` LOC):**
  - Covers schema/calendar parity validation, `tryUrl` XSS/traversal rejection, HTML/XML/Markdown escaping, determinism, Design 67/69 accessibility markers, byte budgets, 100-entry compile speed budget (`measureBudget` Rule 9 guard), and Vite dev middleware + `writeBundle` emissions.
  - Uses `process.getBuiltinModule` and dynamic URL imports so `@arcward/web` `tsconfig.json` stays clean of `@types/node`.

## Measurements

- **Artifact byte budgets (`node -e` calling `buildChangelogArtifacts('.')` across the 6 initial entries):**
  - `dist/changelog/index.html`: `14,204 B` raw (`<= 48 KiB`), `5,011 B` gzip (`<= 14 KiB`), `0 B` JS (`0` `<script>` tags).
  - `dist/changelog.xml`: `5,167 B` (`<= 64 KiB`).
  - `dist/changelog.json`: `7,825 B` (`<= 64 KiB`).
  - Bare `/` cold-boot delta: `+0 B`.
- **Compiler speed (`node -e`, 10 timed runs over 100 synthetic entries):**
  - `6.16 ms` min / `9.22 ms` median / `34.11 ms` max (`< 50 ms` Design 69 target).
- **Pre-commit targeted checks:**
  - `pnpm biome check --write` on compiler, plugin, and tests: passed (`Checked 3 files in 12ms`).
  - `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): passed.
  - `pnpm --filter @arcward/web exec vitest run --project node src/changelog/changelog.test.ts`: `6/6` passed (`220 ms` test execution, `417 ms` total).
  - `node --experimental-strip-types -e "import { parseChangelogEntries } from './tools/site/parse-docs.ts'; ..."` (`site-parse`): parsed `docs/changelog` (`6` entries).
- **Full verification (`pnpm check --strict`):**
  - Stage 1 (off-GPU `--browser=none`) and Stage 2 (full `--strict` with Chromium via `[chromium-slot]`) results recorded on Draft/Ready `PR #5770`.
