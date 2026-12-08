// GPU check for `render-surface-materials` (docs/tasks/render-surface-materials.md, #161).
// Serves the real committed colour-free library from `assets/surfaces/`, streams all 13 surfaces
// at 1K (`laptop`, 2 blend layers) and 2K (`hero`, 4 blend layers) using native BC5 KTX 2.0 when
// supported (else RGB8 PNG fallback), captures `banded-reach`, `redwold`, and `blue-shelf` at
// 2 m, 50 m, and 1 km (plus a 2 m flat baseline with surfaces disabled), and records standalone
// preview timestamp timings. Full integrated CDLOD terrain pass budget check (laptop 1.8 ms,
// hero 2.2 ms on `ref-first-light` and `ref-high-day`) runs once `#152` merges to `main`.
//
// Usage:
//   node tools/bench/gpu-checks/render-surface-materials.ts
//   node tools/bench/gpu-checks/render-surface-materials.ts --headless
//   node tools/bench/gpu-checks/render-surface-materials.ts --out=docs/log/gpu/2026-12-08-render-surface-materials
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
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
const surfacesRoot = resolve(repoRoot, 'assets/surfaces');
const outDir = resolve(
  repoRoot,
  args.get('out') ?? 'docs/log/gpu/2026-12-08-render-surface-materials',
);

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.ktx2': 'application/octet-stream',
  '.png': 'image/png',
};

const SHOTS = [
  {
    name: 'banded-reach-2m-flat.png',
    province: 'banded-reach',
    enabled: false,
    matId: 1,
    cam: [14, 0, 3.5],
    pitch: -0.58,
    base: [0.58, 0.36, 0.28],
  },
  {
    name: 'banded-reach-2m.png',
    province: 'banded-reach',
    enabled: true,
    matId: 1,
    cam: [14, 0, 3.5],
    pitch: -0.58,
    base: [0.58, 0.36, 0.28],
  },
  {
    name: 'banded-reach-50m.png',
    province: 'banded-reach',
    enabled: true,
    matId: 3,
    cam: [-24, 0, 20.0],
    pitch: 0.06,
    base: [0.48, 0.26, 0.2],
  },
  {
    name: 'banded-reach-1km.png',
    province: 'banded-reach',
    enabled: true,
    matId: 3,
    cam: [-480, 0, 340.0],
    pitch: -0.3,
    base: [0.48, 0.26, 0.2],
  },
  {
    name: 'redwold-2m.png',
    province: 'redwold',
    enabled: true,
    matId: 2,
    cam: [14, 0, 3.5],
    pitch: -0.58,
    base: [0.42, 0.12, 0.04],
  },
  {
    name: 'redwold-50m.png',
    province: 'redwold',
    enabled: true,
    matId: 2,
    cam: [-24, 0, 20.0],
    pitch: 0.06,
    base: [0.34, 0.14, 0.08],
  },
  {
    name: 'redwold-1km.png',
    province: 'redwold',
    enabled: true,
    matId: 2,
    cam: [-480, 0, 340.0],
    pitch: -0.3,
    base: [0.34, 0.14, 0.08],
  },
  {
    name: 'blue-shelf-2m.png',
    province: 'blue-shelf',
    enabled: true,
    matId: 3,
    cam: [14, 0, 3.5],
    pitch: -0.58,
    base: [0.34, 0.44, 0.62],
  },
  {
    name: 'blue-shelf-50m.png',
    province: 'blue-shelf',
    enabled: true,
    matId: 3,
    cam: [-24, 0, 20.0],
    pitch: 0.06,
    base: [0.27, 0.34, 0.52],
  },
  {
    name: 'blue-shelf-1km.png',
    province: 'blue-shelf',
    enabled: true,
    matId: 3,
    cam: [-480, 0, 340.0],
    pitch: -0.3,
    base: [0.27, 0.34, 0.52],
  },
] as const;

const HTML = /* html */ `<!doctype html>
<html>
  <head><link rel="icon" href="data:,"></head>
  <body style="margin:0;background:#000;overflow:hidden">
    <canvas id="c" width="1280" height="720"></canvas>
    <script type="module">
      import { createSurfaceLibrary } from '/src/terrain/materials/index.ts';
      import {
        FRAME_UNIFORMS_BYTES,
        SURFACE_PREVIEW_PARAMS_BYTES,
        SURFACE_PREVIEW_WGSL,
        writeFrameUniforms,
      } from '/src/terrain/materials/preview-shader.ts';

      window.__runSurfaceCheck = async (shots, benchFrames) => {
        const canvas = document.getElementById('c');
        const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) throw new Error('No WebGPU adapter available');
        const hasTs = adapter.features.has('timestamp-query');
        const hasBc = adapter.features.has('texture-compression-bc');
        const requiredFeatures = [];
        if (hasTs) requiredFeatures.push('timestamp-query');
        if (hasBc) requiredFeatures.push('texture-compression-bc');
        const device = await adapter.requestDevice({ requiredFeatures });
        const info = adapter.info ?? {};
        const ctx = canvas.getContext('webgpu');
        const format = navigator.gpu.getPreferredCanvasFormat();

        const module = device.createShaderModule({ code: SURFACE_PREVIEW_WGSL });
        const comp = await module.getCompilationInfo();
        const errs = comp.messages.filter((m) => m.type === 'error');
        if (errs.length > 0) throw new Error(errs.map((e) => e.message).join('; '));

        const lib = createSurfaceLibrary(device, {
          quality: 'high',
          enabled: true,
          province: 'banded-reach',
          baseUrl: '/__surfaces/',
          maxConcurrency: 4,
        });
        const frameBgl = device.createBindGroupLayout({
          entries: [
            { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          ],
        });
        const pipeline = device.createRenderPipeline({
          layout: device.createPipelineLayout({ bindGroupLayouts: [frameBgl, lib.bindGroupLayout] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format }] },
          primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
        });
        const frameBuf = device.createBuffer({ size: FRAME_UNIFORMS_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        const paramBuf = device.createBuffer({ size: SURFACE_PREVIEW_PARAMS_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        const frameBg = device.createBindGroup({
          layout: frameBgl,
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

        const configure = (w, h) => {
          canvas.width = w;
          canvas.height = h;
          ctx.configure({ device, format, alphaMode: 'opaque' });
        };

        const drawFrame = (shot, w, h, measureTs) => {
          lib.setProvince(shot.province);
          lib.setEnabled(shot.enabled);
          writeFrameUniforms({
            viewProj: ident,
            invViewProj: ident,
            originToCamera: [0, 0, 0, shot.cam[2]],
            ring: [50_000_000, 1_000_000, 200_000, 1],
            cameraRing: [shot.cam[0], shot.cam[1], shot.cam[2], 0],
            sunDir: [-0.66, 0.52, 0.54, 1.0],
            sunColor: [1.22, 1.12, 0.98, 0.01],
            light: new Float32Array(16),
            viewport: [w, h, 1 / w, 1 / h],
            time: [0, 0.36, 0, 1.0],
            wind: [0, 0, 0, 0],
          }, fCpu);
          device.queue.writeBuffer(frameBuf, 0, fCpu);
          device.queue.writeBuffer(
            paramBuf,
            0,
            new Float32Array([shot.cam[0], shot.cam[1], shot.cam[2], 0.55, 0, shot.pitch, shot.matId, 2800, shot.base[0], shot.base[1], shot.base[2], 0.85]),
          );
          const enc = device.createCommandEncoder();
          const rpDesc = {
            colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          };
          if (measureTs && querySet) {
            rpDesc.timestampWrites = { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
          }
          const rp = enc.beginRenderPass(rpDesc);
          rp.setPipeline(pipeline);
          rp.setBindGroup(0, frameBg);
          rp.setBindGroup(1, lib.bindGroup);
          rp.draw(3);
          rp.end();
          if (measureTs && querySet && resolveBuf && tsReadBuf) {
            enc.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
            enc.copyBufferToBuffer(resolveBuf, 0, tsReadBuf, 0, 16);
          }
          device.queue.submit([enc.finish()]);
        };

        const measureTier = async (quality, w, h, shot) => {
          lib.setQuality(quality);
          const stream = await lib.startStreaming();
          await device.queue.onSubmittedWorkDone();
          configure(w, h);
          for (let i = 0; i < 8; i++) drawFrame(shot, w, h, false);
          await device.queue.onSubmittedWorkDone();
          const gpuMs = [];
          for (let i = 0; i < benchFrames; i++) {
            drawFrame(shot, w, h, hasTs);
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
          return {
            quality,
            tier: stream.tier,
            format: stream.format,
            resolution: w + 'x' + h,
            loaded: stream.loaded,
            failed: stream.failed,
            streamElapsedMs: Number(stream.elapsedMs.toFixed(1)),
            samples: gpuMs.length,
            p50Ms: pct(0.5),
            p95Ms: pct(0.95),
          };
        };

        const midShot = shots[2];
        const laptop = await measureTier('low', 1280, 720, midShot);
        const hero = await measureTier('high', 1280, 720, midShot);

        configure(960, 540);
        const captured = [];
        for (const s of shots) {
          drawFrame(s, 960, 540, false);
          const dataUrl = canvas.toDataURL('image/png');
          await device.queue.onSubmittedWorkDone();
          captured.push({ name: s.name, base64: dataUrl.slice('data:image/png;base64,'.length) });
        }

        querySet?.destroy();
        resolveBuf?.destroy();
        tsReadBuf?.destroy();
        frameBuf.destroy();
        paramBuf.destroy();
        lib.destroy();
        device.destroy();
        return {
          adapter: { vendor: info.vendor ?? '', architecture: info.architecture ?? '', description: info.description ?? '' },
          bcSupported: hasBc,
          timestamps: hasTs,
          laptop,
          hero,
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
      name: 'surface-check-assets',
      configureServer(srv) {
        srv.middlewares.use('/__surface_check.html', (_req, res) => {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(HTML);
        });
        srv.middlewares.use('/__surfaces/', (req, res, next) => {
          const clean = (req.url ?? '').split('?')[0] ?? '';
          const full = resolve(surfacesRoot, clean.replace(/^\/+/, ''));
          if (!full.startsWith(surfacesRoot + sep) || !existsSync(full)) {
            next();
            return;
          }
          res.setHeader('Content-Type', MIME[extname(full)] ?? 'application/octet-stream');
          res.end(readFileSync(full));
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
  await page.goto(`${base}__surface_check.html`, { waitUntil: 'load' });
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __runSurfaceCheck?: unknown }).__runSurfaceCheck ===
      'function',
    undefined,
    { timeout: 30_000 },
  );
  const res = (await page.evaluate(
    async ({ shots }) => {
      const fn = (window as unknown as { __runSurfaceCheck: (...a: unknown[]) => Promise<unknown> })
        .__runSurfaceCheck;
      return fn(shots, 30);
    },
    { shots: SHOTS },
  )) as {
    adapter: { vendor: string; architecture: string; description: string };
    bcSupported: boolean;
    timestamps: boolean;
    laptop: { failed: string[] };
    hero: { failed: string[] };
    captured: { name: string; base64: string }[];
  };
  mkdirSync(outDir, { recursive: true });
  for (const c of res.captured) {
    writeFileSync(resolve(outDir, c.name), Buffer.from(c.base64, 'base64'));
  }
  const report = {
    adapter: res.adapter,
    headless,
    bcSupported: res.bcSupported,
    timestamps: res.timestamps,
    standalonePreviewLaptop: res.laptop,
    standalonePreviewHero: res.hero,
    errors,
    note: 'Standalone ray-marched preview over real committed assets/surfaces/ 1K & 2K textures; integrated CDLOD terrain GPU budget check (laptop 1.8 ms, hero 2.2 ms on ref-first-light and ref-high-day) awaits #152.',
    shots: res.captured.map((c) => c.name),
  };
  writeFileSync(resolve(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (errors.length > 0 || res.laptop.failed.length > 0 || res.hero.failed.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
