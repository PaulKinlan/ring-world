# 22. Multiplayer: authority, sync, persistence and moderation

Status: **proposal for Paul to edit.** Choices MP1 to MP4 are open. Multiplayer is a
later phase; this section exists so earlier work does not block it.

The foundations are already in place: the sim is shaped like a server (05 rule 2),
the world is a seed plus changes (rule 3), generation is deterministic (rule 4), and
the transport is one interface (14). This section adds who decides what, how changes
travel and are kept, how many people share a place, and how shared worlds stay pleasant.

## Two kinds of world

| | `/r/<ring>` | `/w/<id>` |
| --- | --- | --- |
| What | The untouched generated ring | A ring plus everything players changed |
| Changes | None are kept | Every dig, build and placed item |
| Who is there | You, or friends you join with `?join=` | Everyone the world's owner allows |
| Server | None needed (single player) or a short-lived session | Region servers (below) |

A `/r/` link always shows the same place to everyone (07). A shared, persistent world
is always a `/w/` world, so nothing a player builds can ever appear under someone
else's `/r/` link.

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
- Single player saves the same format to the browser's private storage (OPFS), so a
  single-player save can be uploaded to become a `/w/` world.

## How many players in one place

Players will be sparse: a single great ring has millions of Earths of land. The hard
case is a crowd at one landmark. Proposal:

- Soft cap of **32 players per region** (MP3), with interest management: you receive full
  updates for the nearest 16 and reduced updates for the rest.
- Above the cap, new arrivals still see the place and its edits, but other players
  beyond the cap appear as low-rate ghosts. No separate instances, so the world stays one world.
- The cap is a number in config, to be set by measurement.

## Accounts

Joining a `/w/` world needs a stable identity, so multiplayer brings accounts. Sign-in
uses a redirect flow, because the page's cross-origin isolation blocks pop-up sign-in
(14). Single player and `/r/` links never need an account.

## Moderation of shared worlds

The public repo and shareable links make this a real problem from day one of
multiplayer. The approach is to keep player-written text and public visibility apart
unless someone takes responsibility.

### Names in links

Any text is a valid ring name (07), so anyone can make a link like `/r/<something
offensive>`. That cannot be prevented and does not need to be: the link holder typed
it. What matters is where it is *shown to other people*:

- **Generated names** (from "New world", the universe map and sector names) are
  checked against a block list when generated, and a blocked name is regenerated.
  This is deterministic, so it does not break links.
- **Typed names** display normally to the person who opened the link. They never
  appear in any public list, gallery, preview card or search without a check.
- **Link previews** (the card a chat app shows for a shared link) use the generated
  thumbnail and the ring class, and show a typed name only if it passes a filter.

### Player-written text

Player names, world names, discovery names (20, C2), signs and blueprint names:

- Filtered on submit; reportable; hidden for the reporter at once.
- Shown to others only in worlds where the owner allows it.
- Recommended: **no free text chat at first** (MP2). Pings, emotes and a fixed phrase
  wheel cover most of what explorers need, and remove most of the moderation load.

### Griefing and offensive builds

- **World roles:** owner, builders, visitors. Visitors cannot edit by default.
- **Claims:** builders can protect an area; only listed players can edit inside it.
- **Rollback by player:** because every op records its author, an owner can undo
  everything one player did, in one action.
- **Reports** go to the world owner first, and to us for public worlds.
- Public worlds listed in any shared directory need an owner who accepts these duties.

## What earlier work must keep true

- Gameplay terrain generation is bit-for-bit identical on every machine (CPU, not GPU).
- All changes go through commands and ops, never direct writes (05 rule 3).
- `core`, `worldgen` and `sim` use only standard web APIs, so they run in a Durable Object.
- Every op carries an author field from the first version of the format, even in single
  player (author "local").

## Open choices

**MP1. Shape of shared worlds.**
- (a) **Owner-created `/w/` worlds only**: friends and communities. *Recommended:*
  bounded moderation, cost follows use.
- (b) One canonical shared world per ring that everyone joins.
- (c) Both, the canonical one later.

**MP2. Communication.** (a) **Pings, emotes and phrases only at first.**
*Recommended.* (b) Text chat with filtering. (c) Voice chat.

**MP3. Players per region.** Recommended a soft cap of 32 with ghosts above it, tuned by measurement.

**MP4. Who can host.** (a) **Only our Cloudflare servers.** *Recommended:* one
code path, moderation possible. (b) Also peer-to-peer sessions between friends (WebRTC).
