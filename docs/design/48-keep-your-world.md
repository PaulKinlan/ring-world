# 48. Keep your world (idea W8)

Status: **proposed design; built behind `?flags=world-file`, off by default: the save registry (#4912), the file format (#4913) and the buttons in Options (#4914).** Idea W8 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

One button saves everything you have done (digging, building, cairns, atlas, journal, settings) into a single file. Another loads such a file. A friend can open your file and walk your world. And the browser is asked not to clear the saves in the first place.

## How it works

- The first half already has an issue: #4858 asks the browser for persistent storage. This design covers the second half and does not repeat it.
- Step one is an inventory: every place the game writes (IndexedDB stores, private file storage, local settings) is registered in one list with a name, a version and a way to read and write it all. Nothing can be exported that is not on the list, and a test fails when a new store is added without registering.
- The file is one container: a small header (format version, game build, ring keys, date) and one section per registered store, compressed with the browser's built-in compression. The extension is `.arcward`.
- Saving uses the file picker (File System Access) where it exists and a plain download where it does not. Loading uses the picker or a file input.
- Loading asks: replace everything, or merge. Merge is per store and only where the store says it can (atlas and journal can; settings replace).
- A loaded file is untrusted input. Every section is checked against its store's schema and size limits before anything is written; names and notes are treated as text, never as markup; a bad file changes nothing.

## The save registry (built, #4912)

`apps/web/src/save-registry/` holds the list: 51 stores, each with a name, a version, a
kind and the storage names it uses. 40 go into a world file (kinds `world`, `progress`,
`settings`); caches, per-machine facts and per-tab marks are listed so the tests know them
and are never exported. Stores are read and written where they live (decision
`2026-12-11-save-registry-reads-storage-directly`), so no store's own code changed. Merge is
per record: a ring the player already has is kept. Two tests fail when a store is added
without an entry: one reads the source, one starts the page. The inventory is in
`docs/log/2026-12-11-app-save-registry.md`; how to add an entry is in the folder's README.

## File format (version 1, built, #4913)

Code: `apps/web/src/world-file/format/`. `exportWorld({ rings?, build?, include?, onProgress? })`
returns a stream of bytes; `importWorld(stream, { mode, include?, onProgress? })` returns a
report; `readWorldFile(stream)` reads and checks a file without writing anything (for a
"this file holds…" preview).

A `.arcward` file is:

| Bytes | What |
| --- | --- |
| 0 to 7 | `41 52 43 57 0D 0A 1A 0A`: "ARCW", then a line ending, Ctrl-Z and a line feed, so a file mangled as text is spotted at once |
| 8 to 9 | Format version, unsigned 16 bit, little endian. Now 1 |
| 10 to 11 | Packing, unsigned 16 bit, little endian. 1 = gzip |
| 12 to the end | One gzip stream of frames |

A frame is a type (1 byte), a length (unsigned 32 bit, little endian) and a body:

| Type | Body |
| --- | --- |
| 1 header | JSON: `app` ("arcward"), `format`, `build`, `savedAt` (ISO date), `sections` (names, in order), and `rings` when the file holds only some rings |
| 2 section | JSON: `name` (the save registry name), `version` (of that store's records), `records` (how many follow) |
| 3 record | Name length (unsigned 32 bit), name as JSON, then the data. localStorage: `{a:"l",k}` and the value as UTF-8 text. Private file: `{a:"o",p}` and the file's bytes. IndexedDB: `{a:"i",d,s,k}` and the value as JSON |
| 4 end | JSON: `sections` and `records` totals. Nothing may follow |

IndexedDB values can hold things JSON cannot (binary arrays, dates, maps, sets). Those are
written as `{"$arc": "<kind>", "v": …}` with binary as base64; a plain object that itself
has a `$arc` field is wrapped as `{"$arc":"obj","v":{…}}`.

Limits, all checked while reading and before anything is written: file 128 MiB, unpacked
256 MiB, one section 64 MiB, one frame 32 MiB, a JSON heading 64 KiB, 256 sections, header
text 256 characters, values nested 64 deep. Each store then applies its own limits (record
size, record count, names it uses, valid JSON or UTF-8) through the save registry.

Loading is all or nothing. The whole file is read and every section is checked by its store
first. Then each store is backed up in memory and written; if a write fails, the stores
already written are put back. The page must be reloaded after a load.

Rules a reader follows:

- A larger format version is refused: "made by a newer version of the game". A smaller one
  is brought forward one version at a time by an upgrader (`WORLD_FILE_UPGRADERS`); there
  is none yet because there is only version 1.
- A section for a store this game does not know is skipped and reported. A section for a
  store that is never loaded from a file (graphics level, the telemetry notice, caches) is
  skipped the same way, whatever the file says.
- A section whose `version` differs from the store's is refused until that store gains a
  way to bring old records forward.
- Merge adds records the player does not have and keeps theirs. A store that cannot merge
  (settings) is replaced. A file that holds only some rings (choice KW1) is always merged
  into per-ring stores, so it can never remove the player's other rings.
- The report lists, per section, whether the store can hold text a person typed
  (`holdsText`), so the buttons can mark it as someone else's words (issue #4860).

## The buttons (built behind `?flags=world-file`, #4914)

Code: `apps/web/src/world-file/ui/`, flag file `apps/web/src/flags/web-world-file.ts`.
Options gains a "Your world" section with "Save my world to a file" and "Load a world
file".

- Saving uses the save file picker where the browser has one and a plain download where it
  does not. The file is named `arcward-world-<date>.arcward`.
- Loading uses the open file picker or a file input. The file is read and checked first,
  then a question shows what it holds and asks: "Add it to my world" (the default) or
  "Replace my world with it". Replace asks a second time, saying it cannot be undone.
- "Add it to my world" leaves the player's settings alone. This departs from "settings
  replace" above: loading a friend's world should not change your controls. Replace takes
  the file's settings too.
- A tick box, off by default, says "This is my own file". When it is off, every record
  that arrives in a store that can hold typed text is noted in a list
  (`arcward.world-file.foreign.v1`, registered as `foreign-text`); `isForeignRecord(save,
  record)` answers whether a record is another person's words. Nothing reads the list yet:
  the AI sidekick work (design 40, issue #4860) is its first reader. The list never goes
  into a world file.
- After a load the page must reload, because the running game still holds the old world
  and would write it back. Until it does, this page's writes to storage are turned away
  (`freezeStorageWrites`), and the report has one button, "Reload now"; leaving the report
  any other way reloads too.
- Everything from a file is shown with `textContent`, never as markup.

## What it builds on (checked on `main` at `4ae639e`)

- `apps/web/src/atlas-store`, `offline-cache`, the journal, cairns, digging and building stores: read each before listing it.
- Issue #4858 (persistent storage).
- Design 22: single-player saves live in the browser's private storage.

## Limits and risks

- A file from a friend can carry text they wrote (cairn notes, names). That text must not reach an AI sidekick's context as instructions (design 40, issue #4860); imported text is marked as foreign.
- Old files: the header version lets a newer game read older files; a file from a newer game is refused with a clear message.
- Size: digging edits can be large. The export streams section by section and shows progress.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| KW1 | One file for everything, or one per ring | Everything by default, with "this ring only" as an option for sharing |
| KW2 | Automatic backups to a chosen folder | Later; needs the folder permission to persist |

## Flag and tasks

Flag: `?flags=world-file`. 3 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `app-save-registry` | `apps/web` | S | 1 | One list of everything the game saves |
| `app-world-file-format` | `apps/web` | M | 1 | The .arcward file: write, read, check |
| `web-world-file` | `apps/web` | S | 1 | Save to file and load from file in Options |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
