# Log: Optimize `gpu.micro-life` Metal 3 TBDR pass cost (`Refs #736`)

- **Author:** `[antigravity hydrogen-l-tf-xhigh]`
- **Date:** 2026-12-08
- **Issue:** `Refs #736` (Item 1: `gpu.micro-life`)
- **Scope:** `packages/render/src/micro-life/**`

## Goal

Eliminate or drastically reduce the extra `1.50 ms p50 / 2.82 ms p95` (hero) / `0.92 ms p50 / 1.13 ms p95` (laptop) Apple Metal 3 GPU cost incurred by `MicroLifePass` opening a full-resolution `rgba16float` (`loadOp: 'load'`, `storeOp: 'store'`) + `depth32float` (`depthReadOnly: true`) TBDR render pass.

## Investigation & Measurements

- Branch initialized from `origin/main` (`0bc0a29`).
- Awaiting sequential Mac GPU slot to record baseline Metal 3 timings (`tools/bench` 12-flag `ref-high-day` + isolated `MicroLifePass` breakdown) and isolate TBDR load/store vs depth-attachment vs fragment/vertex cost.
