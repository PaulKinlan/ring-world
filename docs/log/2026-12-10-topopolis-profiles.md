# 2026-12-10: register topopolis-v1 in every per-generator map

Tool: Claude (Sonnet 5.5), working with the fork owner.

Tests across `@arcward/worldgen`, `@arcward/web` and the collector assert that every registered world generator has a curated entry in each per-generator map (caves, climate, ecology, fauna, features, life placement, tree of life, lore, overview, transit, volume, water, weather, and the web feature maps). Registering `topopolis-v1` without those entries failed those tests.

Each map now has a `topopolis-v1` entry that starts as a copy of the `oneill-habitat-v1` entry with the generator id and display name changed to Topopolis, since a topopolis is a closed cylinder with the habitat's ecology and climate; the curated fast-travel spots are likewise copied. These are starting values, not tuned content: topopolis-specific flavour (river-valley fauna, barrier-mountain spots) is a follow-up. The hard-coded "26" generator counts in the enumerating tests became 27.

Adding a generator takes an entry in about forty places because the same facts live in as many maps; a single descriptor per generator that carries all of these facets would remove that cost and is worth proposing upstream.

Not checked here: a local `pnpm check` (no install this session); fork CI is the check.
