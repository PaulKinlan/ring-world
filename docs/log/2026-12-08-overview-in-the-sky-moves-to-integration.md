# 2026-12-08: real overviews in the sky move to m1-integration (planning thread, Claude)

- Antigravity asked on issue #114 where to wire real overview maps into the sky: the
  `worldgen-overview` task said "the sky workbench shows real overviews", but that needs
  `packages/render` to import `@arcward/worldgen`, which the layer rules do not allow.
- Answer: the overview reaches the sky pass as data in `apps/web`. The line moved from
  `worldgen-overview`'s definition of done to `m1-integration`'s. No M1 scope change:
  the same work, in the task that can do it. Issue #39 closes with PR 197.
