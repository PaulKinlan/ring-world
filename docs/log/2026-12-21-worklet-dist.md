# Bound the production dist test's memory (#7364)

[fleet implementer] On the 8 GiB Linux VM, `/usr/bin/time -f '%M' pnpm --filter @arcward/web exec vitest run --project node-build dev/worklet-dist.test.ts --logHeapUsage` passed in isolation before changes: 1,894,596 KiB peak RSS, 142 MB reported heap, 4,191 ms through the scan. The full gate's SIGKILL is consistent with memory pressure but not a confirmed OOM. Vitest already runs each build in a fresh fork, but that does not limit native pools inside the fork.

Set Rayon, Tokio and glibc arena limits at `node-build` fork startup only, following the isolated bench runner pattern. With two per pool the original test peaked at 1,696,412 KiB; with one, 1,535,912 KiB. Chose one for headroom. Also ran all five ESM probes serially to avoid overlapping child RSS while the build graph is resident. No production config, assertion or timeout changes.

The new config assertion failed before the fix and both config tests passed afterwards. Repeating the baseline command after both changes gave 1,482,912 KiB peak RSS (22% lower; maximum individual process, not summed tree RSS), 6,698 ms through scan against 18,000 ms unloaded budget. Still 35 worklets, 681 JS assets, 8 preloads and 57 boot closure chunks. This trades isolated speed for lower peak memory; it cannot guarantee against external memory pressure.
