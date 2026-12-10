# 2026-12-10: habitat row in the ring picker

Tool: Claude (Sonnet 5.5), working with the fork owner.

On a plain load the only way to enter a closed cylinder (Island Three, Rama, Topopolis) was `?flags=oneill-cylinder`, which also boots into Rama, so the ring picker's Class list (the five ring classes) showed no sign of them. The Ring panel now has a Habitat row beside Class: Open ring, Island Three, Island Three (Banded), Rama and Topopolis, switching the live world with no flag.

How it is wired: `UiApi.habitats` (choices, `current()`, `select(id)`) is optional, so the panel shows the row only when the host supplies it; `apps/web/src/oneill-cylinder/ui-bridge.ts` supplies it. The cylinder controller is loaded on first use, headless (no pill), starting in the open ring, so boot pays nothing and a plain page is unchanged. A small registry (`registry.ts`) lets the `?flags=oneill-cylinder` pill and the picker share one controller and stay in step. The choice names are kept in the light bridge module and a test keeps them equal to `ONEILL_CYLINDER_PRESETS`.

Not checked here: a local `pnpm check` (no install this session); fork CI is the check, and the row needs a WebGPU browser to see.
