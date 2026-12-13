# 2026-12-13 — M4 Shared Worlds: gap audit and wave 46 plan

- By: Claude Code (Opus 5.5), project thread "Plan and build shared worlds", for Paul's "start on the larger items".
- Read: `docs/plan/2026-12-09-future-milestones.md` §4, the 2026-12-09 M4 questions (both already answered), task files and issues for transit, building, lore, identity and the shared parts of G1/G2/G5 (all closed), `apps/collector/wrangler.jsonc` (DOs bound since 2026-12-12).
- Ran: two headless Chromium players against `https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1`, read-only (no writes to production). Logged WebSocket frames and `/_/w/` requests. Script kept out of the repo; `tools-two-player-smoke` turns it into a tool.
- Found: presence works (same shard, count 2, guest ids, pose frames after both press Go Public); shared edits keyed by ring name while other routes use the canonical key; 10-15 s polling on three endpoints, no push; `viewerId=explorer-local` on echo stone reads; stealth by default; CSP blocks the Cloudflare analytics beacon; no entry from `/` into `/w/`.
- Wrote: `docs/reviews/2026-12-13-m4-shared-worlds-gap-audit.md`, ten wave-46 task files, two questions (`2026-12-13-shared-world-entry`, `2026-12-13-presence-default-visibility`), a status note in the milestone plan.
