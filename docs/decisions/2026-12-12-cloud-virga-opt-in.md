# Opt cloud-virga out of default High-quality scenery flags

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul, 2026-12-12, in live playtest review (#5223); supersedes `cloud-virga` default inclusion from `2026-12-11-scenery-extras-on.md`

## Context

In live play at night and high altitude (`h = 3.1 km`), `cloud-virga` (`packages/render/src/cloud-virga/cloud-virga.wgsl`) rendered blocky, bright rectangular shafts hanging in dark night air because it ran on default High-quality scenery (`SCENERY_DEFAULT_FLAGS`) and had an `0.18` minimum ambient floor plus a `0.32` shader brightness floor at `skyLight = 0`.

## Decision

Remove `cloud-virga` from `SCENERY_DEFAULT_FLAGS` so it is opt-in via `?flags=cloud-virga`, while dimming its night ambient/brightness response cleanly and softening curtain edge profiles. Not chosen: deleting `cloud-virga` altogether, or keeping rectangular virga curtains on by default.

## Consequences

- `apps/web/src/skeleton/scenery-defaults.ts` and `README.md` (`flags:doc`) mark `cloud-virga` opt-in rather than default-on.
- Existing tests checking `SCENERY_DEFAULT_FLAGS` continue to hold dynamically; `apps/web/src/skeleton/wire.test.ts` pins `'cloud-virga'` as excluded from default scenery.
