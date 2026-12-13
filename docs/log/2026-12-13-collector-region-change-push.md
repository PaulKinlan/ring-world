# Region change push (#5903)

[fleet gh-5903 GPT-6.3 Astra] Using the wave 46 spec in #5913. Plan: exercise real
Worker sockets first, then add best-effort post-commit invalidations to the existing
region shards. Hold the shared-edits route change until #5901 lands.
