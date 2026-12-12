# 2026-12-12 — `infra-visual-pr-diff-gallery` (#5453)

**Branch:** `antigravity/infra-5453-visual-pr-diff-gallery`  
**Issue:** `#5453` (`Refs #5421`)  
**Tool / Model:** `render-terrain` (`antigravity`, `hydrogen-l-tf-high`)

## Goal

Add a 4-view visual PR diff capture, comparison, and offline-viewable HTML/Markdown gallery generator under `tools/bench/src/pr-gallery/`:

1. `views.ts` — 4 canonical gallery views (`bare-desktop`, `arch-50km`, `mobile-portrait`, `dusk-night`) + view selection filter.
2. `diff.ts` — PNG decode/compare wrapper reusing `tools/bench/visual/png.ts` (`compareRgba`, `inspectUniformFrame`), rejecting uniform/solid frames, reporting `meanLumaDelta`, `maxChannelDelta`, `diffRatio`, and generating heatmap `diffPng`.
3. `render-card.ts` — Safe GitHub PR Markdown summary card + standalone offline HTML gallery (`Baseline | Candidate | Heatmap Diff` with graceful missing-baseline fallback).
4. `capture.ts` & `cli.ts` — Playwright capture helper & CLI entrypoint (`--base`, `--out`, `--baseline-dir`, `--views`, `--channel-threshold`, `--max-diff-ratio`, etc.) with strict URL/path/numeric validation.
5. `pr-gallery.test.ts` — Fast Node-only test suite (`0` Chromium required).

## Progress

- Claimed `#5453`, branched from `origin/main` (`59b7876ed`), started draft PR lock.
- Reading `tools/bench/visual/png.ts` & `apps/web/src/world.ts` URL conventions, then writing `pr-gallery.test.ts` first.
