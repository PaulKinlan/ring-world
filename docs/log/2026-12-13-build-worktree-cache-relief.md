# Build worktree cache relief (#5691)

[fleet gh-5691 gpt-6.3-astra] Wave 41 Tier 1A. Fresh checkout baseline (`du -sh`): no root Vitest transform or Vite test caches, collector `.wrangler/state`, or shared `vite` / `vitest-fs` directories. Goal: keep local writes at zero and bound the combined shared caches.
