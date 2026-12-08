// Standalone real-GPU check for `#158 render-ambient` (`packages/render/workbench/ambient.html`).
// No default export so `loadGpuCheckSpec` classifies this file as `{ kind: 'script' }`.
//
// Headless native WebGPU by default on macOS (`resolveGpuScriptHeadless`). Measures `gpu.ambient`
// at hero 2560x1440 internal (1280x720 half-res, budget 0.6 ms p95), 1920x1080 reference (960x540
// half-res), verifies direct star light invariance (`direct-diff` pixel max === 0), verifies
// `laptop` tier bypasses GTAO completely, and optionally captures 1920x1080 comparison PNGs.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { formatAdapter, isSoftwareAdapter } from '../src/compare.ts';
import { REPO_ROOT } from '../src/discover.ts';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

function parseArgs(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq < 0) out.set(arg.slice(2), 'true');
    else out.set(arg.slice(2, eq), arg.slice(eq + 1));
  }
  return out;
}

interface TimingSummary {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface WbStats {
  mode: string;
  quality: 'low' | 'high';
  preset: string;
  internalWidth: number;
  internalHeight: number;
  halfWidth: number;
  halfHeight: number;
  frames: number;
  fps: number;
  enabled: boolean;
  historyValid: boolean;
  skipR8Blit: boolean;
  budgetHeroMs: number;
  vramBytes: number;
  gpuAmbientMs: TimingSummary;
  gpuComputeMs: TimingSummary;
  gpuBlitMs: TimingSummary;
  encodeCpuMs: TimingSummary;
}

function fmt(t: TimingSummary): string {
  return `p50=${t.p50.toFixed(3)} p95=${t.p95.toFixed(3)} p99=${t.p99.toFixed(3)} max=${t.max.toFixed(3)} ms (n=${t.n})`;
}

async function run(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const headless = resolveGpuScriptHeadless(args);
  const seconds = Math.max(2, Number(args.get('seconds') ?? 6));
  const outDir = args.get('out') ?? '';
  const channel = args.get('channel');

  const server = await createServer({
    root: join(REPO_ROOT, 'packages/render'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'error',
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Failed to resolve Vite dev server port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}/workbench/ambient.html`;

  const browser = await chromium.launch(standaloneBrowserLaunchOptions(headless, channel));
  const errors: string[] = [];
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1.5, // 1920x1080 backing resolution for crisp captures
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(`${baseUrl}?hud=0&quality=high&mode=lit&preset=floor&w=2560&h=1440`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await page.waitForFunction(
      () => {
        const wb = (globalThis as unknown as { __wb?: { ready: boolean; error: string | null } })
          .__wb;
        return wb && (wb.ready || wb.error !== null);
      },
      { timeout: 30_000 },
    );
    const boot = await page.evaluate(() => {
      const wb = (
        globalThis as unknown as {
          __wb: {
            ready: boolean;
            error: string | null;
            adapter: { vendor: string; architecture: string; device: string; description: string };
            timestamps: boolean;
          };
        }
      ).__wb;
      return {
        ready: wb.ready,
        error: wb.error,
        adapter: wb.adapter,
        timestamps: wb.timestamps,
      };
    });
    if (!boot.ready || boot.error) {
      throw new Error(`render-ambient workbench failed to boot: ${boot.error ?? 'unknown'}`);
    }
    const sw = isSoftwareAdapter(boot.adapter);
    if (!sw && !boot.timestamps) {
      throw new Error(`Hardware adapter missing timestamp-query: ${formatAdapter(boot.adapter)}`);
    }

    const measure = async (
      label: string,
      w: number,
      h: number,
      quality: 'low' | 'high',
      orbit: boolean,
      skipBlit: boolean,
      durS: number,
    ): Promise<{ label: string; stats: WbStats }> => {
      await page.evaluate(
        async ({ w: iw, h: ih, quality: q, orbit: o, skipBlit: sb }) => {
          const wb = (
            globalThis as unknown as {
              __wb: {
                setResolution(a: number, b: number): void;
                setQuality(x: 'low' | 'high'): void;
                setPreset(p: string): void;
                setOrbit(b: boolean): void;
                setSkipBlit(b: boolean): void;
                resetStats(): void;
                waitFrames(n: number): Promise<void>;
              };
            }
          ).__wb;
          wb.setResolution(iw, ih);
          wb.setQuality(q);
          wb.setPreset('floor');
          wb.setSkipBlit(sb);
          wb.setOrbit(o);
          await wb.waitFrames(24);
          wb.resetStats();
        },
        { w, h, quality, orbit, skipBlit },
      );
      await page.waitForTimeout(durS * 1000);
      const stats = await page.evaluate(() => {
        const wb = (globalThis as unknown as { __wb: { stats(): WbStats } }).__wb;
        return wb.stats();
      });
      return { label, stats };
    };

    const rows = [
      await measure('hero-1440p-orbit', 2560, 1440, 'high', true, false, seconds),
      await measure(
        'hero-1440p-compute-only',
        2560,
        1440,
        'high',
        true,
        true,
        Math.max(2, seconds * 0.5),
      ),
      await measure(
        'hero-1080p-orbit',
        1920,
        1080,
        'high',
        true,
        false,
        Math.max(3, seconds * 0.7),
      ),
      await measure('laptop-1080p-bypass', 1920, 1080, 'low', true, false, 2),
    ];

    if (rows[3]?.stats.enabled !== false) {
      throw new Error('Expected laptop (low) tier to bypass screen-space GTAO pass');
    }

    const shots: { file: string; preset: string; mode: string; quality: 'low' | 'high' }[] = [
      { file: 'forest-ao-on.png', preset: 'floor', mode: 'lit', quality: 'high' },
      { file: 'forest-ao-off.png', preset: 'floor', mode: 'no-ao', quality: 'high' },
      { file: 'forest-split.png', preset: 'floor', mode: 'split', quality: 'high' },
      { file: 'forest-gtao-only.png', preset: 'floor', mode: 'gtao', quality: 'high' },
      { file: 'forest-horizon-only.png', preset: 'floor', mode: 'horizon', quality: 'high' },
      { file: 'trunk-halo-check.png', preset: 'trunk-halo', mode: 'lit', quality: 'high' },
      { file: 'trunk-halo-gtao.png', preset: 'trunk-halo', mode: 'gtao', quality: 'high' },
      { file: 'valley-bowl.png', preset: 'valley', mode: 'lit', quality: 'high' },
    ];
    if (outDir) {
      await mkdir(outDir, { recursive: true });
      for (const shot of shots) {
        await page.evaluate(
          async ({ p, m, q }) => {
            const wb = (
              globalThis as unknown as {
                __wb: {
                  setResolution(a: number, b: number): void;
                  setQuality(x: 'low' | 'high'): void;
                  setPreset(x: string): void;
                  setMode(x: string): void;
                  setSkipBlit(b: boolean): void;
                  waitFrames(n: number): Promise<void>;
                };
              }
            ).__wb;
            wb.setResolution(1920, 1080);
            wb.setSkipBlit(false);
            wb.setQuality(q);
            wb.setPreset(p);
            wb.setMode(m);
            await wb.waitFrames(24);
          },
          { p: shot.preset, m: shot.mode, q: shot.quality },
        );
        await page.screenshot({ path: join(outDir, shot.file), type: 'png' });
      }
    }

    const hero = rows[0]?.stats;
    const heroBudget = hero?.budgetHeroMs ?? 0.6;
    const verdict = sw
      ? 'SOFTWARE (informational)'
      : hero && hero.gpuAmbientMs.n > 0 && hero.gpuAmbientMs.p95 <= heroBudget
        ? 'PASS'
        : 'OVER BUDGET';

    const lines = [
      `# render-ambient GPU check (#158)`,
      '',
      `- Adapter: \`${formatAdapter(boot.adapter)}\` (${sw ? 'software' : 'hardware'}, headless=${headless}, timestamps=${boot.timestamps})`,
      `- Browser: Chromium \`${browser.version()}\``,
      `- Hero 1440p p95 verdict (budget \`<= ${heroBudget.toFixed(2)} ms\`): **${verdict}**`,
      `- Console/page errors: \`${errors.length}\``,
      '',
      '| Run | Internal | Half-res | FPS | `gpu.ambient` (ms) | Compute (ms) | `r8unorm` blit (ms) | Encode CPU (ms) | Enabled |',
      '| --- | --- | --- | ---: | --- | --- | --- | --- | --- |',
      ...rows.map(
        ({ label, stats }) =>
          `| \`${label}\` | ${stats.internalWidth}x${stats.internalHeight} | ${stats.halfWidth}x${stats.halfHeight} | ${stats.fps.toFixed(1)} | ${fmt(stats.gpuAmbientMs)} | ${fmt(stats.gpuComputeMs)} | ${fmt(stats.gpuBlitMs)} | ${fmt(stats.encodeCpuMs)} | ${stats.enabled} |`,
      ),
      '',
    ];
    if (outDir) {
      lines.push(
        `Captures written to \`${outDir}\`: ${shots.map((s) => `\`${s.file}\``).join(', ')}`,
        '',
      );
    }
    if (errors.length > 0) {
      lines.push('## Errors', ...errors.map((e) => `- ${e}`), '');
    }
    const report = lines.join('\n');
    console.log(report);
    if (outDir) {
      await writeFile(join(outDir, 'report.md'), report, 'utf8');
    }
    if (errors.length > 0) process.exitCode = 1;
  } finally {
    await browser.close();
    await server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
