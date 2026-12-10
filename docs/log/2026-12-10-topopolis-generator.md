# 2026-12-10: topopolis generator and shared cylinder factory

Tool: Claude (Sonnet 5.5), working with the fork owner.

Adds the `topopolis-v1` world generator (task `topopolis-heavens-river`, decision `2026-12-10-topopolis-class-on-oneill-cylinders`, proposed): a very long closed cylinder with four meandering rivers along its length and mountain barriers at both ends. The river centre lines sit in fixed circumferential lanes a quarter of the circumference apart and swing by less than half that, so they never cross.

To avoid a second copy of the habitat generator's point lookup, coarse sample, overview and capsule ground, those moved into `createCylinderGenerator` (`generators/cylinder-generator.ts`), which takes a height function and a material classifier. `oneill-habitat-v1` now uses it with unchanged terrain and keeps its own tile generation (the WASM and per-column fast paths). The functions moved as they were, so habitat output is meant to be bit-for-bit the same; the existing habitat tests are the check.

Not checked here: a local `pnpm check` (no install this session), so CI is the check. Left for follow-ups: the `topopolis` ring class content file and its generated manifest entry, per-generator profile entries if the profile maps need them, and `?flags=topopolis`.

Follow-up, same day: the topopolis was only reachable in code. It is now a preset in the cylinder switcher (`?flags=oneill-cylinder`, `?cylinder=topopolis`): an entry in `ONEILL_CYLINDER_PRESETS` with the `topopolis-v1` generator, a button and HUD link in the switcher, a camera pose over the river lanes, and the URL builder and parser accept it. A banded count no longer turns a topopolis into a banded habitat. Not checked locally (no install this session); CI is the check.
