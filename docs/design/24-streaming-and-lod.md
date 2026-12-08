# 24. Streaming and level of detail

Status: **proposal for Paul to edit.** Choices SL1 and SL2 are open.

04 says how each layer is drawn. This section says what is loaded when, how detail
follows the player at every speed from walking to the far end of a tube ride, and
what is cached. Nothing here is downloaded: the world is generated (05), so
"streaming" means generating, meshing and uploading, plus fetching edits for a
ring's shared world (22).

## The speed problem

| Travel | Speed | Ground covered per second | What must be ready |
| --- | --- | --- | --- |
| Walking | 1.4 to 5 m/s | a few metres | Full near detail within a few km, generated well ahead |
| Gliding | 10 to 25 m/s | tens of metres | Near detail ahead and below; far terrain matters more from height |
| Aircraft (later) | up to 300 m/s | hundreds of metres | Far terrain and mid detail; near detail only on landing |
| Tube ride (13) | 10 to 1,000 km/s | up to a sector every 10 s | Nothing near. Sky and far layers along the path, plus the destination |
| Address jump | instant | any | The destination, fast |

A single scheme cannot cover all of this, so detail is planned by **travel mode**.

## Walking and gliding: the normal case

- **Quadtree tiles** (04) at every level, chosen by screen-space error: a tile splits
  when its error on screen is more than about one pixel at the current quality.
- **Look ahead.** The request queue is ordered by priority = how much the tile would
  improve the picture, raised for tiles in the direction of travel and in view,
  lowered for tiles behind. At glider speed, the look-ahead distance grows with speed.
- **Never wait.** A missing tile is drawn from its parent, so detail can lag but
  holes never appear. Transitions blend over a few frames (no popping).
- **Cancellation.** Requests that are no longer wanted (the player turned round) are
  dropped before a worker starts them, and their results are discarded if they finish.
- **Separate queues** for terrain height, near-field volume meshing (10), life
  placement (12) and props, each with a share of the worldgen pool, so a forest can
  never starve the ground beneath it.
- **Life and props** thin out with distance by a density curve, not by tiles popping
  in, and are drawn as impostors beyond a few hundred metres.

## Tube rides and other fast travel

Ground-level detail cannot be built at 1,000 km/s, and it does not need to be:

- **Underground**, nothing outside is seen.
- **The compressed ride** (13) shows the land from high above at speed: only the sky
  layer and the coarsest far-terrain tiles are needed, and those are cheap enough to
  generate along the path in real time.
- **The destination is known when the trip starts.** Its near detail is generated
  during the ride. The ride's length (seconds) is the loading screen, and it is part
  of the show. A ride is never shorter than the time the destination needs on the
  slowest supported hardware.
- **Rim transit** views the ring from hundreds of km up, so it uses far layers only.

## Address jumps (links, explore-mode travel)

- The **sky layer is ready in the first frame**: it needs no tiles. A new player sees
  the arch and the star while the ground is still generating (31).
- Ground arrives coarse first, then refines, aiming at: usable view in 2 seconds and
  full detail in 5 (the "first view in under 5 seconds" target in 04 and 08).
- In a ring's shared world, edits for the destination region are fetched in parallel with
  generation.

## Caches

| Tier | Holds | Evicted |
| --- | --- | --- |
| GPU | Tiles and meshes in view or about to be | Least recently drawn, within a memory ceiling per quality level |
| Worker memory | Generated tile data not on the GPU | Least recently used, size-limited |
| Disk (OPFS) | Generated tiles, keyed by generator version, ring seed and tile address | Size-limited; safe forever because generation is deterministic (07) |
| Server (shared worlds only) | Edit ops and snapshots (22) | Never |

The disk cache makes a second visit fast and is a big win on laptops. Because a tile
key includes the generator version, an update can never show stale terrain.

## Budgets and measurement

- Uploads to the GPU are capped per frame (in the 3 ms render-preparation budget, 08).
- `obs` records, per tile: time queued, time to generate, time to visible. The
  headline metric is **time from need to visible**, by travel mode.
- Benchmark scenes (08) include a walk, a glide, a tube ride and a cold address jump.

## Open choices

**SL1. Disk cache.** (a) **On, size-limited, clearable in settings.** *Recommended.*
(b) Off: simpler, but slower return visits.

**SL2. Fast travel loading.** (a) **The ride hides loading, and is never shorter than
the load.** *Recommended.* (b) Instant cut with a short fade, accepting coarse
terrain for a moment on arrival.
