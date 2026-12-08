# pnpm trace

Records a full Chrome trace of the game, from the moment the tab opens, into one file
that opens in [Perfetto](https://ui.perfetto.dev) and the DevTools Performance panel.
Use it when the page's own telemetry (`@arcward/obs`) cannot see the problem: the GPU
process, Dawn (Chrome's WebGPU engine), the compositor, V8 sampling and compiles, memory
dumps, and how all of Chrome's threads were scheduled.

```
pnpm dev                                          # in another terminal (task app-shell)
pnpm trace /r/amber-hollow/tavu-mirel/4821.3,-112.8
pnpm trace amber-hollow --preset gpu --seconds 20
pnpm trace --scene arch-flyover --headless        # bench scenes, once bench-harness lands
pnpm trace https://preview.example/r/x --chrome chrome-canary
```

Files go to `.logs/traces/` (git-ignored), named by time, address and preset. JSON is
gzipped; both tools read `.json.gz` directly.

## Presets

| Preset | Records | Size for 10 s |
| --- | --- | --- |
| `all` (default) | Everything below (detailed memory dumps every 2 s), plus screenshots (headed only), audio, input and style invalidation | Largest |
| `gpu` | GPU process, Dawn, command queues, ANGLE, shader compiles, compositor (`cc`, `viz`) | Large |
| `cpu` | High-resolution V8 sampling, compiles, GC, thread scheduling, IPC, workers | Large |
| `memory` | Detailed memory dumps every 2 s (V8 heaps, GPU memory, Blink partitions), GC | Medium |
| `startup` | Navigation, network, script compiles, GPU start-up | Small |
| `light` | Only what DevTools records itself | Smallest |

Every preset includes the DevTools categories, so every JSON trace opens fully in
DevTools. `--categories a,b,-c` adds or removes categories on top of a preset.

## Headed and headless

- **Headed (default)** opens a real Chrome window on the real GPU. This is the one that
  tells the truth about GPU time. On your machine, `--chrome chrome` (or `chrome-canary`)
  uses your installed Chrome instead of Playwright's Chromium, with a fresh profile.
- **Headless** (`--headless`) has no window and renders WebGPU on SwiftShader (the
  CPU). Use it for CI and agents: the structure of a frame, CPU timings, start-up and
  memory are real; GPU timings are not.

## Reading a WebGPU frame in Perfetto

1. Open ui.perfetto.dev and drop the file in. It is processed in your browser; nothing
   is uploaded.
2. Find the **Renderer** process for the page. Our own spans are on the main thread and
   on each **DedicatedWorker** thread as User Timing slices (`obs` writes them in dev).
3. Find the **GPU Process**. Dawn's side of WebGPU shows on its `CrGpuMain` thread
   (`gpu.dawn` and `gpu` categories); the client side shows on the thread that called
   WebGPU (the render worker in the game, `CrRendererMain` in the fixture). Compositing
   is on `VizCompositorThread`. Flow arrows (`toplevel.flow`) link related work.
4. Use Perfetto's SQL (Query tab) for numbers, for example the slowest slices:
   `select name, dur/1e6 as ms from slice order by dur desc limit 20`.

DevTools shows the same file with our User Timing tracks under "Arcward", but hides
most GPU-process detail; Perfetto is the better tool for anything below the page.

## Limits

- Tracing starts when the tab is created, not when Chrome itself starts. Browser
  process start-up is not ours to optimise.
- `--format proto` is smaller and is Perfetto's native format, but DevTools cannot open it.
- Category names change between Chrome versions. Unknown ones are ignored, so a renamed
  category silently records nothing; check a fresh trace if a track goes missing.
- The `all` preset can fill its 500 MB buffer on long runs; recording stops when full.
  Use a narrower preset or fewer seconds.
