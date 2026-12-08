# 2026-12-08 job-pool skip test race (#316)

Claude Code (Claude Opus 5.5), from Paul's Claude project.

- Cause: `tells the worker to skip a sent job that has not started` relied on timing. Job a
  spun for 80 ms and the test waited 20 ms on the main thread before cancelling b. When the
  main thread's timer fired late (busy machine, throttled test frame), the worker had already
  finished a and run b, so the pool counted `cancelled: 1` but `skipped: 0`.
- Fix (test only, no change to `JobPool` or `serveJobs`): the jobs test worker can now hold a
  job on a named gate (`SpinJob.gate`) until a `release` broadcast. The test submits a on a
  gate, submits b, cancels b, then releases a. All four messages go down one port in order,
  so the worker always sees the cancel while b is still queued. No timers.
- Checked: `job-pool.browser.test.ts` 7/7 three runs in a row in headless Chromium; `pnpm check`
  for transport passes. The web failure in the same `pnpm check` run is #343.
