// GPU check for `render-vegetation-look` (docs/tasks/render-vegetation-look.md, #162).
// Captures standalone backlit vs opaque (`ref-into-the-star` composition), mixed-alien-palette,
// and wind-progression screenshots (t = 0.0 / 1.2 / 2.4 s) in Chromium WebGPU and reports GPU
// frame/timestamp metrics. Full integrated trees + groundcover budget check (laptop 1.3 ms,
// hero 2.2 ms) runs once #152 (`render-hifi-integration`), #84, #85, #154, and #156 land.
//
// Usage:
//   node tools/bench/gpu-checks/render-vegetation-look.ts
//   node tools/bench/gpu-checks/render-vegetation-look.ts --headless
//   node tools/bench/gpu-checks/render-vegetation-look.ts --out=docs/log/gpu/2026-12-08-render-vegetation-look
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const repoRoot = resolve(fileURLToPath(import.meta.url), '../../../..');
const renderRoot = resolve(repoRoot, 'packages/render');
const outDir = resolve(
  repoRoot,
  args.get('out') ?? 'docs/log/gpu/2026-12-08-render-vegetation-look',
);

const SHOTS = [
  { name: 'ref-into-the-star-backlit.png', viewMode: 0, palette: 0, wind: [6.5, 2.2, 0.85, 0.0] },
  { name: 'ref-into-the-star-opaque.png', viewMode: 1, palette: 0, wind: [6.5, 2.2, 0.85, 0.0] },
  { name: 'ref-into-the-star-split.png', viewMode: 2, palette: 0, wind: [6.5, 2.2, 0.85, 0.0] },
  { name: 'ref-into-the-star-alien.png', viewMode: 0, palette: 1, wind: [6.5, 2.2, 0.85, 0.6] },
  { name: 'wind-t0.png', viewMode: 0, palette: 0, wind: [8.5, 2.8, 0.95, 0.0] },
  { name: 'wind-t1.png', viewMode: 0, palette: 0, wind: [8.5, 2.8, 0.95, 1.2] },
  { name: 'wind-t2.png', viewMode: 0, palette: 0, wind: [8.5, 2.8, 0.95, 2.4] },
] as const;

const HTML = /* html */ `<!doctype html>
<html>
  <head><link rel="icon" href="data:,"></head>
  <body style="margin:0;background:#000;overflow:hidden">
    <canvas id="c" width="1280" height="720"></canvas>
    <script type="module">
      import {
        FRAME_UNIFORMS_BYTES,
        PREVIEW_PARAMS_BYTES,
        VEGETATION_PREVIEW_WGSL,
        writeFrameUniforms,
      } from '/src/vegetation-look/preview-shader.ts';

      window.__runVegCheck = async (shots, width, height, benchFrames) => {
        const canvas = document.getElementById('c');
        canvas.width = width;
        canvas.height = height;
        const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) throw new Error('No WebGPU adapter available');
        const hasTs = adapter.features.has('timestamp-query');
        const device = await adapter.requestDevice(hasTs ? { requiredFeatures: ['timestamp-query'] } : {});
        const info = adapter.info ?? {};
        const ctx = canvas.getContext('webgpu');
        const format = navigator.gpu.getPreferredCanvasFormat();
        ctx.configure({ device, format, alphaMode: 'opaque' });

        const module = device.createShaderModule({ code: VEGETATION_PREVIEW_WGSL });
        const comp = await module.getCompilationInfo();
        const errs = comp.messages.filter((m) => m.type === 'error');
        if (errs.length > 0) throw new Error(errs.map((e) => e.message).join('; '));

        const pipeline = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format }] },
          primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
        });
        const frameBuf = device.createBuffer({
          size: FRAME_UNIFORMS_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        const paramBuf = device.createBuffer({
          size: PREVIEW_PARAMS_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        const bg = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameBuf } },
            { binding: 1, resource: { buffer: paramBuf } },
          ],
        });

        const fCpu = new Float32Array(FRAME_UNIFORMS_BYTES / 4);
        const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
        const resolveBuf = hasTs ? device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
        const tsReadBuf = hasTs ? device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null;

        const drawFrame = (viewMode, palette, wind, measureTs) => {
          writeFrameUniforms({
            viewProj: ident,
            invViewProj: ident,
            originToCamera: [0, 0, 0, 2.2],
            ring: [50_000_000, 1_000_000, 200_000, 1],
            cameraRing: [0, 0, 2.2, 0],
            sunDir: [0.9848, 0.0, 0.1736, 1.0],
            sunColor: [2.4, 1.55, 0.82, 0.01],
            light: new Float32Array(16),
            viewport: [width, height, 1 / width, 1 / height],
            time: [wind[3], 0.268, 0, 1.0],
            wind,
          }, fCpu);
          device.queue.writeBuffer(frameBuf, 0, fCpu);
          device.queue.writeBuffer(paramBuf, 0, new Float32Array([viewMode, 0.5, width, height, 0, 0.09, palette, 0]));
          const enc = device.createCommandEncoder();
          const rpDesc = {
            colorAttachments: [{
              view: ctx.getCurrentTexture().createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            }],
          };
          if (measureTs && querySet) {
            rpDesc.timestampWrites = { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
          }
          const rp = enc.beginRenderPass(rpDesc);
          rp.setPipeline(pipeline);
          rp.setBindGroup(0, bg);
          rp.draw(3);
          rp.end();
          if (measureTs && querySet && resolveBuf && tsReadBuf) {
            enc.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
            enc.copyBufferToBuffer(resolveBuf, 0, tsReadBuf, 0, 16);
          }
          device.queue.submit([enc.finish()]);
        };

        const captured = [];
        for (const s of shots) {
          drawFrame(s.viewMode, s.palette, s.wind, false);
          // Read synchronously before yielding so the WebGPU drawing buffer has not been presented/cleared.
          const dataUrl = canvas.toDataURL('image/png');
          await device.queue.onSubmittedWorkDone();
          captured.push({ name: s.name, base64: dataUrl.slice('data:image/png;base64,'.length) });
        }

        // Warm up and collect standalone full-screen preview GPU pass timestamps.
        for (let i = 0; i < 10; i++) drawFrame(0, 0, [6.5, 2.2, 0.85, i * 0.016], false);
        await device.queue.onSubmittedWorkDone();
        const gpuMs = [];
        for (let i = 0; i < benchFrames; i++) {
          drawFrame(0, 0, [6.5, 2.2, 0.85, i * 0.016], hasTs);
          await device.queue.onSubmittedWorkDone();
          if (hasTs && tsReadBuf) {
            await tsReadBuf.mapAsync(GPUMapMode.READ);
            const vals = new BigUint64Array(tsReadBuf.getMappedRange().slice(0));
            tsReadBuf.unmap();
            if (vals[1] > vals[0]) gpuMs.push(Number(vals[1] - vals[0]) * 1e-6);
          }
        }
        gpuMs.sort((a, b) => a - b);
        const pct = (p) => gpuMs.length ? gpuMs[Math.min(gpuMs.length - 1, Math.floor(gpuMs.length * p))] : null;
        querySet?.destroy();
        resolveBuf?.destroy();
        tsReadBuf?.destroy();
        frameBuf.destroy();
        paramBuf.destroy();
        device.destroy();
        return {
          adapter: { vendor: info.vendor ?? '', architecture: info.architecture ?? '', description: info.description ?? '' },
          timestamps: hasTs,
          samples: gpuMs.length,
          p50Ms: pct(0.5),
          p95Ms: pct(0.95),
          captured,
        };
      };
    </script>
  </body>
</html>`;

const server = await createServer({
  root: renderRoot,
  configFile: false,
  logLevel: 'warn',
  plugins: [
    {
      name: 'veg-check-html',
      configureServer(srv) {
        srv.middlewares.use('/__veg_check.html', (_req, res) => {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(HTML);
        });
      },
    },
  ],
  server: { port: 0, host: '127.0.0.1' },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? 'http://127.0.0.1:5173/';

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(`${base}__veg_check.html`, { waitUntil: 'load' });
  await page.waitForFunction(
    () => typeof (window as unknown as { __runVegCheck?: unknown }).__runVegCheck === 'function',
    undefined,
    { timeout: 30_000 },
  );
  const res = await page.evaluate(
    async ({ shots }) => {
      const fn = (window as unknown as { __runVegCheck: (...a: unknown[]) => Promise<unknown> })
        .__runVegCheck;
      return fn(shots, 1280, 720, 40);
    },
    { shots: SHOTS },
  );
  const typed = res as {
    adapter: { vendor: string; architecture: string; description: string };
    timestamps: boolean;
    samples: number;
    p50Ms: number | null;
    p95Ms: number | null;
    captured: { name: string; base64: string }[];
  };
  mkdirSync(outDir, { recursive: true });
  for (const c of typed.captured) {
    writeFileSync(resolve(outDir, c.name), Buffer.from(c.base64, 'base64'));
  }
  const summary = {
    adapter: typed.adapter,
    headless,
    resolution: '1280x720',
    timestamps: typed.timestamps,
    samples: typed.samples,
    standalonePreviewGpuP50Ms: typed.p50Ms,
    standalonePreviewGpuP95Ms: typed.p95Ms,
    errors,
    note: 'Standalone staged preview shader; integrated trees+groundcover GPU budget check (laptop 1.3 ms, hero 2.2 ms) awaits #152 + #84 + #85.',
    shots: typed.captured.map((c) => c.name),
  };
  writeFileSync(resolve(outDir, 'report.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (errors.length > 0) process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
