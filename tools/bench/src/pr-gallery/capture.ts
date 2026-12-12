import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { chromium, type Page } from 'playwright';
import { browserLaunchOptions } from '../runner.ts';
import {
  compareGalleryImages,
  DEFAULT_GALLERY_CHANNEL_THRESHOLD,
  DEFAULT_GALLERY_MAX_DIFF_RATIO,
} from './diff.ts';
import {
  type PrGalleryCardEntry,
  type PrGallerySummary,
  renderPrGalleryHtml,
  renderPrGalleryMarkdown,
} from './render-card.ts';
import { PR_GALLERY_VIEWS, type PrGalleryView, selectPrGalleryViews } from './views.ts';

/** Parsed CLI configuration for `pr-gallery`. */
export interface PrGalleryCliArgs {
  readonly help: boolean;
  readonly baseUrl: string;
  readonly serve: boolean;
  readonly outDir: string;
  readonly baselineDir?: string;
  readonly views: readonly PrGalleryView[];
  readonly channelThreshold: number;
  readonly maxDiffRatio: number;
  readonly settleMs: number;
  readonly timeoutMs: number;
  readonly headless: boolean;
  readonly updateBaselines: boolean;
  readonly failOnDiff: boolean;
  readonly embedHtml: boolean;
  readonly json: boolean;
  readonly title?: string;
  readonly commitSha?: string;
  readonly prNumber?: string;
}

/** Capture run options consumed by `runPrGalleryCapture`. */
export interface PrGalleryCaptureOptions {
  readonly baseUrl: string;
  readonly outDir: string;
  readonly baselineDir?: string;
  readonly views: readonly PrGalleryView[];
  readonly channelThreshold: number;
  readonly maxDiffRatio: number;
  readonly settleMs: number;
  readonly timeoutMs: number;
  readonly headless: boolean;
  readonly updateBaselines: boolean;
  readonly embedHtml: boolean;
  readonly title?: string;
  readonly commitSha?: string;
  readonly prNumber?: string;
  readonly log?: (line: string) => void;
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Validates `--base` / `--url` as strictly `http:` or `https:` and strips hash fragments. */
export function validateHttpBaseUrl(raw: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0 || hasControlChar(raw)) {
    throw new Error(`Invalid --base URL "${String(raw)}": expected non-empty http(s) URL.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid --base URL "${raw}": malformed URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid --base URL "${raw}": only http:// and https:// schemes are permitted.`,
    );
  }
  parsed.hash = '';
  if (parsed.pathname === '/' && !parsed.search) {
    return parsed.origin;
  }
  return parsed.toString();
}

/**
 * Validates and resolves `--out` / `--baseline-dir`, rejecting control characters, null bytes,
 * and `..` path traversal segments.
 */
export function resolveSafeArtifactDir(rawPath: string, cwd: string = process.cwd()): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0 || hasControlChar(rawPath)) {
    throw new Error(`Invalid directory path "${String(rawPath)}".`);
  }
  const trimmed = rawPath.trim();
  const segments = trimmed.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new Error(`Refused directory path "${trimmed}": path traversal ('..') is not allowed.`);
  }
  const baseRoot = resolve(cwd);
  const resolved = resolve(baseRoot, trimmed);
  if (!isAbsolute(trimmed) && resolved !== baseRoot && !resolved.startsWith(`${baseRoot}${sep}`)) {
    throw new Error(`Refused directory path "${trimmed}": escapes working directory.`);
  }
  return resolved;
}

/** Builds a target view URL under a validated `http(s)` base URL. */
export function buildViewTargetUrl(baseUrl: string, view: PrGalleryView): string {
  const safeBase = validateHttpBaseUrl(baseUrl);
  return new URL(view.address, safeBase).toString();
}

function parseNumberFlag(name: string, raw: string, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new RangeError(`${name} must be a finite number in [${min}, ${max}]; got "${raw}"`);
  }
  return num;
}

function readNextValue(argv: readonly string[], index: number, flag: string): string {
  const val = argv[index + 1];
  if (val === undefined || val.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

/** Parses CLI flags for `pr-gallery`, enforcing URL, path traversal, and numeric bounds. */
export function parsePrGalleryArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
): PrGalleryCliArgs {
  let help = false;
  let baseUrl = 'http://127.0.0.1:4173';
  let serve = false;
  let outDirRaw = '.logs/pr-gallery';
  let baselineDirRaw: string | undefined;
  let viewsArg: string | undefined;
  let channelThreshold = DEFAULT_GALLERY_CHANNEL_THRESHOLD;
  let maxDiffRatio = DEFAULT_GALLERY_MAX_DIFF_RATIO;
  let settleMs = 1500;
  let timeoutMs = 45_000;
  let headless = true;
  let updateBaselines = false;
  let failOnDiff = false;
  let embedHtml = true;
  let json = false;
  let title: string | undefined;
  let commitSha: string | undefined;
  let prNumber: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--serve') {
      serve = true;
    } else if (arg === '--headless') {
      headless = true;
    } else if (arg === '--headed') {
      headless = false;
    } else if (arg === '--update-baselines') {
      updateBaselines = true;
    } else if (arg === '--fail-on-diff') {
      failOnDiff = true;
    } else if (arg === '--embed-html') {
      embedHtml = true;
    } else if (arg === '--no-embed-html') {
      embedHtml = false;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--base' || arg === '--url') {
      baseUrl = validateHttpBaseUrl(readNextValue(argv, i, arg));
      i++;
    } else if (arg === '--out') {
      outDirRaw = readNextValue(argv, i, arg);
      i++;
    } else if (arg === '--baseline-dir') {
      baselineDirRaw = readNextValue(argv, i, arg);
      i++;
    } else if (arg === '--views') {
      viewsArg = readNextValue(argv, i, arg);
      i++;
    } else if (arg === '--channel-threshold') {
      channelThreshold = parseNumberFlag(arg, readNextValue(argv, i, arg), 0, 255);
      i++;
    } else if (arg === '--max-diff-ratio') {
      maxDiffRatio = parseNumberFlag(arg, readNextValue(argv, i, arg), 0, 1);
      i++;
    } else if (arg === '--settle-ms') {
      settleMs = parseNumberFlag(arg, readNextValue(argv, i, arg), 0, 120_000);
      i++;
    } else if (arg === '--timeout-ms') {
      timeoutMs = parseNumberFlag(arg, readNextValue(argv, i, arg), 1000, 300_000);
      i++;
    } else if (arg === '--title') {
      title = readNextValue(argv, i, arg);
      i++;
    } else if (arg === '--commit') {
      commitSha = readNextValue(argv, i, arg);
      i++;
    } else if (arg === '--pr') {
      prNumber = readNextValue(argv, i, arg);
      i++;
    } else {
      throw new Error(`Unknown pr-gallery argument: "${arg}"`);
    }
  }

  return {
    help,
    baseUrl,
    serve,
    outDir: resolveSafeArtifactDir(outDirRaw, cwd),
    ...(baselineDirRaw !== undefined
      ? { baselineDir: resolveSafeArtifactDir(baselineDirRaw, cwd) }
      : {}),
    views: viewsArg !== undefined ? selectPrGalleryViews(viewsArg) : PR_GALLERY_VIEWS,
    channelThreshold,
    maxDiffRatio,
    settleMs,
    timeoutMs,
    headless,
    updateBaselines,
    failOnDiff,
    embedHtml,
    json,
    ...(title !== undefined ? { title } : {}),
    ...(commitSha !== undefined ? { commitSha } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
  };
}

/** Converts parsed CLI args into `PrGalleryCaptureOptions`. */
export function captureOptionsFromArgs(args: PrGalleryCliArgs): PrGalleryCaptureOptions {
  return {
    baseUrl: args.baseUrl,
    outDir: args.outDir,
    ...(args.baselineDir !== undefined ? { baselineDir: args.baselineDir } : {}),
    views: args.views,
    channelThreshold: args.channelThreshold,
    maxDiffRatio: args.maxDiffRatio,
    settleMs: args.settleMs,
    timeoutMs: args.timeoutMs,
    headless: args.headless,
    updateBaselines: args.updateBaselines,
    embedHtml: args.embedHtml,
    ...(args.title !== undefined ? { title: args.title } : {}),
    ...(args.commitSha !== undefined ? { commitSha: args.commitSha } : {}),
    ...(args.prNumber !== undefined ? { prNumber: args.prNumber } : {}),
  };
}

function toPngDataUri(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
}

async function waitForPageRender(page: Page, settleMs: number, timeoutMs: number): Promise<void> {
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector('canvas');
      return canvas !== null && canvas.width > 0 && canvas.height > 0;
    },
    undefined,
    { timeout: timeoutMs },
  );
  await page.evaluate(
    async ({ ms, firstFrameBudgetMs }: { ms: number; firstFrameBudgetMs: number }) => {
      const skeleton = (
        globalThis as {
          __arcwardSkeleton?: { app?: { firstFrame?: Promise<unknown> } };
        }
      ).__arcwardSkeleton;
      const firstFramePromise = skeleton?.app?.firstFrame;
      if (firstFramePromise && typeof firstFramePromise.then === 'function') {
        await Promise.race([
          firstFramePromise.catch(() => {}),
          new Promise<void>((resolveTimeout) =>
            setTimeout(resolveTimeout, Math.max(0, firstFrameBudgetMs)),
          ),
        ]);
      }
      const start = performance.now();
      await new Promise<void>((resolveRaf) => requestAnimationFrame(() => resolveRaf()));
      const elapsed = performance.now() - start;
      const waitMs = Math.max(0, ms - elapsed);
      if (waitMs > 0) {
        await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, waitMs));
      }
      await new Promise<void>((resolveRaf) => requestAnimationFrame(() => resolveRaf()));
    },
    { ms: settleMs, firstFrameBudgetMs: timeoutMs },
  );
}

/** Captures all configured views in Playwright, diffs against baselines, and writes HTML/Markdown/PNG artifacts. */
export async function runPrGalleryCapture(
  options: PrGalleryCaptureOptions,
): Promise<PrGallerySummary> {
  await mkdir(options.outDir, { recursive: true });
  if (options.updateBaselines && options.baselineDir) {
    await mkdir(options.baselineDir, { recursive: true });
  }

  const browser = await chromium.launch(browserLaunchOptions(options.headless));
  const entries: PrGalleryCardEntry[] = [];

  try {
    for (const view of options.views) {
      const targetUrl = buildViewTargetUrl(options.baseUrl, view);
      options.log?.(`capturing ${view.id} (${view.viewport.width}x${view.viewport.height})...`);

      const context = await browser.newContext({
        viewport: view.viewport,
        deviceScaleFactor: view.deviceScaleFactor,
        isMobile: view.isMobile,
        hasTouch: view.hasTouch,
      });
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];

      try {
        const page = await context.newPage();
        page.on('pageerror', (err) => pageErrors.push(err.message));
        page.on('console', (msg) => {
          if (msg.type() === 'error') consoleErrors.push(msg.text());
        });

        const startedAt = performance.now();
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs });
        await waitForPageRender(page, options.settleMs, options.timeoutMs);
        const firstFrameMs = performance.now() - startedAt;

        const candidatePng = new Uint8Array(
          await page.screenshot({ type: 'png', animations: 'disabled' }),
        );
        const captureMs = performance.now() - startedAt;

        const candidateName = `${view.id}.candidate.png`;
        await writeFile(join(options.outDir, candidateName), candidatePng);

        const baselineFile = options.baselineDir
          ? join(options.baselineDir, `${view.id}.png`)
          : undefined;
        let baselinePng: Uint8Array | undefined;
        if (options.updateBaselines && baselineFile) {
          await writeFile(baselineFile, candidatePng);
          baselinePng = candidatePng;
        } else if (baselineFile && existsSync(baselineFile)) {
          baselinePng = new Uint8Array(await readFile(baselineFile));
        }

        const diff = compareGalleryImages({
          candidatePng,
          baselinePng: baselinePng ?? null,
          channelThreshold: options.channelThreshold,
          maxDiffRatio: options.maxDiffRatio,
        });

        let baselineImagePath: string | undefined;
        if (baselinePng) {
          baselineImagePath = `${view.id}.baseline.png`;
          await writeFile(join(options.outDir, baselineImagePath), baselinePng);
        }

        let diffImagePath: string | undefined;
        if (diff.diffPng) {
          diffImagePath = `${view.id}.diff.png`;
          await writeFile(join(options.outDir, diffImagePath), diff.diffPng);
        }

        entries.push({
          view,
          candidateImagePath: candidateName,
          ...(baselineImagePath ? { baselineImagePath } : {}),
          ...(diffImagePath ? { diffImagePath } : {}),
          ...(options.embedHtml ? { candidateDataUri: toPngDataUri(candidatePng) } : {}),
          ...(options.embedHtml && baselinePng
            ? { baselineDataUri: toPngDataUri(baselinePng) }
            : {}),
          ...(options.embedHtml && diff.diffPng ? { diffDataUri: toPngDataUri(diff.diffPng) } : {}),
          diff,
          consoleErrors,
          pageErrors,
          captureMs,
          firstFrameMs,
        });
      } finally {
        await context.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const passed = entries.every(
    (e) =>
      e.diff.passed &&
      !e.diff.uniformFrameRejected &&
      !e.diff.dimensionMismatch &&
      (e.pageErrors?.length ?? 0) === 0,
  );

  const summary: PrGallerySummary = {
    ...(options.title !== undefined ? { title: options.title } : {}),
    baseUrl: options.baseUrl,
    ...(options.commitSha !== undefined ? { commitSha: options.commitSha } : {}),
    ...(options.prNumber !== undefined ? { prNumber: options.prNumber } : {}),
    generatedAt: new Date().toISOString(),
    passed,
    entries,
  };

  await writeFile(join(options.outDir, 'gallery.html'), renderPrGalleryHtml(summary), 'utf8');
  await writeFile(join(options.outDir, 'summary.md'), renderPrGalleryMarkdown(summary), 'utf8');
  await writeFile(
    join(options.outDir, 'summary.json'),
    `${JSON.stringify(
      {
        ...summary,
        entries: summary.entries.map((entry) => ({
          view: entry.view,
          candidateImagePath: entry.candidateImagePath,
          baselineImagePath: entry.baselineImagePath,
          diffImagePath: entry.diffImagePath,
          diff: { ...entry.diff, diffPng: undefined },
          consoleErrors: entry.consoleErrors,
          pageErrors: entry.pageErrors,
          captureMs: entry.captureMs,
          firstFrameMs: entry.firstFrameMs,
        })),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  return summary;
}
