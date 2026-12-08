---
id: sourcemaps
title: "Resolve stack traces in the collector"
milestone: M1
wave: 4
package: apps/collector
owns:
  - apps/collector/src/sourcemaps/**
  - apps/collector/src/router.ts
  - apps/collector/src/routes/obs.ts
  - apps/collector/migrations/2026-12-08-resolved-stack.sql
  - apps/collector/scripts/build-for-deploy.mjs
  - apps/collector/src/worker.test.ts
depends_on: [collector, deploy-pipeline]
critical_path: false
size: S
design: [08-performance-and-observability.md]
---

## Goal

Errors arrive with source file and line, without ever serving source maps to the public.

## Produces

Build emits source maps to a private location (R2 bucket or Worker-only asset path not
routed publicly); the collector resolves the top frames of each error on ingest and
stores both raw and resolved stacks; fingerprints use resolved frames.

## Definition of done

A deliberate error in a preview shows the TypeScript file and line in D1; source maps
return 404 from the public site.

## Out of scope

Crash dumps beyond what the Reporting API delivers.
