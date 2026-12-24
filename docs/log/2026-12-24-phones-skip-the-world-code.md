# 2026-12-24: phones no longer download the desktop-only world code

Issue #7569. Signed `[claude]`.

- An emulated phone still fetched `world-features`, `world-worldgen` and the world boot barrel, which
  #6443 meant to keep off it. The test for #6443 follows static imports from the core chunks only, so
  it could not see lazy features that load on every page.
- Cause: small helpers shared the catch-all `lazy-shared` chunk with large optional features. Asking
  for one, such as the life density setting, brought the simulation, world generation and flight
  chunks with it. `craft-models` did the same through `world-features`.
- Fix: those helpers share one small chunk, `default-shared`. Pure geometry, clock text and position guards
  moved out of files that also use `@arcward/sim` or `@arcward/worldgen`, and are re-exported from
  the old places.
- Measured on production builds until loading settled, gzip of every script requested, emulated
  Pixel 7, `/r/amber-hollow?class=small`: 2,697 KB before, 2,132 KB after (21% less), with no world
  code. Desktop: 2,788 KB before, 2,781 KB after.
- To check again, list what the built game requests on an emulated phone. A chunk graph does not show
  which lazy features really load.
- Not measured: load time on a real phone.
