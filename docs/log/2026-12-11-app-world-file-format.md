# 2026-12-11: app-world-file-format (#4913, idea W8 "Keep your world")

Claude Code (Fable 5.2), thread "Build the save registry". Task file
`docs/tasks/app-world-file-format.md`, design `docs/design/48-keep-your-world.md`. PR 4975.

## What was built

`apps/web/src/world-file/format/`:

- `exportWorld(options)`: a `ReadableStream` of the file's bytes, produced store by store
  from the save registry and compressed with `CompressionStream('gzip')`. `rings` limits it
  to some rings, `include` leaves stores out, `onProgress` reports each section.
- `importWorld(stream, { mode })`: reads everything, has every store check its section,
  then writes; returns an `ImportReport`. `readWorldFile(stream)` does the reading and
  layout checks only.
- `WorldFileError` with a `code` (`not-a-world-file`, `newer-version`, `damaged`,
  `too-large`, `invalid`, `write-failed`, `cannot-export`) and a message written for players.
- The format description is the new "File format" section of design 48 (version 1).

Library only: nothing in the page imports it yet. The flag and the buttons are #4914.

## Checks

Node (`format.test.ts`, 22 tests) over a fake localStorage:

- Round trip equals the original; device facts are not in the file and are not loaded from
  one even when a file names them.
- Refused with storage untouched: not a world file; cut short at 40 different lengths;
  extra bytes after the end; newer format version and newer section version; oversized
  frame, oversized record, oversized section, a 300 MiB run of zeros packed small; 15 ways
  of breaking the layout; 5 ways of breaking a store's own rules (a key the store does not
  use, markup where JSON belongs, a duplicate, a path that climbs out of its folder, a good
  section followed by a bad one).
- Older format version: there is only version 1, so the test reads today's file with a
  reader told that 2 is current and given an upgrader for 1, which is the path old files
  will take. With no upgrader the file is refused.
- A write that fails half-way (quota error on the second store) puts the first store back.
- Fuzz, seeded: 300 files with 1 to 3 random bit flips are each either refused with
  storage untouched or load exactly the original content (more than 250 must be refused);
  300 files with a bit flipped under the gzip checksum (so the parser and the store checks
  see it) never throw anything but `WorldFileError`, never change storage when refused,
  and leave every store valid when loaded.

Chromium (`format.browser.test.ts`, 3 tests) against real IndexedDB (records with binary
arrays and a date), real private files and real localStorage, in stores of the test's own:
round trip through a `Blob` stream, damaged files change nothing, merge keeps the player's
ring.

## Measurements

Budget: export of an hour-long save in under 5 seconds on the laptop reference. Not
measured on the reference laptop (this session has none) and there is no hour-long save to
measure (see the registry log). Measured instead, in Node 22 in the cloud container, by the
`speed` test: 4.5 MiB of saves in 20 rings became a 2.1 MiB file; export 166 ms, import
78 ms. The worst case the registry allows for one ring is about 19 MiB, so the budget has
wide room. The test prints the numbers and fails only at ten times the budget.

## Decisions made here (in the design section, no separate record)

- In a merge, a store that cannot merge (settings) is replaced, as design 48 says. The
  caller can leave settings out with `include`; whether loading someone else's file should
  touch settings at all is for the buttons (#4914).
- A file limited to some rings is always merged into per-ring stores, even when the player
  chose "replace", so sharing one ring can never wipe the others.
- Unknown sections are skipped and reported instead of refusing the file, so a store that
  is retired later does not make old files unreadable.
- A section whose version differs from the store's is refused. No store has a second
  version yet; when one does it needs an upgrader, and that is the place to add it.

## Learned

- gzip's own checksum catches nearly every flipped bit, so fuzzing the file alone barely
  exercises the parser. The second fuzz test flips bits under the checksum.
- `DecompressionStream` rejects trailing bytes after the gzip stream, and a truncated one,
  with a `TypeError`; both become `damaged`.
- Browser test files share one profile: the browser test uses stores of its own with
  `-test-` in the name and never touches the game's real stores.

## Left unfinished

- The 5 second budget on the laptop reference with a real hour-long save.
- Next: `web-world-file` (#4914).
