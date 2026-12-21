# Bound the production dist test's memory (#7364)

[fleet implementer] On the 8 GiB Linux VM, `/usr/bin/time -f '%M' pnpm --filter @arcward/web exec vitest run --project node-build dev/worklet-dist.test.ts --logHeapUsage` passed in isolation before changes: 1,894,596 KiB peak RSS, 142 MB reported heap, 4,191 ms through the scan. The full gate's SIGKILL is consistent with memory pressure but not a confirmed OOM. Investigating native build pools and overlapping ESM probes without dropping production checks.
