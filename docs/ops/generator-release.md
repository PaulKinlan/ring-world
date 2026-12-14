# Releasing a world generator version

How a world link keeps opening the same place after launch (design
[07 "Keeping links working"](../design/07-world-addresses.md#keeping-links-working),
decision [0008](../decisions/0008-shareable-world-urls.md)). Task
`launch-generator-freeze-prep` (#5900) built the parts; launch day uses them.

Until launch, `GEN_VERSION` in `packages/core/src/ids.ts` is `1-dev` and links may break
(decision [2026-12-08-generator-version-dev](../decisions/2026-12-08-generator-version-dev.md)).

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Golden links | `packages/address/src/golden/links-<gen>.json` | About 240 links, one fixture per generator version. Each records the parse, canonical link, sector round trip, ring key (generator, seed and a hash of the whole built spec), the place it opens, the game time for `?t=`, and three worldgen samples there (height, dominant province, water). |
| Address check | `packages/address/src/golden/links.test.ts` | Every fixture's links still parse, format and decode their sector as recorded. |
| World check | `tools/gen-release/src/golden.test.ts` | The current generator reproduces its fixture exactly; every older released version reproduces its own through its frozen copy (`src/frozen.ts`). |
| Cases | `tools/gen-release/src/cases.ts` | Builds the links: every ring class (four rings each: start, last sector along, both rims, a middle sector with a time and a view), rings whose class comes from the name, O'Neill closed ends and window bands, every override, sector names at the edges of the word encoding, times of day around the wrap, and links as people paste them (full URLs, capitals, `/w/`, damaged parameters, flags, two links that must keep failing). |
| Release script | `pnpm gen-release` (`tools/gen-release/src/cli.ts`) | `status`, `snapshot`, `release <N> [--dry-run]`, `checklist <N>`. |

Both checks run in `pnpm check`: the address one when `packages/address` changes, the
world one when anything it depends on changes (`address`, `core`, `light`, `ringspec`,
`rng`, `worldgen`, and through them `content`, `noise`, `detmath`).

## Before launch: the fixture is a snapshot

While `GEN_VERSION` ends in `-dev`, a change to anything a golden link records fails the
check. If the change is intended:

```
pnpm gen-release snapshot     # or: pnpm golden:update gen-release
```

and say in the pull request why the world moved, as for every other golden file. A change
to `cases.ts` also needs a snapshot (a test checks that the fixture lists exactly the
current cases).

## Launch day

On its own branch, never on `main`:

```
pnpm gen-release release 1
```

This sets `GEN_VERSION = '1'`, records `links-1.json` with `"status": "frozen"`, deletes
`links-1-dev.json`, runs the golden test again, and prints the checklist of what is left
by hand. It first lists the files it will change. If recording or verification fails, it
puts every file back as it was. `--dry-run` does the same release and verification, then
puts every file back, so a rehearsal leaves the working tree untouched. The script refuses to run on `main`, refuses to release a version that already has
a fixture, refuses anything but `1-dev -> 1` or `N -> N+1`, and refuses to re-record a
frozen fixture.

The checklist it prints (from `release.ts`):

- Generation-affecting flags folded in or retired. `?flags=class-atmosphere` changes the
  spec today (`CLASS_ATMOSPHERE_FLAG` in `ringspec`); a link must not open a different
  world because a flag's default changed.
- Golden samples unchanged across the bump (only `ringKey`, which names the generator, may
  differ), as Paul decided ([decision](../decisions/2026-12-13-launch-keeps-todays-worlds.md)).
- `pnpm check --all` passes; golden files that store the version label itself are refreshed
  in the same pull request.
- A decision record that version 1 is released.
- The pull request labelled `contract` (it changes `packages/core`) and reviewed.
- After deploy: a handful of golden links opened on production and compared.

Once merged, nothing may change `links-1.json`. A pull request that makes the world check
fail under a released version is wrong, not the fixture.

## After launch: released generators stay loadable (accepted)

- Status: accepted by Paul on 2026-12-13: **a frozen copy per release**, option (a)
  ([decision](../decisions/2026-12-13-released-generators-frozen-copies.md)).

### Context

A released generator must keep producing the same world for as long as the game exists,
while dozens of agents keep improving terrain, water, life and caves every day. The link
already has a place for the version: `?gen=N`, which `parseAddress` reads today but
nothing acts on yet (`ringspec` always writes the current `GEN_VERSION` into the spec).

### Options

a) **Frozen copy per release (recommended).** When version N is succeeded, the release
   builds the pure generator code (`ringspec`, `worldgen`, `noise`, `rng`, `detmath`,
   `content` data) at the release commit into an immutable bundle served at
   `/gen/N/`, behind a small stable interface: spec from name and overrides, tiles,
   point samples (height, water, province), features. A link with `gen=N` (or a saved
   world recorded under N) loads that bundle in the worldgen worker; links without `gen`
   open the latest version. `src/frozen.ts` registers each frozen copy so the golden test
   runs every released fixture through it. Live code on `main` stays free to change.
   Costs: one build step per release, an adapter when `core`'s tile types change, and
   download size for old links only.

b) **Change only behind versions.** One codebase forever. After launch, any change that
   alters a generated value must be gated on the version (`if (gen >= 2)`), and the old
   path is kept. Every released fixture runs on live code. Costs: version branches spread
   through every generator module and stay forever; every agent touching worldgen has to
   reason about all past versions; a missed gate silently breaks old links (the golden
   test catches it only at the sampled links).

c) **Ask later.** Build nothing more now; decide before the first post-launch generator
   change.

### Consequences of (a)

- The app must add `gen=N` to links it makes while showing an older version, and keep
  omitting it for the latest (`formatAddress` already omits a missing `gen`).
- A follow-up task builds the frozen bundle and the worker routing; this one only
  registers the hook (`FROZEN_GENERATORS`) and tests it.
- Saved worlds and shared worlds record the generator version they were made with.

## What the dry run found (2026-12-13)

The release was run once on a throwaway local branch (`dry-run/gen-release-1`, deleted,
not pushed). Results are in `docs/log/2026-12-13-launch-generator-freeze-prep.md`. In short:

1. The first run failed: the development fixture was still present while the release
   fixture was being recorded. Fixed: a release records only the current fixture, then
   runs the whole golden test.
2. The second run passed: `links-1.json` frozen with 242 links, `links-1-dev.json`
   removed, `snapshot` refused, re-recording a frozen fixture refused.
3. **Bumping `1-dev` to `1` moves every world.** All 696 worldgen samples and 240 of 242
   ring keys changed; the places did not. `GEN_VERSION` is mixed into worldgen's seeds
   (`deriveSeed(spec.seed, 'worldgen', spec.gen)` in `ring-context.ts`, `water/network`,
   `caves`, `hull`, `life`, `models`). One ringspec and eleven worldgen golden files fail
   after the bump. So launch day is not yet "one line": either the launch pull request
   refreshes every golden file and every hand-picked ring (daily pool, reference views),
   or worldgen stops seeding from the version label. Paul chose to keep today's worlds
   ([decision](../decisions/2026-12-13-launch-keeps-todays-worlds.md)): worldgen stops seeding
   from the label; issue [#5923](https://github.com/PaulKinlan/ring-world/issues/5923).

## Second dry run (2026-12-14, after #5923 and #5971)

- `release 1 --dry-run`: listed the three files, recorded and verified `links-1.json`, then
  put all three back; `git status` was clean afterwards.
- A failing verification (a planted stale `links-0-dev.json`): the release stopped, put back
  `ids.ts` and `links-1-dev.json` and removed `links-1.json`; both files' checksums matched.
- With #5923 merged, the bump from `1-dev` to `1` changed **0 of 780** worldgen samples; only
  the 268 ring keys changed (they name the generator version). Launch day is now one line.

## How the golden links follow the game

- The place comes from `placeFromAddress` in `@arcward/ringspec` with `decodeSector`, the
  same call the app makes (#5924 moved it there).
- The ring is built with what the app derives from the link besides the address
  (`ringBuildFor` in `record.ts`): `?flags=class-atmosphere`, an explicit
  `?terrainVersion=2`, and a letter-first `?gen=<generator id>`. These rules live in
  `apps/web/src/app.ts` boot step 3, which a tool cannot import; a change there is not
  caught here until it is moved into a package.
- Every world generator is loaded before recording and has links of its own; the cylinder
  and topopolis presets carry `generator=` (#5971).
