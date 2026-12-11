// Real-engine WebGPU OG card capture & compositor CLI (Refs #4823).
// Boots Arcward's pre-bundled bench server (Clean View `?benchShot=1`, `quality=high`,
// `fullSettle=1`), captures all 9 Ring Class & Habitat vistas on real hardware WebGPU
// (Apple Metal 3 on macOS), and composites `home.jpg` + `world-*.jpg` (1200x630 JPEG)
// into `apps/web/public/og/`.
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { formatAdapter, isSoftwareAdapter } from '../../tools/bench/src/compare.ts';
import { browserLaunchOptions, type ShotReadyResult } from '../../tools/bench/src/runner.ts';
import { buildShotUrl, VISUAL_GOTO_TIMEOUT_MS, VISUAL_SCREENSHOT_OPTIONS } from '../../tools/bench/visual/runner.ts';
import { startVisualServer } from '../../tools/bench/visual/server.ts';
import {
  ALL_OG_CARD_SPECS,
  composeOgCardWithPage,
  HOME_CARD_SPEC,
  mimeForImagePath,
  OG_CARD_HEIGHT,
  OG_CARD_WIDTH,
  WORLD_CARD_SPECS,
  type WorldCaptureSpec,
} from './compose-og-card.ts';

const CAPTURE_DPR = 1.5;
const FIRST_FRAME_TIMEOUT_MS = 45_000;

export interface CaptureOptions {
  readonly repoRoot?: string;
  readonly outDir?: string;
  readonly homeSource?: string;
  readonly only?: readonly string[];
  readonly allowSoftware?: boolean;
  readonly log?: (line: string) => void;
}

export interface CaptureSummaryItem {
  readonly id: string;
  readonly outputPath: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly quality: number;
  readonly adapter: string;
  readonly captureMs: number;
}

function parseCliArgs(argv: readonly string[], thisDir: string, repoRoot: string): CaptureOptions {
  let outDir = resolve(repoRoot, 'apps/web/public/og');
  let homeSource = resolve(thisDir, 'sources/og-hero-v1-dawn.jpg');
  let only: string[] | undefined;
  let allowSoftware = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) {
      outDir = resolve(argv[++i] as string);
    } else if (arg === '--home-source' && argv[i + 1]) {
      homeSource = resolve(argv[++i] as string);
    } else if (arg === '--only' && argv[i + 1]) {
      only = (argv[++i] as string)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--allow-software') {
      allowSoftware = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        [
          'Usage: node --experimental-strip-types assets/social/capture-world-cards.ts [options]',
          '',
          'Options:',
          '  --only <id1,id2,...>   Subset of cards to generate (default: all 10)',
          '  --home-source <path>   Override hero plate for home.jpg',
          '  --out-dir <path>       Output directory (default: apps/web/public/og)',
          '  --allow-software       Allow software WebGPU fallback (default: require hardware GPU)',
          '',
          `Valid card IDs: ${ALL_OG_CARD_SPECS.map((c) => c.id).join(', ')}`,
        ].join('\n'),
      );
      process.exit(0);
    }
  }
  return { repoRoot, outDir, homeSource, only, allowSoftware };
}

async function captureWorldVista(
  page: import('playwright').Page,
  serverUrl: string,
  spec: WorldCaptureSpec,
  requireHardware: boolean,
): Promise<{ png: Uint8Array; adapter: string; captureMs: number }> {
  const pageErrors: string[] = [];
  const onPageError = (err: Error) => pageErrors.push(err.message);
  page.on('pageerror', onPageError);
  const startedAt = performance.now();
  try {
    const url = buildShotUrl(
      serverUrl,
      {
        id: spec.id,
        description: spec.title,
        address: spec.address,
        quality: 'high',
        durationS: 2,
        keyframes: [],
        ...(spec.flags ? { flags: [...spec.flags] } : {}),
      },
      'high',
      spec.settleMs ?? 3500,
      true,
      FIRST_FRAME_TIMEOUT_MS,
    );
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: VISUAL_GOTO_TIMEOUT_MS });
    await page.waitForFunction(
      () => Boolean((globalThis as { __arcwardShotReady?: unknown }).__arcwardShotReady),
      undefined,
      { timeout: VISUAL_GOTO_TIMEOUT_MS },
    );
    const ready = await page.evaluate(
      () => (globalThis as { __arcwardShotReady?: Promise<ShotReadyResult> }).__arcwardShotReady,
    );
    if (!ready) {
      throw new Error(`__arcwardShotReady missing on ${spec.id}`);
    }
    if (ready.errors.length > 0 || pageErrors.length > 0) {
      throw new Error(`errors on ${spec.id}: ${[...ready.errors, ...pageErrors].join('; ')}`);
    }
    if (ready.firstFrameMs === null) {
      throw new Error(`first frame timed out on ${spec.id}`);
    }
    const isSw = ready.isSoftwareAdapter || isSoftwareAdapter(ready.adapter);
    const adapter = formatAdapter(ready.adapter);
    if (requireHardware && isSw) {
      throw new Error(`refused software WebGPU adapter (${adapter}) for ${spec.id}`);
    }
    const visibleBanner = await page.evaluate(() => {
      const el = document.getElementById('boot-message');
      if (!el || el.hidden) return null;
      return (el.textContent ?? '').trim() || '(empty banner)';
    });
    if (visibleBanner !== null) {
      throw new Error(`unexpected #boot-message banner on ${spec.id}: ${visibleBanner}`);
    }
    const png = new Uint8Array(await page.screenshot(VISUAL_SCREENSHOT_OPTIONS));
    return { png, adapter, captureMs: performance.now() - startedAt };
  } finally {
    page.off('pageerror', onPageError);
  }
}

export async function runCaptureAll(opts: CaptureOptions = {}): Promise<CaptureSummaryItem[]> {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = opts.repoRoot ?? resolve(thisDir, '../..');
  const outDir = opts.outDir ?? resolve(repoRoot, 'apps/web/public/og');
  const homeSource = opts.homeSource ?? resolve(thisDir, 'sources/og-hero-v1-dawn.jpg');
  const log = opts.log ?? ((line: string) => console.log(line));
  const requireHardware = !opts.allowSoftware;

  const selectedIds = opts.only && opts.only.length > 0 ? new Set(opts.only) : null;
  if (selectedIds) {
    const valid = new Set(ALL_OG_CARD_SPECS.map((s) => s.id));
    const unknown = [...selectedIds].filter((id) => !valid.has(id));
    if (unknown.length > 0) {
      throw new Error(`Unknown card ID(s): ${unknown.join(', ')}`);
    }
  }

  const wantHome = !selectedIds || selectedIds.has(HOME_CARD_SPEC.id);
  const worldSpecs = WORLD_CARD_SPECS.filter((s) => !selectedIds || selectedIds.has(s.id));

  const launchOpts = browserLaunchOptions(process.platform === 'darwin');
  const browser = await chromium.launch(launchOpts);
  const server = worldSpecs.length > 0 ? await startVisualServer(repoRoot) : null;
  const results: CaptureSummaryItem[] = [];

  try {
    const composeCtx = await browser.newContext({
      viewport: { width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT },
      deviceScaleFactor: 1,
    });
    const composePage = await composeCtx.newPage();

    if (wantHome) {
      const t0 = performance.now();
      const raw = await readFile(homeSource);
      const outputPath = resolve(outDir, HOME_CARD_SPEC.filename);
      const composed = await composeOgCardWithPage(
        composePage,
        HOME_CARD_SPEC,
        raw,
        mimeForImagePath(homeSource),
        outputPath,
      );
      const captureMs = performance.now() - t0;
      log(
        `  OK ${HOME_CARD_SPEC.filename.padEnd(32)} ${composed.width}x${composed.height} ${(composed.bytes / 1024).toFixed(1).padStart(6)} kB (q=${composed.quality}, key-art, ${captureMs.toFixed(0)} ms)`,
      );
      results.push({
        id: HOME_CARD_SPEC.id,
        outputPath,
        ...composed,
        adapter: 'key-art',
        captureMs,
      });
    }

    if (server && worldSpecs.length > 0) {
      const captureCtx = await browser.newContext({
        viewport: { width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT },
        deviceScaleFactor: CAPTURE_DPR,
      });
      try {
        for (const spec of worldSpecs) {
          log(`capturing ${spec.id} (${spec.address}) ...`);
          const page = await captureCtx.newPage();
          try {
            const { png, adapter, captureMs } = await captureWorldVista(
              page,
              server.url,
              spec,
              requireHardware,
            );
            const outputPath = resolve(outDir, spec.filename);
            const composed = await composeOgCardWithPage(
              composePage,
              spec,
              png,
              'image/png',
              outputPath,
            );
            log(
              `  OK ${spec.filename.padEnd(32)} ${composed.width}x${composed.height} ${(composed.bytes / 1024).toFixed(1).padStart(6)} kB (q=${composed.quality}, ${adapter}, ${(captureMs / 1000).toFixed(1)} s)`,
            );
            results.push({
              id: spec.id,
              outputPath,
              ...composed,
              adapter,
              captureMs,
            });
          } finally {
            await page.close();
          }
        }
      } finally {
        await captureCtx.close();
      }
    }

    await composeCtx.close();
    return results;
  } finally {
    await server?.close();
    await browser.close();
  }
}

const isEntry =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntry) {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(thisDir, '../..');
  const opts = parseCliArgs(process.argv.slice(2), thisDir, repoRoot);
  runCaptureAll(opts)
    .then((items) => {
      const totalKb = items.reduce((sum, x) => sum + x.bytes, 0) / 1024;
      console.log(`Generated ${items.length} OG cards (${totalKb.toFixed(1)} kB total).`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
