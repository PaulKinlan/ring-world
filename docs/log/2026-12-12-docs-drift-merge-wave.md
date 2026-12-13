# Docs drift pass: 2026-12-12 merge wave — 2026-12-12

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `94ee790d..bbc66f09e`
(19 commits, 16 PRs excluding this lane's own #5354/#5358/#5360, which the merger landed
19:25–19:26). Three read-only scanners gathered candidates; every fix below was re-verified
against commit objects and code before editing. Main advanced to `338ab0a06` (#5325) during
the pass; the fix branch is based on it.

## What I did

Seven plainly-factual corrections, one docs-only PR (issue #5408), each citing its commit:

1. `docs/ops/mcp.md:116` — `preview_world_generator` launchUrl example now shows the
   capped-world params the code emits (`ends=caps&cylinder=<preset>`, `bands=N` when
   `bands >= 2`; `apps/collector/src/mcp/profile.ts:336-346`). b5e1fdbb9 (#5371).
2. `docs/design/38-chrome-capabilities.md:47` — Bundle A no longer lists `Permissions-Policy`
   as wholly deferred: `compute-pressure=(self)` ships (`apps/collector/src/headers.ts:64`).
   433ceae3a (#5369). Rest of Bundle A stays held.
3. `docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md:27` — "~61%–67%" → "~46%–61%",
   recomputed from its own post-#4722 table (into-the-ground 3.846/6.267=61.4%, coastal
   3.455/6.083=56.8%, great-bare 2.266/4.965=45.6%); 67% was the pre-#4722 v6 figure. f7c758e39 (#5385).
4. same:43 — `2.471 + 0.343` is `2.814` (not 2.801); over the v6 frame `7.949` that is `35.4%`
   (not 38.3%). f7c758e39.
5. same:318-319 — "Design 64 Perf Dashboard / `tools/bench/src/auto-research/`" marked planned,
   not landed (design 64 unwritten; `docs/design/65-...:7` says it lands with #5374 Phase 1;
   the directory does not exist). f7c758e39.
6. `docs/design/61-ring-time.md` "As built" — added the same-seed class-swap re-anchor bullet
   (`isSameRingForClock`, `packages/sim/src/clock/clock.ts:137`). 4ccaac6bf (#5366).
7. `tools/check/AGENTS.md` — new "Check slots" note (2 slots / CI 1, 10-min wait, 15-min lease,
   `ARCWARD_CHECK_SLOTS`/`CONCURRENCY`/`SLOT_DIR`; `src/check-slots.ts`). d59090cc6 (#5393).

## What I checked

- Every number recomputed from the doc's own cited table/log; slot/worker constants read from
  `check-slots.ts` and `vitest.config.ts`; `cylinder=` consumption confirmed in `oneill-cylinder/boot.ts`.
- `pnpm check` on the committed tree (recorded on the PR).

## Design questions filed, not picked (owners decide)

- #5404 — Serene Bare flag target: accepted decision says 42, inventory + plan say 41.
- #5405 — quiet-wonder plan lists `minimal-default-hud` as "accepted by Paul"; record is proposed (ui-craft).
- #5406 — quiet-wonder plan vs task query radius (4.5 km vs 2,400 m), `habitat-lights` inhabitation
  rationale vs `wire.test.ts:210`, and plan location/milestone conventions.
- #5407 — design 65 reuses "Layer 0/1/2" for client tiers (collides with dependency layers) and
  gives transport a third home (design 05 `net` / 14 `core/transport` / 65 `@arcward/transport`
  vs real `packages/transport/src/port.ts`).
- #5459 — `docs/ops/mcp.md:173` `arcward_navigate_habitat` row claims a URL-returning, confirm-gated
  generator switcher; the tool (`apps/web/src/webmcp/tools.ts:889`) is an immediate teleport with no
  URL/confirm/gen. Reviewer (deepseek-flash) caught this on PR #5429; I REVERTED my :173 edit (restored
  original text) so the PR does not propagate a newly-specific false claim, and filed #5459 for the MCP owner.

## Left unfinished / deliberately not changed

- `docs/design/36` address-override list is correct as-is: `cylinder` is a feature param consumed
  by `oneill-cylinder/boot.ts`, not an `@arcward/address` override (the parser does not read it).
- Root `AGENTS.md` "Running the check" could mention slots, but root AGENTS.md is planning-agent
  territory; noted here and in the PR body instead of editing.
- `packages/core/AGENTS.md` bounded Vitest fork pool note (3 local / 2 CI, `ARCWARD_NODE_WORKERS`;
  `vitest.config.ts`, bbc66f09e #5395) was DROPPED from this PR: editing any `packages/core` file
  cascades `--affected` to every core dependent's typecheck/lint/test/build, which the reaper
  killed at 6.5 GB (limit 4 GB). Deferred to the core owner via a `found` issue; recorded here so
  it is not lost.
- #5342's client overflow policy is documented in its log; design 22 makes no false claim — gap only, not edited.
- #5365/#5373/#5329/#5364/#5367/#5368: no drift (scanners verified against code).
