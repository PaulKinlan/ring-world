import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decodePng } from '../../visual/png.ts';
import {
  buildShotUrl,
  resolveVisualFirstFrameTimeoutMs,
  VISUAL_GOTO_TIMEOUT_MS,
  VISUAL_SCREENSHOT_OPTIONS,
  visualLaunchSettings,
} from '../../visual/runner.ts';
import { formatAdapter, isSoftwareAdapter } from '../compare.ts';
import { REPO_ROOT } from '../discover.ts';
import { browserLaunchOptions, type ShotReadyResult } from '../runner.ts';
import { startPrebundledBenchServer } from '../server.ts';
import type { BenchScene } from '../types.ts';
import {
  evaluateGalleryCapture,
  readGalleryBaselineManifest,
  writeGalleryBaseline,
} from './diff.ts';
import { GALLERY_ENTRIES } from './manifest.ts';
import { buildGalleryHtmlReport, buildGalleryMarkdownSummary } from './report.ts';
import { resolveGalleryEntryFacts, verifyGalleryEntryFacts } from './resolve.ts';
import {
  GALLERY_SCHEMA_VERSION,
  type GalleryCaptureMode,
  type GalleryEntry,
  type GalleryRunReport,
  type GallerySubset,
  type GalleryViewResult,
} from './types.ts';
import { buildCoverageMatrix, selectGalleryEntries } from './validate.ts';

interface GalleryCapturedFrame {
  readonly pngBytes: Uint8Array;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly firstFrameMs: number | null;
  readonly captureMs: number;
}

export type GalleryFrameCapturer = (
  entry: GalleryEntry,
  mode: GalleryCaptureMode,
) => Promise<GalleryCapturedFrame>;

export interface RunGalleryOptions {
  readonly mode?: GalleryCaptureMode;
  readonly subset?: GallerySubset | 'custom';
  readonly ids?: readonly string[];
  readonly tags?: readonly string[];
  readonly updateBaselines?: boolean;
  readonly reason?: string;
  readonly allowHardwareForSoftware?: boolean;
  readonly outDir?: string;
  readonly baselinesDir?: string;
  readonly repoRoot?: string;
  readonly entries?: readonly GalleryEntry[];
  readonly capturer?: GalleryFrameCapturer;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
}

function defaultGalleryOutDir(mode: GalleryCaptureMode, repoRoot = REPO_ROOT): string {
  return resolve(repoRoot, '.logs', 'bench', 'gallery', mode);
}

function defaultGalleryBaselinesDir(mode: GalleryCaptureMode, repoRoot = REPO_ROOT): string {
  return resolve(repoRoot, '.logs', 'bench', 'gallery', 'baselines', mode);
}

function buildRerunCommand(entryId: string, mode: GalleryCaptureMode): string {
  return `node tools/bench/src/gallery/cli.ts --id ${entryId} --mode ${mode}`;
}

function readGitProvenance(repoRoot: string): { readonly gitSha: string; readonly branch: string } {
  try {
    const gitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();
    return { gitSha: gitSha || 'unknown', branch: branch || 'detached' };
  } catch {
    return { gitSha: 'unknown', branch: 'unknown' };
  }
}

function toBenchSceneStub(entry: GalleryEntry): BenchScene {
  return {
    id: entry.id,
    description: entry.title,
    address: entry.playableUrl,
    quality: entry.quality,
    durationS: 2,
    flags: entry.flags,
    viewport: entry.viewport,
    keyframes: [
      {
        atS: 0,
        pos: { ts0: 0, s: 0, u: 0, h: entry.camera.altM },
        look: [(entry.camera.yawDeg * Math.PI) / 180, (entry.camera.pitchDeg * Math.PI) / 180],
      },
    ],
  };
}

/** Runs browser captures via Playwright lazily (never loaded on off-GPU `--list`/`--check`). */
async function withPlaywrightCapturer(
  mode: GalleryCaptureMode,
  repoRoot: string,
  firstEntryViewport: { readonly width: number; readonly height: number },
  run: (capture: GalleryFrameCapturer) => Promise<void>,
): Promise<void> {
  const { chromium } = await import('playwright');
  const launch = visualLaunchSettings(mode);
  const server = await startPrebundledBenchServer(repoRoot, { tempPrefix: 'arcward-gallery-' });
  const headless = mode === 'hardware' ? process.platform === 'darwin' : true;
  const browser = await chromium.launch(browserLaunchOptions(headless, launch.args));
  const firstFrameTimeoutMs = resolveVisualFirstFrameTimeoutMs(mode);

  try {
    const context = await browser.newContext({
      viewport: { width: firstEntryViewport.width, height: firstEntryViewport.height },
      deviceScaleFactor: 1,
    });

    const capture: GalleryFrameCapturer = async (entry) => {
      const page = await context.newPage();
      const started = performance.now();
      const pageErrors: string[] = [];
      const onErr = (err: Error) => pageErrors.push(err.message);
      page.on('pageerror', onErr);
      try {
        await page.setViewportSize({
          width: entry.viewport.width,
          height: entry.viewport.height,
        });
        const scene = toBenchSceneStub(entry);
        const targetUrl = buildShotUrl(
          server.url,
          scene,
          entry.quality,
          entry.captureConditions.settleMs,
          true,
          firstFrameTimeoutMs,
        );
        await page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: VISUAL_GOTO_TIMEOUT_MS,
        });
        await page.waitForFunction(
          () => Boolean((globalThis as { __arcwardShotReady?: unknown }).__arcwardShotReady),
          undefined,
          { timeout: VISUAL_GOTO_TIMEOUT_MS },
        );
        const ready = await page.evaluate(
          () =>
            (globalThis as { __arcwardShotReady?: Promise<ShotReadyResult> }).__arcwardShotReady,
        );
        if (!ready) {
          throw new Error(`__arcwardShotReady not initialized on ${entry.id}`);
        }
        if (ready.errors.length > 0 || pageErrors.length > 0) {
          throw new Error([...ready.errors, ...pageErrors].join('; '));
        }
        if (ready.firstFrameMs === null) {
          throw new Error(`first frame timeout on ${entry.id}`);
        }
        const pngBytes = new Uint8Array(await page.screenshot(VISUAL_SCREENSHOT_OPTIONS));
        return {
          pngBytes,
          adapter: formatAdapter(ready.adapter),
          isSoftwareAdapter: ready.isSoftwareAdapter || isSoftwareAdapter(ready.adapter),
          firstFrameMs: ready.firstFrameMs,
          captureMs: performance.now() - started,
        };
      } finally {
        page.off('pageerror', onErr);
        await page.close().catch(() => {});
      }
    };

    await run(capture);
  } finally {
    await browser.close();
    await server.close();
  }
}

/**
 * Executes gallery verification/capture for the selected subset/IDs, validates deterministic
 * world expectations independently of pixel diffs, and writes JSON, Markdown, and HTML reports.
 */
export async function runGallerySuite(options: RunGalleryOptions = {}): Promise<{
  readonly report: GalleryRunReport;
  readonly htmlPath: string;
  readonly jsonPath: string;
  readonly markdownPath: string;
}> {
  const started = performance.now();
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const mode: GalleryCaptureMode = options.mode ?? 'software';
  const subset = options.subset ?? (options.ids ? 'custom' : 'pilot');
  const outDir = options.outDir ?? defaultGalleryOutDir(mode, repoRoot);
  const baselinesDir = options.baselinesDir ?? defaultGalleryBaselinesDir(mode, repoRoot);
  const allEntries = options.entries ?? GALLERY_ENTRIES;
  const selected = selectGalleryEntries(allEntries, {
    subset,
    ...(options.ids ? { ids: options.ids } : {}),
    ...(options.tags ? { tags: options.tags } : {}),
  });
  const selectedIds = new Set(selected.map((e) => e.id));
  const skippedIds = allEntries.filter((e) => !selectedIds.has(e.id)).map((e) => e.id);
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));

  await mkdir(outDir, { recursive: true });
  const provenance = readGitProvenance(repoRoot);
  const baselineManifest = await readGalleryBaselineManifest(baselinesDir);
  const results: GalleryViewResult[] = [];

  const execute = async (captureFn: GalleryFrameCapturer): Promise<void> => {
    for (const entry of selected) {
      log(`gallery: ${entry.id} (${mode}, ${entry.viewport.width}x${entry.viewport.height})`);
      const observedFacts = resolveGalleryEntryFacts(entry);
      const driftMismatches = verifyGalleryEntryFacts(entry, observedFacts);

      let frame: GalleryCapturedFrame;
      try {
        frame = await captureFn(entry, mode);
      } catch (err) {
        results.push({
          id: entry.id,
          title: entry.title,
          worldGroupId: entry.worldGroupId,
          tags: entry.tags,
          playableUrl: entry.playableUrl,
          rerunCommand: buildRerunCommand(entry.id, mode),
          status: 'capture-error',
          passed: false,
          width: entry.viewport.width,
          height: entry.viewport.height,
          adapter: 'unknown',
          isSoftwareAdapter: mode === 'software',
          firstFrameMs: null,
          captureMs: 0,
          expectedFacts: entry.expectations,
          observedFacts,
          driftMismatches,
          message: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const decoded = decodePng(frame.pngBytes);
      const currentName = `${entry.id}.current.png`;
      await writeFile(join(outDir, currentName), frame.pngBytes);

      if (options.updateBaselines) {
        if (driftMismatches.length > 0) {
          results.push({
            id: entry.id,
            title: entry.title,
            worldGroupId: entry.worldGroupId,
            tags: entry.tags,
            playableUrl: entry.playableUrl,
            rerunCommand: buildRerunCommand(entry.id, mode),
            status: 'world-drift',
            passed: false,
            width: decoded.width,
            height: decoded.height,
            adapter: frame.adapter,
            isSoftwareAdapter: frame.isSoftwareAdapter,
            firstFrameMs: frame.firstFrameMs,
            captureMs: frame.captureMs,
            expectedFacts: entry.expectations,
            observedFacts,
            driftMismatches,
            currentPath: currentName,
            message: `Refused baseline update because world/camera drift occurred (${driftMismatches.map((m) => m.field).join(', ')})`,
          });
          continue;
        }
        await writeGalleryBaseline({
          baselinesDir,
          entry,
          facts: observedFacts,
          pngBytes: frame.pngBytes,
          width: decoded.width,
          height: decoded.height,
          mode,
          gitSha: provenance.gitSha,
          adapter: frame.adapter,
          isSoftwareAdapter: frame.isSoftwareAdapter,
          reason: options.reason ?? '',
          ...(options.allowHardwareForSoftware !== undefined
            ? { allowHardwareForSoftware: options.allowHardwareForSoftware }
            : {}),
          ...(options.now ? { now: options.now() } : {}),
        });
        const baselineName = `${entry.id}.baseline.png`;
        await writeFile(join(outDir, baselineName), frame.pngBytes);
        results.push({
          id: entry.id,
          title: entry.title,
          worldGroupId: entry.worldGroupId,
          tags: entry.tags,
          playableUrl: entry.playableUrl,
          rerunCommand: buildRerunCommand(entry.id, mode),
          status: 'updated',
          passed: true,
          width: decoded.width,
          height: decoded.height,
          adapter: frame.adapter,
          isSoftwareAdapter: frame.isSoftwareAdapter,
          firstFrameMs: frame.firstFrameMs,
          captureMs: frame.captureMs,
          diffPixels: 0,
          totalPixels: decoded.width * decoded.height,
          diffRatio: 0,
          meanAbsDiff: 0,
          meanLumaDelta: 0,
          maxChannelDelta: 0,
          expectedFacts: entry.expectations,
          observedFacts,
          driftMismatches: [],
          currentPath: currentName,
          baselinePath: baselineName,
        });
        continue;
      }

      const baselineRepoPath = join(baselinesDir, `${entry.id}.png`);
      const baselineBytes = existsSync(baselineRepoPath)
        ? new Uint8Array(await readFile(baselineRepoPath))
        : null;
      const baselineName = baselineBytes ? `${entry.id}.baseline.png` : undefined;
      if (baselineBytes && baselineName) {
        await writeFile(join(outDir, baselineName), baselineBytes);
      }

      const evalRes = evaluateGalleryCapture({
        entry,
        candidatePng: frame.pngBytes,
        baselinePng: baselineBytes,
        baselinePath: baselineRepoPath,
        mode,
        adapter: frame.adapter,
        isSoftwareAdapter: frame.isSoftwareAdapter,
        baselineManifest,
        driftMismatches,
      });

      let diffName: string | undefined;
      if (evalRes.diffPng) {
        diffName = `${entry.id}.diff.png`;
        await writeFile(join(outDir, diffName), evalRes.diffPng);
      }

      results.push({
        id: entry.id,
        title: entry.title,
        worldGroupId: entry.worldGroupId,
        tags: entry.tags,
        playableUrl: entry.playableUrl,
        rerunCommand: buildRerunCommand(entry.id, mode),
        status: evalRes.status,
        passed: evalRes.passed,
        width: decoded.width,
        height: decoded.height,
        adapter: frame.adapter,
        isSoftwareAdapter: frame.isSoftwareAdapter,
        firstFrameMs: frame.firstFrameMs,
        captureMs: frame.captureMs,
        ...(evalRes.diffPixels !== undefined ? { diffPixels: evalRes.diffPixels } : {}),
        ...(evalRes.totalPixels !== undefined ? { totalPixels: evalRes.totalPixels } : {}),
        ...(evalRes.diffRatio !== undefined ? { diffRatio: evalRes.diffRatio } : {}),
        ...(evalRes.meanAbsDiff !== undefined ? { meanAbsDiff: evalRes.meanAbsDiff } : {}),
        ...(evalRes.meanLumaDelta !== undefined ? { meanLumaDelta: evalRes.meanLumaDelta } : {}),
        ...(evalRes.maxChannelDelta !== undefined
          ? { maxChannelDelta: evalRes.maxChannelDelta }
          : {}),
        expectedFacts: entry.expectations,
        observedFacts,
        driftMismatches,
        currentPath: currentName,
        ...(baselineName ? { baselinePath: baselineName } : {}),
        ...(diffName ? { diffPath: diffName } : {}),
        ...(evalRes.message ? { message: evalRes.message } : {}),
      });
    }
  };

  if (options.capturer) {
    await execute(options.capturer);
  } else {
    const firstViewport = selected[0]?.viewport ?? { width: 1280, height: 720 };
    await withPlaywrightCapturer(mode, repoRoot, firstViewport, execute);
  }

  const passedCount = results.filter((r) => r.passed).length;
  const missingCount = results.filter((r) => r.status === 'missing-baseline').length;
  const failedCount = results.filter((r) => !r.passed && r.status !== 'missing-baseline').length;
  const firstAdapter = results.find((r) => r.adapter !== 'unknown');

  const report: GalleryRunReport = {
    v: GALLERY_SCHEMA_VERSION,
    generatedAt: (options.now ? options.now() : new Date()).toISOString(),
    gitSha: provenance.gitSha,
    branch: provenance.branch,
    mode,
    subset,
    adapter: firstAdapter?.adapter ?? 'unknown',
    isSoftwareAdapter: firstAdapter?.isSoftwareAdapter ?? mode === 'software',
    elapsedMs: performance.now() - started,
    distinctWorldCount: new Set(selected.map((e) => e.worldGroupId)).size,
    passedCount,
    failedCount,
    missingCount,
    skippedCount: skippedIds.length,
    passed: failedCount === 0 && missingCount === 0,
    coverage: buildCoverageMatrix(allEntries),
    views: results,
    skippedIds,
  };

  const jsonPath = join(outDir, 'report.json');
  const htmlPath = join(outDir, 'index.html');
  const markdownPath = join(outDir, 'summary.md');

  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(htmlPath, buildGalleryHtmlReport(report));
  await writeFile(markdownPath, buildGalleryMarkdownSummary(report));

  return { report, htmlPath, jsonPath, markdownPath };
}
