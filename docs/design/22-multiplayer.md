# 22. Multiplayer: authority, sync, persistence and moderation

Status: **proposal for Paul to edit.** MP1 and MP5 are decided; MP2 to MP4 are open. Multiplayer is a
later phase; this section exists so earlier work does not block it.

The foundations are already in place: the sim is shaped like a server (05 rule 2),
the world is a seed plus changes (rule 3), generation is deterministic (rule 4), and
the transport is one interface (14). This section adds who decides what, how changes
travel and are kept, how many people share a place, and how shared worlds stay pleasant.

## One shared world per ring

Decided by Paul (decision `2026-12-08-one-public-world-per-ring`): each ring has **one
canonical shared world** that everyone joins. There are no separate owner-created
worlds.

| | The untouched ring | The ring's shared world |
| --- | --- | --- |
| What | The ring exactly as generated | The same ring plus everything players changed |
| Changes | None are kept | Every dig, build and placed item, by everyone |
| Who is there | You alone | Everyone on that ring |
| Server | None (single player) | Region servers (below) |
| Address | `/r/<ring>/...` (07) | `/w/<ring>/...`, same sector and position (MP5) |

- **Every ring name is a shared world**, because any name is a valid ring (07). Cost
  only follows use: a ring nobody has visited has no stored data and no running server.
- **Single-player saves stay private.** Playing offline keeps a local save (below);
  it is never merged into the shared world.
- **Links keep working** (0008): `/r/` stays the untouched generated ring, so a link
  always shows the same place, whatever players later build there. The shared world is at `/w/<ring>/...`,
  and the game offers a one-click switch between the two at the same spot.

## Who decides: authority

- **The region server is the authority** for everything in its region: terrain edits,
  placed parts, creatures that matter to gameplay, item pickups.
- **Each client predicts its own player** and the server corrects it. The controller in
  21 is the same code on both sides.
- **Generation is never sent.** Both sides generate the same terrain from the seed
  (bit-for-bit, 05), so the server only sends what changed.
- **Cosmetic things are local:** debris, dust, most ambient creatures far from anyone,
  weather visuals (23 makes weather a function of time, so it agrees anyway).

## Regions

A ring is split into a fixed grid of **regions** (proposed 2 km square, aligned with the
chunk grid). Each active region is one Durable Object (05, decision 0006). A region with
nobody in it is not running and costs only its stored data.

- A player connects to the region they stand in and keeps read-only subscriptions to
  neighbours within view (up to 3 more), so edits just over a boundary appear.
- Walking over a boundary hands the player to the next region. The client keeps both
  connections briefly so there is no hitch.
- Fast travel (13) is a hand-over to a distant region, not a walk through the ones between.

Checked 2026-12-08 against Cloudflare's limits page: each Durable Object runs
single-threaded with a soft limit around 1,000 requests a second, and a SQLite-backed
object can store up to 10 GB on the paid plan. Both are far above what one 2 km region
needs. The WebSocket hibernation API lets quiet connections cost almost nothing.

## How edits travel

1. The client sends a **command** ("dig sphere r=1.5 m here with this tool").
2. The region server checks it (reach, permissions, tool, rate) and applies it.
3. It assigns a sequence number and broadcasts the resulting **edit op** to everyone
   subscribed to that region.
4. Clients apply ops in sequence order on top of generation. The client that sent the
   command shows the result at once and reconciles when the op arrives; if the server
   refused, it rolls back.

Edit ops are deterministic and small, which keeps bandwidth low and lets a joining
client rebuild any chunk from "generation + ops". Conflicts are settled by server order.

## Persistence

- Each region server keeps an **op log** per chunk in its SQLite storage, plus a
  periodic **compacted snapshot** per chunk (the volume or part list after all ops), so
  joining does not replay years of history.
- Snapshots older than a set age go to R2, and the region keeps a pointer.
- Every op records **who made it and when**. That is what makes moderation and rollback
  possible (below), and it is the reason ops are never squashed away completely.
- Single player saves the same format to the browser's private storage (OPFS). A
  single-player save stays private and is never merged into a shared world.

## How many players in one place

Players will be sparse: a single great ring has millions of Earths of land. The hard
case is a crowd at one landmark. Proposal:

- Soft cap of **32 players per region** (MP3), with interest management: you receive full
  updates for the nearest 16 and reduced updates for the rest.
- Above the cap, new arrivals still see the place and its edits, but other players
  beyond the cap appear as low-rate ghosts. No separate instances, so the world stays one world.
- The cap is a number in config, to be set by measurement.

## Accounts

Joining a ring's shared world needs a stable identity, so multiplayer brings accounts. Sign-in
uses a redirect flow, because the page's cross-origin isolation blocks pop-up sign-in
(14). Single player and `/r/` links never need an account.

## Moderation of shared worlds

With one public world per ring there is no world owner to share the work: **we are the
moderators of every shared world**. That shapes the defaults. The aim is that one
person cannot spoil a place for everyone, and that what one person writes is not
pushed in front of others without a check.

### Names in links

Any text is a valid ring name (07), so anyone can make a link like `/r/<something
offensive>`, and with one world per ring, that name is also a shared world. The name
cannot be prevented; what matters is where it is *shown to other people*:

- **Generated names** (from "New world", the universe map and sector names) are
  checked against a block list when generated, and a blocked name is regenerated.
  This is deterministic, so it does not break links.
- **Typed names** display normally to people who open the link. They never appear in
  any public list, gallery, preview card or search without passing a filter, and a
  reported name can be hidden from all of those.
- **Link previews** use the generated thumbnail and the ring class, and show a typed
  name only if it passes the filter.

### Player-written text

Player names, discovery names (20, C2), signs and blueprint names:

- Filtered on submit; reportable; hidden for the reporter at once and for everyone
  after review.
- Recommended: **no free text chat at first** (MP2). Pings, emotes and a fixed phrase
  wheel cover most of what explorers need, and remove most of the moderation load.

### Griefing and offensive builds

- **Claims:** a player can protect an area around what they build; only players they
  list can edit inside it. Claim size is limited, and claims lapse if unvisited for a
  long time.
- **Protected places:** the surroundings of generated landmarks, transit stations and
  link landing points cannot be claimed or heavily edited, so the places people share
  stay recognisable.
- **Rollback by player:** every op records its author, so moderators can undo
  everything one player did, in one action, everywhere.
- **Rate and size limits** on edits, raised as a player earns trust.
- **Reports** go to us; repeated reports hide content for others before review.
- **Visibility:** players can hide another player's builds for themselves at once.

## Expedition traces: meeting without being online together (#5986)

An explorer can leave a short route for others to find later: up to six of their own cairns
in walking order, ending at a viewpoint or objective.

- **Deliberate publishing.** The author previews exactly what others will see (the world, the
  destination, the marker count, the length, and that it lasts 30 days) and confirms. Nothing
  is uploaded automatically: no movement history, notes, bookmarks or free text.
- **Canonical references.** A trace stores cairn ids, not copies of them. Positions and
  visibility come from the shared world's cairn records on every read, so moderating a cairn
  reaches every trace that uses it.
- **Read as a snapshot.** Each read returns a full, bounded snapshot of one region (at most 24
  traces). Removal, hiding, expiry and cairn moderation therefore replace any cached copy.
- **No presence.** A trace says that someone left it, and when, never that anyone is online. The
  author id is never sent to readers.
- **Following is local.** Following a trace is a local, dismissible experience with no map
  clutter.
- **Moderation.** As for echo stones: hidden for the reporter at once and for everyone at three
  reporters. Authors can remove their own traces, and a moderator's rollback of an author removes
  that author's traces too. Admin-queue support is #6059.

The routes are `POST|GET|DELETE /_/w/:ring/traces…` (see the collector's
`src/routes/shared-traces.ts`). The prototype sits behind `?flags=shared-traces` on `/w/` worlds
only.

## What earlier work must keep true

- Gameplay terrain generation is bit-for-bit identical on every machine (CPU, not GPU).
- All changes go through commands and ops, never direct writes (05 rule 3).
- `core`, `worldgen` and `sim` use only standard web APIs, so they run in a Durable Object.
- Every op carries an author field from the first version of the format, even in single
  player (author "local").

## Open choices

**MP1. Shape of shared worlds: decided.** One public world per ring (decision
`2026-12-08-one-public-world-per-ring`).

**MP2. Communication.** (a) **Pings, emotes and phrases only at first.**
*Recommended.* (b) Text chat with filtering. (c) Voice chat.

**MP3. Players per region.** Recommended a soft cap of 32 with ghosts above it, tuned by measurement.

**MP4. Who can host.** (a) **Only our Cloudflare servers.** *Recommended:* one
code path, moderation possible. (b) Also peer-to-peer sessions between friends (WebRTC).

**MP5. How is a ring's shared world addressed: decided.** `/r/` stays the untouched
ring; the shared world sits beside it at `/w/<ring>/...` with the same sector and
position (decision `2026-12-08-shared-world-address`).
