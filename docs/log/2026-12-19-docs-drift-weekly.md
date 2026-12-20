# Docs drift pass: Dec 19 weekly (Dec 12→19 merge wave) — 2026-12-19

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `18f7965b8..e0820799c`
(4114 commits: 1317 feat / 1018 fix / 664 perf / 159 docs / 105 test; includes the lean
zero-dep build refactor that removed turbo for a native DAG runner). Worktree had been
pruned again; recreated detached at origin/main. Branch based on `d4f01be74` (main advanced
during the pass; #7307 already fixed the AGENTS Turbo line, closing #7303).

## Method

Deterministic scan of 543 living docs (design/ops/tasks/plan + README/AGENTS): 0 broken
markdown links; 162 missing cited paths, mostly `YYYY-MM-DD` placeholders, `dist/` build
artifacts and planned-new files. Two read-only scouts verified mcp.md tool tables and
README commands against current code. Every fix below re-verified against code before editing.

## What I did (pass PR, issue #7311)

Five plainly-factual standalone corrections:

1. `docs/design/09-parallel-development.md:24` — log-naming example cited
   `docs/log/2026-12-08-terrain-lod.md`, which never existed in git history; pointed to the
   real `2026-12-14-fix-6278-terrain-lod-popin.md`.
2. `docs/tasks/walking-skeleton.md:45` — cited `skeleton.browser.test.ts`, split by
   `6a0078a90` (#4616) into `skeleton-{copy,defaults,shared}.browser.test.ts` + helpers.
3. `apps/web/src/save-registry/README.md:17` — "Nothing in the page imports this folder yet"
   is false: `skeleton/secondary-boot.ts:246,268` lazily imports `persistence-ui.ts` /
   `persistence.ts`. Corrected to lazy-import / off-initial-chunk.
4. `packages/input/README.md:52-54` — Actions list omitted `lookUp`, `lookDown`, `lookLeft`,
   `lookRight`, `togglePointerLock`, `holdReleasePointer` (`bindings.ts:22-27`); appended.
5. `packages/input/README.md:82-85` — "Not here yet: Touch, the remapping UI" — both exist
   (`integration/touch-api.ts`, `options-drawer/bindings-editor.ts`, `input/rebind.ts`);
   removed from the not-here-yet list, kept gamepad settings UI / per-pad glyphs.

## Found issues filed (owners decide; not picked)

- #7303 — AGENTS.md "Turbo's cache" line stale (turbo removed). **Already CLOSED by #7307**
  ("Credit the native DAG cache in check instructions") — another lane picked it up.
- #7304 — design 73 spec paths renamed when built (`cache-cleanup`→`cache-prune`,
  `dag-runner`→`dag/runner`, `dag-cache`→`dag/cache`); infra/lean owner.
- #7305 — design 38 anchor-positioning bullet cites `launcher-dock.ts` pruned in #6324
  (`a45ab5809`); no anchor code remains; Paul's roadmap decision.
- #7308 — README milestone table M4 "Next"/M2 "Closing" vs M4 exit-gate review + commits; planner.
- #7309 — player-journeys README copy-mode command runs a test omitted from
  `vitest.copy.config.ts` include list (matches no test); owner decides README vs config.
- #7310 — mcp.md substantially drifted from the MCP registry: 17→20 headless tools, 16→21
  webmcp, 5→7 resources, 18+→27 generators, 8 missing tool rows, render_topo_card <1ms→<5ms,
  collector `dev` command, set_locomotion modes; MCP owner (size-M, coherent reconciliation).

## What I checked

- Each number/name/command re-verified against code (bindings.ts, secondary-boot.ts,
  touch-api.ts, bindings-editor.ts, rebind.ts, #4616 split, git history for the design-09 log).
- `pnpm check` on the committed tree, bounded (`ARCWARD_CHECK_CONCURRENCY=1`,
  `VITEST_MAX_WORKERS=1`) because the save-registry/input README edits mark web/input/ui
  affected. Recorded on the PR.

## Left unfinished / deliberately not changed

- mcp.md registry reconciliation (#7310) needs counts + 8 accurate tool rows + resources
  together — MCP owner, not a partial docs-lane edit.
- Root AGENTS.md, design 38/73 roadmaps/specs, README milestone status: restricted/owner
  territory, filed as issues.
- Package README edits trigger Node-test cascades (web/ui/input); gated bounded per the
  speed doctrine and this session's reaper history (core cascade killed at 6.5 GB, #5425).
