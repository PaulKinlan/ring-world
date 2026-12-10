# Log: Record 13 Accepted Decisions from Paul (All 12 Open Questions + Flags-to-Core)

- Date: 2026-12-09
- Agent: `[antigravity hydrogen-l-tf-high]` coordinator

## What was done
Recorded 13 `accepted` decision records in `docs/decisions/` and marked all 12 previously open question files in `docs/questions/` as `answered`:
1. `2026-12-09-graduate-flags-to-core-with-options.md` — Paul's directive to graduate mature `?flags=...` features into core with easy in-game selectable options.
2. `2026-12-09-default-on-audio-soundscape.md` — Default-on procedural audio after first user gesture + HUD mute/captions toggle.
3. `2026-12-09-copilot-3m-verifier-fallback.md` — 3-minute Copilot review fallback when CI `check` + independent `@verifier` pass.
4. `2026-12-09-look-physically-based-with-grade.md` — Physically based look with a named filmic grade.
5. `2026-12-09-box-art-view-first-light.md` — First light headline box-art view.
6. `2026-12-09-personal-ship-swept-delta-cruiser.md` — Swept Delta Cruiser personal ship silhouette.
7. `2026-12-09-m3-living-ring-before-m4.md` — M3 Living Ring first, then M4 Shared Worlds.
8. `2026-12-09-multiplayer-v1-shared-edits-nonverbal.md` — `/w/` v1 = persistent shared edits + non-verbal live presence (~16/region).
9. `2026-12-09-survival-opt-in-with-lore.md` — Explore default + opt-in gentle Survival + generated/authored Lore.
10. `2026-12-09-fast-travel-layered-scenic-tubes.md` — Layered under-floor tubes + 5–10 s compressed scenic ride.
11. `2026-12-09-dev-flow-auto-discovery-and-barrels.md` — Worker bridge glob auto-discovery + barrel export generation (`#1494–#1496`).
12. `2026-12-09-crash-replay-dev-preview-only.md` — Dev/preview-only `<= 3.5 KB` crash replay input traces.
13. `2026-12-09-analytics-engine-no-token-for-now.md` — Keep `/admin/api/frames` dormant without a token secret for now.

## Verification
- `node --experimental-strip-types tools/check/src/cli.ts` (`17/17` PASS)
- Strict docs-only diff (`docs/decisions/*`, `docs/questions/*`, `docs/log/*`), `0` code edits, `0` `#8544` IP additions.
