# 2026-12-08: game systems design sections (Claude, Opus 5.5)

- Paul asked to add the remaining planning gaps to the plan. Wrote one section per
  topic, numbered 20 to 32 so they cannot collide with numbers other threads pick
  (13 is in use by the fast travel PR): core loop, movement and camera, multiplayer,
  weather and water, streaming and LOD, audio, input, survival, lore, leaving the
  ring, accessibility, onboarding, telemetry privacy.
- Core loop and movement were written first and sent to the task-breakdown thread.
- Each section ends with open choices and a recommendation. A summary is appended to
  `06-open-decisions.md`. No decision records yet: nothing has been decided.
- Checked on 2026-12-08: Cloudflare Durable Objects limits (single-threaded, soft limit
  about 1,000 requests a second, SQLite storage up to 10 GB per object on the paid
  plan). Not confirmed from a primary source: that the Gamepad API is unavailable in
  workers (26 assumes main-thread polling, which works either way).
- Things found while writing that other work should know:
  - The compressed ride in 13 ("day and night bands flick past") can flash faster than
    three times a second; 30 adds a renderer-enforced flash limit.
  - World addresses carry typed ring names, which can be personal; 32 proposes sending
    the seed instead of the name in telemetry.
  - Rim wall height is not set anywhere yet; 23 needs it well above the air.
- Not done: no decision records, no prototypes. Weather does not cover biome look or
  caves (owned by the foundation and concepts work); creature sounds defer to 12.
