# 2026-12-12 — `infra-visual-pr-diff-gallery` (#5453)

**Branch:** `antigravity/infra-5453-visual-pr-diff-gallery`  
**PR:** `#5500` (`Closes #5453`, `Refs #5421`)  
**Tool / Model:** `render-terrain` (`antigravity`, `hydrogen-l-tf-high`)

## Summary

Implemented the 4-view visual PR diff capture, PNG comparison, and standalone HTML/Markdown gallery suite strictly inside `tools/bench/src/pr-gallery/`:

- [`views.ts`](../../tools/bench/src/pr-gallery/views.ts) (110 LOC): defines `PR_GALLERY_VIEWS` with the 4 canonical views (`bare-desktop` `1440×900`, `arch-50km` `1440×900` `alt=50000`, `mobile-portrait` `390×844` touch DPR 2, `dusk-night` `1440×900` `t=0.78`) and `selectPrGalleryViews`.
- [`diff.ts`](../../tools/bench/src/pr-gallery/diff.ts) (181 LOC): implements `compareGalleryImages`, reusing `decodePng`, `encodePng`, `compareRgba`, and `inspectUniformFrame` from `tools/bench/visual/png.ts` to reject uniform/solid frames (`uniformFrameRejected: true`, `passed: false`), handle dimension mismatches gracefully, compute `meanLumaDelta` / `maxChannelDelta` / `diffRatio`, and encode heatmap `diffPng` images.
- [`render-card.ts`](../../tools/bench/src/pr-gallery/render-card.ts) (326 LOC): implements `renderPrGalleryMarkdown` (compact GitHub PR table + `<details>` block) and `renderPrGalleryHtml` (standalone offline `Baseline | Candidate | Heatmap Diff` dark-mode HTML gallery with single-frame fallback when baseline is absent and zero external CDN links), with strict HTML/Markdown escaping and URL validation (`sanitizeHttpUrl`, PNG data URI / relative artifact regex checks).
- [`capture.ts`](../../tools/bench/src/pr-gallery/capture.ts) (430 LOC) & [`cli.ts`](../../tools/bench/src/pr-gallery/cli.ts) (88 LOC): Playwright Chromium capture runner using `browserLaunchOptions`, supporting `--base`, `--serve`, `--out`, `--baseline-dir`, `--views`, `--channel-threshold`, `--max-diff-ratio`, `--update-baselines`, `--fail-on-diff`, `--headed`, `--no-embed-html`, and `--json`, with strict `http(s)` URL validation and `..`/control-char path traversal rejection.
- [`index.ts`](../../tools/bench/src/pr-gallery/index.ts) (31 LOC) & [`pr-gallery.test.ts`](../../tools/bench/src/pr-gallery/pr-gallery.test.ts) (427 LOC): Node-only Vitest suite written before implementation covering view selection, PNG diffing, uniform-frame rejection, dimension mismatches, XSS/URL/Markdown escaping, missing baselines, and CLI/path validation.

## Sample Generated Markdown Card Output

```markdown
### PR #5500 Visual Diff Gallery — **PASS**

Target: `https://preview.arcward.app/pr-5500` · Commit: `abc1234` · PR: `#5500` · Generated: `2026-12-12T21:35:00Z`

| View | Viewport | Status | Diff % | Mean Luma Δ | Max Δ | Notes |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `bare-desktop` | 1440x900 | PASS | 0.00% | 0.00 | 0 | firstFrame=145ms; capture=320ms |
| `arch-50km` | 1440x900 | PASS | 0.00% | 0.00 | 0 | firstFrame=167ms; capture=355ms |
| `mobile-portrait` | 390x844 | NO BASELINE | 0.00% | 0.00 | 0 | No baseline PNG provided (first-time capture).; firstFrame=189ms; capture=390ms |
| `dusk-night` | 1440x900 | PASS | 0.00% | 0.00 | 0 | firstFrame=211ms; capture=425ms |

<details>
<summary>Captured views &amp; artifacts (4)</summary>

- **Bare Desktop /** (`bare-desktop`)
  - Address: `/?t=0.5`
  - Image dims: 2880x1800
  - Candidate: `bare-desktop.candidate.png`
  - Baseline: `bare-desktop.baseline.png`
  - Diff heatmap: `bare-desktop.diff.png`
- **50 km Arch Vista** (`arch-50km`)
  - Address: `/r/amber-hollow?class=great&t=0.5&alt=50000&look=0,-15`
  - Image dims: 2880x1800
  - Candidate: `arch-50km.candidate.png`
  - Baseline: `arch-50km.baseline.png`
  - Diff heatmap: `arch-50km.diff.png`
- **Mobile Portrait** (`mobile-portrait`)
  - Address: `/?t=0.5`
  - Image dims: 780x1688
  - Candidate: `mobile-portrait.candidate.png`
- **Dusk / Night** (`dusk-night`)
  - Address: `/r/amber-hollow?class=great&t=0.78&look=180,18`
  - Image dims: 2880x1800
  - Candidate: `dusk-night.candidate.png`
  - Baseline: `dusk-night.baseline.png`
  - Diff heatmap: `dusk-night.diff.png`

</details>
```

## Verification & Measurements

- `pnpm exec biome check --write tools/bench/src/pr-gallery/`: 7 files checked, 0 errors, 0 warnings.
- `pnpm --filter @arcward/tool-bench test:node`: 15 test files passed (88 tests total) in **2.49 s** (`src/pr-gallery/pr-gallery.test.ts`: **12/12 tests in 10–13 ms**, 0 Chromium required).
- `pnpm --filter @arcward/tool-bench typecheck`: 0 errors.
- `node --experimental-strip-types tools/check/src/cli.ts --browser=none`: all 20/20 repo ratchets passed (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`, `ratchets`).
- `node --experimental-strip-types tools/bench/src/pr-gallery/cli.ts --help`: exited 0.
- Live Metal 3 Playwright CLI smoke (`--serve --views bare-desktop,mobile-portrait` with default `1500 ms` settle + `app.firstFrame` wait): captured non-uniform `2880×1800` (`bare-desktop`) and `780×1688` (`mobile-portrait`) PNGs plus `gallery.html` and `summary.md` (`PASS`, and verified early uniform-frame rejection cleanly when a capture ran prior to `firstFrame`).
- Full uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`: passed on final head (`@arcward/tool-bench:test:browser` `visual/visual.test.ts` `17/17` in `~14 s` on `apple · metal-3`, `20/20` ratchets, `15/15` Node test files).
