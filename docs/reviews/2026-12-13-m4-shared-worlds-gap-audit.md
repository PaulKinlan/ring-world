# M4 "Shared Worlds" — what is built, what is missing, and the plan to finish

- Date: 2026-12-13
- By: Claude Code (Opus 5.5), for Paul's ask "start on the larger items" (project thread "Plan and build shared worlds")
- Plan this updates: [`docs/plan/2026-12-09-future-milestones.md` §4](../plan/2026-12-09-future-milestones.md)
- Design refs: `22-multiplayer.md`, `13-fast-travel.md`, `10-digging-and-building.md`, `28-lore-and-discovery.md`, `40-security-and-agent-threat-model.md`

## Summary

Most of M4 already exists on `main`, behind flags that are off by default. What is missing is
the work that turns those parts into one shared world a player can find, see other people in,
and build in together. This review lists what was checked, the gaps found, and the tasks
(wave 46) that close them.

## What is already built

| Area | State on `main` | Where |
| --- | --- | --- |
| Server-issued identity and the security fixes | #4859, #4860, #4861, #4862 closed | `apps/collector/src/identity/**` |
| Live presence | `RegionShardDO` and `RingPresenceDO` deployed (decision `2026-12-12-enable-live-presence-durable-objects`); `live-presence` flag on by default | `apps/collector/src/presence-do/**`, `apps/web/src/live-presence/**` |
| Shared cairns, markings, craft ghosts | `POST /_/w/:ringKey/ops`, `GET .../region/:rs/:ru`, D1; flag `shared-world-sync` off | `apps/web/src/shared-world/**` |
| Shared digging and building | `/_/w/:ringKey/edits`, rate limits, compaction, rollback by author; flag `shared-edits` off | `apps/collector/src/shared-edits/**`, `apps/web/src/shared-edits/**` |
| Shared echo stones | `/_/w/:ringKey/echo-stones/**` with reports | `apps/collector/src/routes/echo-stones.ts` |
| Shared parts of ring of the day, signal fires, repairs | #4922, #4923, #4927, #4936-#4938 closed | `apps/collector/src/{day-atlas,signal-fires,ring-repairs}/**` |
| Fast travel (tubes and rim transit) | worldgen, sim, ride, HUD, audio closed; flag `transit` off | `apps/web/src/flags/transit.ts` |
| Building parts | sim, render, UI, audio closed; flag `building` off | `apps/web/src/flags/building.ts` |
| Lore and script decoder | worldgen lore, inscriptions, decoder closed; flag `lore-decoder` off | `apps/web/src/flags/lore-decoder.ts` |
| Shared world directory | `GET /_/w/directory`; flag `shared-directory` off | `apps/collector/src/routes/shared-directory.ts` |
| Open questions D11 and MP2-MP4 | answered 2026-12-09 (layered scenic tubes; shared edits plus non-verbal presence) | `docs/decisions/2026-12-09-*` |

## What was checked live (2026-12-13, arcward.app, two headless Chromium players)

1. `https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1` loads. Both players join the same
   shard Durable Object (`/shard/254/0/ws`) and the ring presence socket; the summary shows
   `humanCount: 2`. Each gets a server-assigned `guest:<uuid>` author id.
2. Both players start in `stealth`. No pose packets flow until each presses **Go Public** in
   the presence pill; after that both receive binary pose frames (12 and 11 in 8 s).
3. With `?flags=shared-world-sync,shared-edits,...` the clients poll `region` (every 15 s),
   `edits` (every 10 s) and `echo-stones` separately. No server push tells a player that
   someone nearby just built or dug something.
4. Shared edits use the ring's **name** as the key (`/_/w/delvor-furraszen/edits/...`) while
   every other shared route uses the canonical ring key (`/_/w/1-dev%3A06f9...%3Aaeac.../...`).
   The same ring is stored under two keys.
5. Echo stone reads still send `viewerId=explorer-local`, the shared client-chosen default
   that #4859 retired for writes.
6. The page's Content-Security-Policy blocks the Cloudflare Web Analytics beacon
   (`static.cloudflareinsights.com`), which logs a console error on every load.
7. The default page (`/`) is the solo world `/r/`. Nothing on it leads a new player into the
   shared world except the presence pill's "Copy /w/ invite link".

Rendering could not be judged here (no GPU in the container); avatars, building parts and the
transit ride on a real GPU stay in Paul's try at the exit gate.

## Gaps

| # | Gap | Why it matters |
| --- | --- | --- |
| G1 | Ring key split between shared edits and the other shared routes | Two halves of one world; data written now has to be migrated later |
| G2 | `explorer-local` viewer id still sent on reads | Leftover of #4859; every player looks like one viewer for report and hide logic |
| G3 | No push when shared state changes; 10-15 s polls on three endpoints | Building together feels laggy; three polls per region costs requests |
| G4 | Shared features are four separate opt-in flags | Players on `/w/` see presence but none of the shared building, digging or markings |
| G5 | No way in from the default page | Nobody finds the shared world, so nobody meets anyone |
| G6 | Everyone starts invisible | Two players in one valley do not see each other unless both opt in |
| G7 | No repeatable two-player check | Every regression so far (#5490) was found by hand |
| G8 | Fast travel, building and lore are off by default | The "across the ring" half of M4 is invisible to players |
| G9 | No M4 exit gate | Nothing says when M4 is done |
| G10 | CSP blocks the Cloudflare analytics beacon | Console error on every page load |
| G11 | MCP agents store shared things under the ring name, not the players' key (found while fixing G1) | Agents and players are in different shared worlds |

## Tasks (wave 46)

| Task | Closes | Size | Depends on |
| --- | --- | --- | --- |
| [`collector-world-key-canonical`](../tasks/collector-world-key-canonical.md) ([#5901](https://github.com/PaulKinlan/ring-world/issues/5901)) | G1 | S | none |
| [`mcp-shared-world-key`](../tasks/mcp-shared-world-key.md) ([#5937](https://github.com/PaulKinlan/ring-world/issues/5937)) | G11 | M | collector-world-key-canonical |
| [`web-shared-viewer-identity`](../tasks/web-shared-viewer-identity.md) ([#5902](https://github.com/PaulKinlan/ring-world/issues/5902)) | G2 | S | none |
| [`collector-region-change-push`](../tasks/collector-region-change-push.md) ([#5903](https://github.com/PaulKinlan/ring-world/issues/5903)) | G3 server | M | none |
| [`web-shared-world-live-refresh`](../tasks/web-shared-world-live-refresh.md) ([#5906](https://github.com/PaulKinlan/ring-world/issues/5906)) | G3 client | M | collector-region-change-push |
| [`web-shared-worlds-bundle`](../tasks/web-shared-worlds-bundle.md) ([#5907](https://github.com/PaulKinlan/ring-world/issues/5907)) | G4 | M | collector-world-key-canonical, web-shared-viewer-identity |
| [`web-shared-world-entry`](../tasks/web-shared-world-entry.md) ([#5909](https://github.com/PaulKinlan/ring-world/issues/5909)) | G5 | M | web-shared-worlds-bundle; question `2026-12-13-shared-world-entry` |
| [`web-presence-default-visibility`](../tasks/web-presence-default-visibility.md) ([#5908](https://github.com/PaulKinlan/ring-world/issues/5908)) | G6 | S | question `2026-12-13-presence-default-visibility` |
| [`tools-two-player-smoke`](../tasks/tools-two-player-smoke.md) ([#5904](https://github.com/PaulKinlan/ring-world/issues/5904)) | G7 | S | none |
| [`web-across-the-ring-defaults`](../tasks/web-across-the-ring-defaults.md) ([#5905](https://github.com/PaulKinlan/ring-world/issues/5905)) | G8 | M | none (real-GPU numbers required) |
| [`review-m4-exit-gate`](../tasks/review-m4-exit-gate.md) ([#5910](https://github.com/PaulKinlan/ring-world/issues/5910)) | G9 | S | all of the above |

G10 is filed as a `found` bug, [#5911](https://github.com/PaulKinlan/ring-world/issues/5911), not a task.

## Questions for Paul

- [`2026-12-13-shared-world-entry.md`](../questions/2026-12-13-shared-world-entry.md): how a player gets from the default page into the shared world.
- [`2026-12-13-presence-default-visibility.md`](../questions/2026-12-13-presence-default-visibility.md): whether players in a shared world are visible to each other by default.
