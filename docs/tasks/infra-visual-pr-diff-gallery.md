---
id: infra-visual-pr-diff-gallery
title: "Automated 4-view visual PR diff capture and side-by-side HTML/Markdown gallery generator"
milestone: M4
wave: 35
package: tools/bench
owns:
  - tools/bench/src/pr-gallery/**
depends_on: []
critical_path: false
size: M
design: [08-performance-and-observability.md, 30-accessibility.md, 33-visual-target.md]
---

## Goal

Give every render and UI pull request an immediate, scannable 4-view visual check across desktop, distant arch, mobile portrait, and dusk/night lighting (umbrella `#5422`, Wave D). Build a self-contained module under `tools/bench/src/pr-gallery/` that defines the 4 canonical PR gallery views (`1440×900` bare `/`, `50 km` arch vista, `390×844` mobile portrait, and dusk/night lighting), runs deterministic captures against base vs. PR URLs (or baseline PNGs) with uniform-black-frame guards, computes pixel-diff heatmaps + metrics, and renders both a standalone side-by-side HTML gallery and a compact GitHub PR Markdown comparison card.

## Consumes

- `tools/bench/visual/png.ts` (PNG encode/decode & pixel diff helpers)
- `tools/bench/visual/runner.ts` and `tools/bench/visual/report.ts` (existing Playwright capture and uniform-frame rejection patterns)
- `tools/bench/src/presets.ts` (`MACBOOK_RETINA_VIEWPORT`, canonical ring addresses)
- `tools/bench/src/server.ts` (local static/preview server helper when comparing local builds)

## Produces

- `tools/bench/src/pr-gallery/views.ts`:
  - `PR_GALLERY_VIEWS: readonly PrGalleryView[]` defining the exact 4 canonical shots:
    1. `bare-desktop`: `1440×900` (DPR 1 or 2), bare `/` arrival view (`/?t=0.5`, serene default HUD)
    2. `arch-50km`: `1440×900`, `50 km` high-altitude arch vista looking along the ring band (`/r/amber-hollow?class=great&t=0.5` at high vantage)
    3. `mobile-portrait`: `390×844` (DPR 2, touch-sized viewport), bare `/` mobile portrait ergonomics & above-the-fold layout check
    4. `dusk-night`: `1440×900`, dusk/night sky & horizon lighting shot (`/r/amber-hollow?class=great&t=0.78`)
- `tools/bench/src/pr-gallery/diff.ts`:
  - `PrGalleryViewDiff`: `{ readonly viewId: string; readonly label: string; readonly width: number; readonly height: number; readonly diffRatio: number; readonly maxChannelDelta: number; readonly meanLumaDelta: number; readonly passed: boolean; readonly uniformFrameRejected: boolean; readonly baselinePath?: string; readonly candidatePath: string; readonly diffPath?: string }`
  - `compareGalleryImages(opts: { baselinePng?: Uint8Array; candidatePng: Uint8Array; channelThreshold?: number; maxDiffRatio?: number }): { diffRatio: number; maxChannelDelta: number; meanLumaDelta: number; uniformFrameRejected: boolean; diffPng?: Uint8Array }` — rejects solid/black compositor frames (`uniformFrameRejected: true`) so broken WebGPU captures never pass silently
- `tools/bench/src/pr-gallery/render-card.ts`:
  - `renderPrGalleryMarkdown(summary: PrGallerySummary): string` — compact GitHub PR Markdown table & collapsible details card (strictly escaping Markdown/HTML metacharacters and validating image URLs)
  - `renderPrGalleryHtml(summary: PrGallerySummary): string` — standalone offline-viewable HTML side-by-side comparison page (Baseline | Candidate | Heatmap Diff per view, safe HTML escaping, zero external CDN dependencies)
- `tools/bench/src/pr-gallery/cli.ts`, `index.ts`, and `pr-gallery.test.ts`:
  - CLI entrypoint (`node tools/bench/src/pr-gallery/cli.ts --candidate-url <url> [--baseline-dir <dir> | --baseline-url <url>] --out <dir> [--hardware] [--views bare-desktop,mobile-portrait]`)

## Steps

1. Read `tools/bench/visual/png.ts`, `tools/bench/visual/runner.ts`, and `tools/bench/visual/report.ts` to reuse existing PNG decoding, pixel-diff, and uniform-frame detection cleanly without duplicating utilities.
2. Write unit tests first in `tools/bench/src/pr-gallery/pr-gallery.test.ts` covering:
   - Exact 4 canonical view definitions (`1440×900` bare `/`, `50 km` arch, `390×844` mobile, dusk/night) and view filtering (`--views`).
   - `compareGalleryImages`: identical PNGs -> `diffRatio = 0`, `passed = true`; mutated region -> accurate `diffRatio` and non-empty `diffPng`; all-black / uniform-color candidate PNG -> `uniformFrameRejected = true`, `passed = false`; dimension mismatch handled cleanly without crashing.
   - `renderPrGalleryMarkdown` and `renderPrGalleryHtml`: deterministic output, proper HTML/Markdown escaping against injected strings in labels/URLs, and graceful handling when baseline is absent (first-time capture mode).
   - CLI argument parsing validation (rejecting non-http(s) URLs, path traversal in `--out`, invalid threshold/max-diff bounds).
3. Implement `views.ts`, `diff.ts`, `render-card.ts`, `cli.ts`, and `index.ts` under `tools/bench/src/pr-gallery/`.
4. Run `pnpm --filter @arcward/tool-bench test` and `pnpm check --strict`; verify generated HTML/Markdown output on synthetic fixture PNGs and log the result in `docs/log/YYYY-MM-DD-infra-visual-pr-diff-gallery.md`.

## Definition of done

- All 4 canonical PR gallery views (`1440×900` bare `/`, `50 km` arch, `390×844` mobile portrait, dusk/night) are defined with deterministic viewports and addresses.
- Diff computation rejects solid/black compositor frames and outputs accurate diff ratios, heatmap PNGs, standalone HTML gallery, and compact GitHub PR Markdown card.
- `tools/bench/src/pr-gallery/pr-gallery.test.ts` and `pnpm check --strict` pass (pure Node tests run in `< 3 s` without requiring Chromium).
- Sample Markdown card output and test verification logged in `docs/log/`.

## Out of scope

- Running GPU captures inside GitHub Actions Linux CI (visual captures run on real GPU / local hardware or preview URLs).
- Modifying `tools/bench/visual/baselines/` or `tools/bench/src/ledger/` (`infra-bench-commit-ledger-and-phone-upload`).
- Auto-posting GitHub PR comments (CLI writes Markdown file / stdout so agents or workflows can post cleanly).
