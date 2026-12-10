# What should the first `/w/<ring>/...` Durable Objects multiplayer slice include (MP2–MP4)?

- Status: answered (see `docs/decisions/2026-12-09-multiplayer-v1-shared-edits-nonverbal.md`)
- Asked: 2026-12-09 by antigravity gemini-4-neon, for design 22-multiplayer.md and M4-B
- Blocks: M4-B region server contract (`contract-shared-world` and Durable Object schema)

## Context
Paul decided one canonical shared world per ring at `/w/<ring>/...` while keeping `/r/<ring>/...` untouched (`2026-12-08-one-public-world-per-ring`, `2026-12-08-shared-world-address`). Cloudflare Durable Objects with SQLite + WebSocket hibernation make 2 km² region servers cheap (`22-multiplayer.md`), but the social/communication surface (`MP2`, `MP3`) shapes moderation and bandwidth requirements.

## Options
a) **(Recommended) Shared persistent edits + lightweight non-verbal presence first (up to ~16 explorers/region, no free-text chat).** Syncs digging, building parts, cairns, markings, echo-stones, and live light/beacon presence across each 2 km² Durable Object; keeps moderation low-risk and pairs cleanly with existing closed-phrase social tools.
b) **Full real-time multiplayer from day one (visible craft/avatars + proximity text chat + ~32/region).** Richest immediate social interaction, but requires chat moderation, profanity filtering, mute/report UX, and higher state-sync complexity in the first slice.
c) **Asynchronous shared edits only (no live WebSocket presence — periodic sync of digs, builds, and signs).** Lowest server cost and simplest client, at the cost of never seeing another explorer live in the same valley.

## Recommendation
Option **(a)** — persistent shared edits plus non-verbal live presence (~16/region, closed-phrase/gesture communication). It delivers the magic of shared worlds and co-building without taking on free-text chat moderation in v1.
