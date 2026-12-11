# Topopolis through generator lineage

Tool: Claude (claude-sonnet-5-5), 2026-12-11.

Registered `topopolis-v1` under `oneill-habitat-v1` in `GENERATOR_PARENTS` and exported the lineage helpers from `@arcward/worldgen`. The copied topopolis entries in the worldgen, web and collector per-generator maps that were identical to the habitat entry are removed and resolved through the helpers. Entries that differ only in display strings are deltas over the habitat entry via `inheritEntry`, so a change to the habitat flows to topopolis.

Left alone: `apps/web/src/mcp-connect/model.ts`, which is a zero-import module and would otherwise import worldgen. Single-string label maps are unchanged, since one differing string has nothing to inherit.

Exported id lists now list `topopolis-v1` after the root generators, because `lineageKeys` appends derived ids. Nothing depends on the order.
