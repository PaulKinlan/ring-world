# 2026-12-13 — Static GitHub Pages Homepage (`main:/docs`, Zero GitHub Actions)

- **Tool / Model:** `[antigravity gemini (gh-pages-homepage)]`
- **Branch:** `antigravity/feat-gh-pages-homepage` (cut from `origin/main` `fd8514fab`)
- **Decision:** `docs/decisions/2026-12-13-github-pages-static-homepage.md` (`accepted`, Paul, `2026-12-13`)
- **Publishing mode:** Classic branch-based GitHub Pages (`branch: main`, `path: /docs`, `docs/.nojekyll`, **zero `.github/workflows/*.yml` files**)

---

## 1. What Was Built

### Editorial Visual Assets (`docs/site-assets/`, `AGENTS.md` Rule 5)

Added three text-free `1344×756` (`16:9`) Gemini Nano Banana 3 visual plates optimized with `sips -s format jpeg -s formatOptions 82`, documented with verbatim prompts and generation metadata in `docs/site-assets/README.md`:

| File | Dimensions | Size | Role |
| --- | --- | ---: | --- |
| `docs/site-assets/hero-ringworld.jpg` | `1344×756` | `239 kB` | Full-bleed LCP hero backdrop on `docs/index.html` (`fetchpriority="high"`) |
| `docs/site-assets/architecture-plate.jpg` | `1344×756` | `221 kB` | Orbital habitat cutaway plate on `docs/architecture/index.html` |
| `docs/site-assets/research-lattice.jpg` | `1344×756` | `245 kB` | Procedural heightfield-to-froxel plate on `docs/research/index.html` |

### Zero-Dependency Deterministic Static Site Generator (`tools/site/`)

Implemented using Node built-ins only (`node:fs`, `node:path`, `node:url`, `node:test`, `node:assert/strict`) with zero root `package.json` or `pnpm-lock.yaml` changes, every non-test `.ts` file strictly `<= 495` LOC:

- `tools/site/parse-docs.ts` (`454` LOC): Parses canonical `docs/decisions/*.md` (`151` accepted, `27` proposed, `4` superseded), `docs/design/README.md` (`68` design docs, including Design 70 LLM-WASM Decision Framework), and optional Wave 37 `docs/changelog/*.md` entries (with strict Design 69 `tryUrl` validation and milestone fallback until Wave 37 lands).
- `tools/site/diagrams.ts` (`264` LOC): Accessible inline `<svg>` artwork for the orbital brand emblem, 3 bento preview diagrams, 4-worker + AudioWorklet topology, WebGPU pass graph (`Prepare -> Prepass -> Hi-Z -> Terrain/Trees/Water -> Froxels/Clouds -> TAAU Reactive -> Post RCAS`), Tier 0/1/2 edge layering, and the LLM "When to WASM or Not" lifecycle break-even diagram.
- `tools/site/templates.ts` (`190` LOC): HTML/attribute escaping, semantic HTML5 shell with zero `<script>` tags, zero inline `style=` attributes, skip link, Open Graph metadata, and subpath-safe relative navigation (`./`, `../`).
- `tools/site/site.css` (`19 kB` raw): Modern vanilla CSS with custom properties, `color-mix(in oklab, ...)`, `@container` size-aware bento and changelog cards, `content-visibility: auto` + `contain-intrinsic-size` on below-the-fold sections, `prefers-reduced-motion`, `prefers-contrast: more`, `forced-colors: active` (`ButtonFace`/`ButtonText` + `Highlight`), and `>= 44px` touch targets under `(pointer: coarse)`.
- `tools/site/pages-home.ts` (`495` LOC): Emits `docs/index.html` and `docs/architecture/index.html`.
- `tools/site/pages-research.ts` (`316` LOC): Emits `docs/research/index.html` (Design 64 ABBAABBA hill-climbing verified wins & honest reverts + LLM "When to WASM or Not" lifecycle cost framework).
- `tools/site/pages-archive.ts` (`228` LOC): Emits `docs/decisions/index.html` (browsable archive of all `150` accepted decisions grouped by domain with native `<details>`) and `docs/changelog/index.html` (player-friendly milestones with clickable `https://arcward.app` deep links).
- `tools/site/build.ts` (`100` LOC): Deterministic CLI (`node tools/site/build.ts` and `--check`).
- `tools/site/build.test.ts` (`227` LOC): `node:test` verification covering determinism, zero scripts/inline styles, zero broken relative links or root-absolute paths, image size/provenance budgets, real accepted decision summary extraction (`>= 95%`), Wave 37 `docs/changelog/*.md` ingestion & `tryUrl` XSS rejection, and committed-output byte parity.

### Emitted Static GitHub Pages Output (`docs/`)

- `docs/.nojekyll` (`0 B`)
- `docs/site.css` (`19 kB`)
- `docs/index.html` (`25 kB`, `0 B` JS)
- `docs/architecture/index.html` (`29 kB`, `0 B` JS)
- `docs/research/index.html` (`23 kB`, `0 B` JS)
- `docs/decisions/index.html` (`124 kB`, `0 B` JS, `151` accepted records)
- `docs/changelog/index.html` (`15 kB`, `0 B` JS)

---

## 2. Verification & Measurements

- `node tools/site/build.ts` & `node tools/site/build.ts --check` — deterministic match across all `7` files (`151` accepted decisions, `68` design docs, `6` changelog entries).
- `node --test tools/site/build.test.ts` — `6/6` tests passed in `~200 ms`.
- `./node_modules/.bin/biome check tools/site` — `0` errors, `0` warnings across all `9` files.
- `./node_modules/.bin/tsc --noEmit --strict --noUncheckedIndexedAccess ... tools/site/build.ts tools/site/build.test.ts` — `0` errors.
- `TURBO_FORCE=true pnpm check --strict --browser=none` — run on final committed HEAD (recorded on PR).
- Hygiene audit (`git diff origin/main` & `git grep`) — verified `0` local filesystem path leaks and `0` `.github/workflows/*.yml` files added.

## 3. Left Unfinished / Next Steps

- One-time repository setting toggle (when Paul enables GitHub Pages in repo settings): select **Deploy from a branch** -> `main` -> `/docs` so `https://paulkinlan.github.io/ring-world/` goes live immediately after merge.
- Once Wave 37 (`#5626`) adds `docs/changelog/*.md`, running `node tools/site/build.ts` automatically compiles those canonical entries into `docs/changelog/index.html`.
