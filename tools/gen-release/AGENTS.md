# @arcward/tool-gen-release

Golden links and the world generator release (design 07 "Keeping links working",
decision 0008). The procedure is `docs/ops/generator-release.md`.

- **Layer:** 8. Depends on `@arcward/address`, `core`, `light`, `ringspec`, `rng`, `worldgen`.
- **Task:** `launch-generator-freeze-prep` (#5900).
- **Fixtures:** `packages/address/src/golden/links-<gen>.json`, one per generator version.
  This package records them and checks the ring, place and worldgen half; the address
  package checks the parse, canonical link and sector half of the same file.

## Commands

```
pnpm gen-release status
pnpm gen-release snapshot             # re-record links-<gen>.json while GEN_VERSION ends in -dev
pnpm gen-release release 1 --dry-run  # on a throwaway branch only; see the ops doc
pnpm gen-release checklist 1
```

`pnpm golden:update gen-release` runs `snapshot` too.

## Test in under 30 seconds

```
pnpm test gen-release
```

The golden test records about 240 links over about 60 rings (about 5 s).

## Do not touch

Files outside this folder, except through the task that owns them. A released fixture
(`status: "frozen"`) is never edited, by hand or by script.
