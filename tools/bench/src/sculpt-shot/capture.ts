// Headless WebGPU / Apple Metal 3 6-view turnaround contact sheet capture runner for `/wb/sculpt/` (#5860).
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer as createViteServer, type Plugin } from 'vite';
import { REPO_ROOT } from '../discover.ts';
import { benchFlagManifestPlugin } from '../flag-manifest.ts';
import { benchModelsPlugin } from '../models.ts';
import { browserLaunchOptions } from '../runner.ts';
import { benchSurfacesPlugin } from '../surfaces.ts';
import type { SculptShotArgs } from './args.ts';

interface SculptShotReport {
  readonly modelId: string;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly rawGlbBytes: number;
  readonly gzipBytes: number;
  readonly uncapturedErrors: number;
  readonly consoleErrors: readonly string[];
  readonly outputs: {
    readonly turnaroundSheetPng: string;
    readonly wireframeHeroPng: string;
    readonly normalsHeroPng: string;
    readonly reportJson: string;
  };
}

function sculptWorkbenchPlugin(repoRoot: string): Plugin {
  const htmlPath = resolve(repoRoot, 'apps/web/workbench/sculpt/index.html');
  return {
    name: 'arcward-bench-sculpt-workbench',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '/';
        const pathOnly = url.split(/[?#]/)[0] ?? '/';
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

        if (pathOnly === '/_/sculpt/nano-banana/status') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ configured: false, offlineFallback: true }));
          return;
        }
        if (
          pathOnly === '/wb/sculpt' ||
          pathOnly === '/wb/sculpt/' ||
          pathOnly === '/wb/sculpt/index.html'
        ) {
          if (!existsSync(htmlPath)) {
            res.statusCode = 404;
            res.end('Missing apps/web/workbench/sculpt/index.html');
            return;
          }
          const raw = readFileSync(htmlPath, 'utf8');
          const transformed = await server.transformIndexHtml(url, raw, url);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(transformed);
          return;
        }
        next();
      });
    },
  };
}

interface WorkbenchStatsSnapshot {
  ready: boolean;
  fatal: string;
  adapter: string;
  sourceId: string;
  vertexCount: number;
  triangleCount: number;
  rawGlbBytes: number;
  gzipBytes: number;
  uncapturedErrors: number;
}

export async function runSculptShotCapture(
  args: SculptShotArgs,
  repoRoot = REPO_ROOT,
): Promise<SculptShotReport> {
  const webRoot = resolve(repoRoot, 'apps/web');
  const vite = await createViteServer({
    root: webRoot,
    configFile: false,
    logLevel: 'error',
    define: { 'import.meta.env.ARCWARD_BUILD': JSON.stringify('bench') },
    worker: { format: 'es' },
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      fs: { allow: [repoRoot] },
    },
    plugins: [
      sculptWorkbenchPlugin(repoRoot),
      benchFlagManifestPlugin(repoRoot),
      benchSurfacesPlugin(repoRoot),
      benchModelsPlugin(repoRoot),
    ],
  });

  await vite.listen();
  const addr = vite.httpServer?.address();
  if (!addr || typeof addr === 'string') {
    await vite.close();
    throw new Error('Failed to start Vite server for sculpt-shot');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const outDirAbs = resolve(args.outDir);
  await mkdir(outDirAbs, { recursive: true });

  const consoleErrors: string[] = [];
  const browser = await chromium.launch(browserLaunchOptions(!args.headed));

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => consoleErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const targetUrl = `${baseUrl}/wb/sculpt/?model=${encodeURIComponent(args.model)}`;
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const ctrl = (
          globalThis as { __sculptWorkbench?: { getStats(): { ready: boolean; fatal: string } } }
        ).__sculptWorkbench;
        if (!ctrl) return false;
        const st = ctrl.getStats();
        return st.ready || st.fatal.length > 0;
      },
      undefined,
      { timeout: 30_000 },
    );

    const initStats = await page.evaluate(() => {
      const ctrl = (globalThis as { __sculptWorkbench?: { getStats(): WorkbenchStatsSnapshot } })
        .__sculptWorkbench;
      if (!ctrl) throw new Error('__sculptWorkbench not registered');
      return ctrl.getStats();
    });
    if (initStats.fatal) {
      throw new Error(`Sculpt workbench fatal error: ${initStats.fatal}`);
    }

    const isSw = /swiftshader|llvmpipe|software|mesa/i.test(initStats.adapter);
    if (args.requireHardware && isSw) {
      throw new Error(`--require-hardware rejected software WebGPU adapter: ${initStats.adapter}`);
    }

    await page.evaluate(
      async (opts) => {
        const ctrl = (
          globalThis as {
            __sculptWorkbench?: { setState(o: Record<string, unknown>): Promise<void> };
          }
        ).__sculptWorkbench;
        if (!ctrl) throw new Error('__sculptWorkbench not registered');
        await ctrl.setState(opts);
      },
      {
        inspectMode: args.inspectMode,
        wireframe: args.wireframe,
        lod: args.lod,
        provinceId: args.provinceId,
        ...(args.creaseDeg !== undefined ? { creaseDeg: args.creaseDeg } : {}),
        ...(args.subdivideLevel !== undefined ? { subdivideLevel: args.subdivideLevel } : {}),
        ...(args.taubinIterations !== undefined ? { taubinIterations: args.taubinIterations } : {}),
        ...(args.sdfBlend !== undefined ? { sdfBlend: args.sdfBlend } : {}),
      },
    );

    const [turnaroundB64, wireframeB64, normalsB64, finalStats] = await page.evaluate(async () => {
      const ctrl = (
        globalThis as {
          __sculptWorkbench?: {
            captureTurnaroundSheetBase64(): Promise<string>;
            captureViewBase64(o: Record<string, unknown>): Promise<string>;
            getStats(): WorkbenchStatsSnapshot;
          };
        }
      ).__sculptWorkbench;
      if (!ctrl) throw new Error('__sculptWorkbench not registered');
      const t = await ctrl.captureTurnaroundSheetBase64();
      const w = await ctrl.captureViewBase64({
        viewPreset: 'three-quarter',
        inspectMode: 'lit',
        wireframe: true,
        width: 960,
        height: 720,
      });
      const n = await ctrl.captureViewBase64({
        viewPreset: 'three-quarter',
        inspectMode: 'smooth-normals',
        wireframe: false,
        width: 960,
        height: 720,
      });
      return [t, w, n, ctrl.getStats()] as const;
    });

    const sheetPath = join(outDirAbs, 'turnaround-sheet.png');
    const wirePath = join(outDirAbs, 'wireframe-hero.png');
    const normPath = join(outDirAbs, 'normals-hero.png');
    const reportPath = join(outDirAbs, 'report.json');

    await writeFile(sheetPath, Buffer.from(turnaroundB64, 'base64'));
    await writeFile(wirePath, Buffer.from(wireframeB64, 'base64'));
    await writeFile(normPath, Buffer.from(normalsB64, 'base64'));

    const report: SculptShotReport = {
      modelId: finalStats.sourceId,
      adapter: finalStats.adapter,
      isSoftwareAdapter: isSw,
      vertexCount: finalStats.vertexCount,
      triangleCount: finalStats.triangleCount,
      rawGlbBytes: finalStats.rawGlbBytes,
      gzipBytes: finalStats.gzipBytes,
      uncapturedErrors: finalStats.uncapturedErrors,
      consoleErrors,
      outputs: {
        turnaroundSheetPng: sheetPath,
        wireframeHeroPng: wirePath,
        normalsHeroPng: normPath,
        reportJson: reportPath,
      },
    };
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    return report;
  } finally {
    await browser.close();
    await vite.close();
  }
}

export function listSculptShotSources(repoRoot = REPO_ROOT): {
  readonly recipes: readonly string[];
  readonly models: readonly string[];
} {
  const recipes = [
    'recipe/explorer-suit',
    'recipe/lathe-artifact',
    'recipe/chamfer-monolith',
    'recipe/organic-pod',
  ];
  const manPath = resolve(repoRoot, 'assets/models/manifest.json');
  if (!existsSync(manPath)) return { recipes, models: [] };
  const man = JSON.parse(readFileSync(manPath, 'utf8')) as { models?: { id: string }[] };
  return {
    recipes,
    models: Array.isArray(man.models) ? man.models.map((m) => m.id) : [],
  };
}
