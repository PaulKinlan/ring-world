# Docs drift pass: Dec 26 weekly (Dec 19→26 merge wave) — 2026-12-26

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `528e84ca6..af37fbc64`
(147 commits; themes: sidekick sim-worker/QuickJS wave, Fabric protocol `/_fabric` new,
quality governor/resolution, phone/mobile, ring-of-light default-on). Worktree had been
pruned again; recreated detached at origin/main. Last pass PR #7315 merged `528e84ca6`.

## Method

Deterministic scan of 567 living docs: 1 broken markdown link, 77 missing cited paths
(all historical closed tasks #5443/#5447, planned-new design 78 webgl2 waves 61–64, or
design 73 Tier-3 RFC). One read-only scout verified Fabric/sidekick/governor against code.
Every fix re-verified against code before editing.

## What I did (pass PR, issue #7583)

Five plainly-factual corrections:

1. `docs/design/81-come-back-tomorrow.md:3` — broken link `52-signal-fires.md` → real
   `52-signal-fires-on-the-arch.md`.
2. `docs/ops/fabric.md:12` — `/_fabric/source/live` "Every published file and its SHA-256"
   → text files only; binaries go to `assets` (URL) or bundles, not hashed in `files`
   (`apps/collector/scripts/fabric-source.mjs:83-96`).
3. `docs/ops/fabric.md:26-27` — added the `NO_BINARIES` exclusion (`docs/`, `demos/`,
   `tools/`; `fabric-source.mjs:21,92-96`) and that web-build binaries are referenced by
   `assets` URL rather than stored.
4. `docs/ops/fabric.md:27-28` — log line "starting `published`" → actual
   `build-for-deploy: published …` (`build-for-deploy.mjs:419-422`).
5. `docs/design/77-sidekick-building.md:60-61` — "Today it has 5 kinds; task … grows it to
   about 20" → 20 kinds, task `content-building-parts-expansion` (#7188) CLOSED/landed
   (`packages/sim/src/building/types.ts:11-32`).

## Found issue filed (Paul's marker, not picked)

- #7582 — design 39 status "draft for Paul to edit … nothing here is built yet" and
  ":349-350 building parts not yet written" are stale: the sidekick stack is built
  (sim sidekick-worker/sidekick-build/sidekick-terraform, capabilities/build, web
  sidekick/boot, collector sidekick-do/build-brain) and building parts are design 77.
  The status line is explicitly Paul's draft marker → reported, not edited.

## What I checked / verified clean

- Quality governor/resolution area: NO DRIFT (scout verified design 34:179-205 vs
  four-tier-quality, core/quality.ts, render dynres/hifi-hooks — p40/1.5x, 2x skip,
  5-window trial, 7-day hint, caps, sandbox limits, WebGL2 DPR all match).
- mcp.md #7310 fix landed correctly (20 headless / 7 resources / 27 generators vs code).
- ring-of-light default-on documented (README:291, design 82, decision 2026-12-24).
- All last-week found issues CLOSED (#7303/#7304/#7305/#7308/#7309/#7310).
- `pnpm check` on the committed tree (docs-only → repo checks; fresh worktree needed
  `pnpm install --frozen-lockfile` first). Recorded on the PR.

## Left unfinished / deliberately not changed

- design 39 status: Paul's draft-for-edit marker (#7582).
- design 78 webgl2 cited files: planned-new (waves 61–64 ready, not built) — not drift.
- Historical closed-task specs (#5443 turbo, #5447 six-pillar) cite deleted files — history, not edited.
