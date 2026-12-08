# 2026-12-08 — Harden `setup-webgpu` `apt-get` timeouts and retries (`#606`)

Tool / model: Antigravity (`gemini-4-neon`), swarm worker `waterfalls`.
Issue: `#606` (`ci(setup-webgpu): apt-get can stall indefinitely beyond 7 min on transient mirror hang`)
Branch: `antigravity/fix-606-setup-webgpu-apt-timeout`
Scope: `.github/actions/setup-webgpu/action.yml` and `docs/log/2026-12-08-fix-606-setup-webgpu-apt-timeout.md`.

## Root cause

In `.github/actions/setup-webgpu/action.yml`, `apt-get update` and `apt-get install` previously passed only `-o Acquire::http::Timeout=15 -o Acquire::Retries=3`:

1. HTTPS mirrors (or HTTP -> HTTPS redirects) were not bounded by `Acquire::https::Timeout=15`.
2. Neither `apt-get update` nor `apt-get install` had a wall-clock `timeout`, so a stalled TLS/DNS/trickle connection or mirror hang could wedge the step indefinitely (>7 min 30 s observed on run `48129945316` attempt 2).
3. Transient mirror errors had no retry loop or `--fix-missing` recovery.

## Fix

Updated `.github/actions/setup-webgpu/action.yml`:

- Added shared `APT_OPTS` including `-o Acquire::https::Timeout=15`, `-o Acquire::http::Timeout=15`, `-o Acquire::ForceIPv4=true`, `-o Acquire::Retries=3`, `-o Acquire::Languages=none`, and `-o DPkg::Lock::Timeout=30`.
- Wrapped `apt-get update` and `apt-get install` (with `--fix-missing`) in `run_apt_with_retry`: up to 3 attempts, each strictly bounded by `timeout --kill-after=10 90` (SIGTERM at 90 s, SIGKILL at 100 s), with `dpkg --configure -a` recovery before retrying a killed `install` and a 5 s backoff.
- Added a fast `dpkg-query` pre-check (`install ok installed`) so runners that already have `mesa-vulkan-drivers` skip `apt-get` cleanly.

## Checks

- Validated YAML syntax and `bash -n` syntax of the embedded `run` script locally.
- Verified `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- Verified live execution of the updated `.github/actions/setup-webgpu/action.yml` on GitHub Actions `PR checks/check` (also busts the Turbo cache key via `hashFiles('.github/actions/setup-webgpu/action.yml')`).
