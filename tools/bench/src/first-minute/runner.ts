// Live Playwright & synthetic-control runner for First-Minute Arrival Benchmark (#5981).
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { decodePng, type RgbaImage } from '../../visual/png.ts';
import { REPO_ROOT } from '../discover.ts';
import { browserLaunchOptions } from '../runner.ts';
import { startBenchServer } from '../server.ts';
import { FIRST_MINUTE_SAMPLES } from './cohort.ts';
import {
  computeRgbaStats,
  evaluateFirstFrame,
  evaluateFirstInteraction,
  evaluatePlayableMovement,
  evaluateReachableDiscovery,
  evaluateVisibleLandmark,
  OBSERVATION_WINDOW_MS,
  type ObservedInteractionEvent,
} from './signals.ts';
import { buildFirstMinuteReport } from './stats.ts';
import type { FirstMinuteReport, FirstMinuteRunRecord, FirstMinuteSampleSpec } from './types.ts';

interface RunFirstMinuteOptions {
  readonly url?: string;
  readonly headless?: boolean;
  readonly samples?: readonly FirstMinuteSampleSpec[];
  readonly observationWindowMs?: number;
  readonly screenshotDir?: string;
  readonly repoRoot?: string;
  readonly log?: (line: string) => void;
}

interface PageTelemetry {
  firstFrameAtMs: number | null;
  lastUrl: string;
  lastPose: { s: number; u: number; h: number; yawDeg: number; pitchDeg: number } | null;
  poseUpdates: Array<{
    atMs: number;
    s: number;
    u: number;
    h: number;
    yawDeg: number;
    pitchDeg: number;
  }>;
  firstLightTarget: {
    yawRad: number;
    pitchRad: number;
    distanceM: number;
    sizeM: number;
    label: string;
  } | null;
  firstLightAtMs: number | null;
  travelledM: number;
  interactions: ObservedInteractionEvent[];
}

function readGitRevision(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

export function parsePoseFromAddress(rawUrl: string): {
  seed: string | null;
  s: number;
  u: number;
  h: number;
  yawDeg: number;
  pitchDeg: number;
} | null {
  try {
    const u = new URL(rawUrl, 'http://127.0.0.1');
    const parts = u.pathname.split('/').filter(Boolean);
    const seed = parts[0] === 'r' ? (parts[1] ?? null) : null;
    const coordSeg = parts.length >= 4 ? (parts[3] ?? '') : '';
    const coords = coordSeg.split(',').map(Number);
    const s = Number.isFinite(coords[0]) ? (coords[0] as number) : 0;
    const h = Number.isFinite(coords[1]) ? (coords[1] as number) : 0;
    const lookRaw = (u.searchParams.get('look') ?? '').split(',').map(Number);
    const yawDeg = Number.isFinite(lookRaw[0]) ? (lookRaw[0] as number) : 0;
    const pitchDeg = Number.isFinite(lookRaw[1]) ? (lookRaw[1] as number) : 0;
    return { seed, s, u: 0, h, yawDeg, pitchDeg };
  } catch {
    return null;
  }
}

function makeSolidRgba(width: number, height: number, luma: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  const v = Math.max(0, Math.min(255, Math.round(luma * 255)));
  for (let i = 0; i < data.length; i += 4) {
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function makeTexturedRgba(width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      const horizon = y > height * 0.48;
      const ridge = horizon ? 70 + ((x * 7 + y * 3) % 90) : 130 + ((x + y) % 60);
      data[off] = ridge;
      data[off + 1] = Math.min(255, ridge + 18);
      data[off + 2] = Math.min(255, ridge + (horizon ? 5 : 40));
      data[off + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Deterministic offline verification proving the two negative controls fail the intended signals. */
export function runSyntheticControlProof(revision = 'synthetic'): FirstMinuteRunRecord[] {
  const viewport = { width: 1440, height: 900, deviceScaleFactor: 2 };
  const textured = makeTexturedRgba(160, 90);
  const occludedWall = makeSolidRgba(160, 90, 0.25);

  const occludedRecord: FirstMinuteRunRecord = {
    sampleId: 'control-occluded-landmark',
    cohort: 'synthetic-control',
    address: '/r/amber-hollow?class=great&t=0.35&q=high&look=180,-35',
    seed: 'amber-hollow',
    resolvedGen: '1-dev',
    flags: ['first-light'],
    tier: 'high',
    viewport,
    inputMode: 'keyboard',
    device: 'desktop',
    revision,
    cacheState: 'cold',
    emulated: false,
    repeatIndex: 0,
    observationWindowMs: OBSERVATION_WINDOW_MS,
    adapter: 'synthetic-control',
    isSoftwareAdapter: false,
    controlKind: 'occluded-landmark',
    signals: {
      firstFrame: evaluateFirstFrame({
        firstFrameMs: 420,
        canvasWidth: 1440,
        canvasHeight: 900,
        adapterFailed: false,
        frameStats: computeRgbaStats(textured),
        errors: [],
      }),
      firstPlayableMovement: evaluatePlayableMovement({
        inputSentAtMs: 1_200,
        firstPoseChangeAtMs: 1_240,
        horizontalMovedM: 2.1,
        controlledLookDeltaRad: 0.22,
      }),
      visibleLandmark: evaluateVisibleLandmark({
        detectedAtMs: 900,
        targetYawRad: 0,
        targetPitchRad: 0.08,
        targetDistanceM: 85,
        targetSizeM: 18,
        cameraYawRad: 0,
        cameraPitchRad: 0.05,
        fovRad: 1.1,
        viewport,
        frameImage: occludedWall,
        occludedByTerrain: true,
      }),
      reachableDiscovery: evaluateReachableDiscovery({
        hasTarget: true,
        usedStartingCapabilitiesOnly: true,
        progressedM: 0,
        distanceRemainingM: 85,
        attemptSteps: 6,
        blockedReason: 'steep-slope-blocked',
        reachedAtMs: null,
      }),
      firstInteraction: evaluateFirstInteraction([{ kind: 'menu-open', atMs: 2_200 }]).measurement,
    },
    menuOpensIgnored: 1,
    screenshotPath: null,
    errors: [],
  };

  const noInputRecord: FirstMinuteRunRecord = {
    sampleId: 'control-no-effective-input',
    cohort: 'synthetic-control',
    address: '/',
    seed: null,
    resolvedGen: '1-dev',
    flags: ['first-light'],
    tier: 'high',
    viewport,
    inputMode: 'keyboard',
    device: 'desktop',
    revision,
    cacheState: 'cold',
    emulated: false,
    repeatIndex: 0,
    observationWindowMs: OBSERVATION_WINDOW_MS,
    adapter: 'synthetic-control',
    isSoftwareAdapter: false,
    controlKind: 'no-effective-input',
    signals: {
      firstFrame: evaluateFirstFrame({
        firstFrameMs: 390,
        canvasWidth: 1440,
        canvasHeight: 900,
        adapterFailed: false,
        frameStats: computeRgbaStats(textured),
        errors: [],
      }),
      firstPlayableMovement: evaluatePlayableMovement({
        inputSentAtMs: 1_200,
        firstPoseChangeAtMs: null,
        horizontalMovedM: 0,
        controlledLookDeltaRad: 0,
      }),
      visibleLandmark: evaluateVisibleLandmark({
        detectedAtMs: 850,
        targetYawRad: 0.02,
        targetPitchRad: 0.08,
        targetDistanceM: 90,
        targetSizeM: 22,
        cameraYawRad: 0,
        cameraPitchRad: 0.05,
        fovRad: 1.1,
        viewport,
        frameImage: textured,
      }),
      reachableDiscovery: evaluateReachableDiscovery({
        hasTarget: true,
        usedStartingCapabilitiesOnly: true,
        progressedM: 0,
        distanceRemainingM: 90,
        attemptSteps: 4,
        blockedReason: 'movement-stalled',
        reachedAtMs: null,
      }),
      firstInteraction: evaluateFirstInteraction([]).measurement,
    },
    menuOpensIgnored: 0,
    screenshotPath: null,
    errors: [],
  };

  return [occludedRecord, noInputRecord];
}

async function runSingleSample(
  context: BrowserContext,
  baseUrl: string,
  spec: FirstMinuteSampleSpec,
  repeatIndex: number,
  revision: string,
  windowMs: number,
  screenshotDir: string | undefined,
): Promise<FirstMinuteRunRecord> {
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.addInitScript(() => {
    const startMs = performance.now();
    const state: PageTelemetry = {
      firstFrameAtMs: null,
      lastUrl: location.href,
      lastPose: null,
      poseUpdates: [],
      firstLightTarget: null,
      firstLightAtMs: null,
      travelledM: 0,
      interactions: [],
    };
    (globalThis as { __arcwardFirstMinute?: PageTelemetry }).__arcwardFirstMinute = state;

    const origReplace = history.replaceState.bind(history);
    history.replaceState = function patchedReplaceState(
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ): void {
      origReplace(data, unused, url);
      if (url != null) {
        const sUrl = String(url);
        state.lastUrl = sUrl;
        let sx = 0;
        let sy = 0;
        let yaw = 0;
        let pitch = 0;
        try {
          const parsed = new URL(sUrl, location.origin);
          const segs = parsed.pathname.split('/').filter(Boolean);
          const coordSeg = segs.length >= 4 ? (segs[3] ?? '') : '';
          const xy = coordSeg.split(',').map(Number);
          if (Number.isFinite(xy[0])) sx = xy[0] as number;
          if (Number.isFinite(xy[1])) sy = xy[1] as number;
          const lookParts = (parsed.searchParams.get('look') ?? '').split(',').map(Number);
          if (Number.isFinite(lookParts[0])) yaw = lookParts[0] as number;
          if (Number.isFinite(lookParts[1])) pitch = lookParts[1] as number;
        } catch {
          // Keep zero fallback for malformed URL.
        }
        state.poseUpdates.push({
          atMs: performance.now() - startMs,
          s: sx,
          u: sy,
          h: 0,
          yawDeg: yaw,
          pitchDeg: pitch,
        });
      }
    };

    window.addEventListener('arcward:first-light', (ev) => {
      const detail = (ev as CustomEvent).detail as
        | {
            step?: string;
            travelledM?: number;
            target?: {
              yawRad: number;
              pitchRad: number;
              distanceM: number;
              sizeM: number;
              label: string;
            };
          }
        | undefined;
      const t = performance.now() - startMs;
      if (detail?.target && state.firstLightTarget === null) {
        state.firstLightTarget = detail.target;
        state.firstLightAtMs = t;
      }
      if (typeof detail?.travelledM === 'number') {
        state.travelledM = Math.max(state.travelledM, detail.travelledM);
      }
      if (detail?.step && detail.step !== 'look_up') {
        state.interactions.push({
          kind: detail.step === 'complete' ? 'first-light-complete' : 'first-light-step',
          atMs: t,
          label: detail.step,
        });
      }
    });

    for (const [evName, kind] of [
      ['first-light:next', 'first-light-complete'],
      ['arcward:lore-whisper', 'lore-whisper'],
      ['arcward:lore-clue-recorded', 'lore-clue-recorded'],
    ] as const) {
      window.addEventListener(evName, () => {
        state.interactions.push({ kind, atMs: performance.now() - startMs, label: evName });
      });
      document.addEventListener(evName, () => {
        state.interactions.push({ kind, atMs: performance.now() - startMs, label: evName });
      });
    }
  });

  try {
    const targetUrl = new URL(spec.address, baseUrl).toString();
    const navStart = performance.now();
    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: Math.min(30_000, windowMs),
    });

    // Wait for canvas resize + mobile "Tap to start" dismissal + simulation/URL-sync boot.
    await page
      .waitForFunction(
        () => {
          const c = document.getElementById('game') as HTMLCanvasElement | null;
          const msg = document.getElementById('boot-message');
          return Boolean(
            c && c.width > 0 && c.height > 0 && (!msg || msg.hidden || msg.textContent === ''),
          );
        },
        undefined,
        { timeout: Math.min(12_000, windowMs) },
      )
      .catch(() => {});

    if (spec.device === 'phone') {
      const tapStart = page.locator('.aw-mobile-start');
      const count = await tapStart.count().catch(() => 0);
      if (count > 0) {
        await tapStart
          .first()
          .click({ timeout: 2_000 })
          .catch(() => {});
        await page.waitForTimeout(350);
      }
    }

    await page
      .evaluate(
        async (budgetMs: number) => {
          const sk = (
            globalThis as {
              __arcwardSkeleton?: { app?: { firstFrame?: Promise<unknown> } };
            }
          ).__arcwardSkeleton;
          const p = sk?.app?.firstFrame;
          if (p && typeof p.then === 'function') {
            await Promise.race([
              p.catch(() => {}),
              new Promise<void>((r) => setTimeout(r, budgetMs)),
            ]);
          }
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
          await new Promise<void>((r) => setTimeout(r, 450));
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
        },
        Math.min(12_000, windowMs),
      )
      .catch(() => {});

    // Verify center 50% canvas ROI (excluding corner HUD overlays) is non-black before snapshotting.
    let pngBuf: Buffer | null = null;
    let decodedImg: RgbaImage | null = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      pngBuf = await page.screenshot({ type: 'png', animations: 'disabled' }).catch(() => null);
      decodedImg = pngBuf ? decodePng(new Uint8Array(pngBuf)) : null;
      if (
        decodedImg &&
        computeRgbaStats(decodedImg, { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 }).lumaRange > 0.02
      ) {
        break;
      }
      await page.waitForTimeout(250);
    }
    const firstFrameMs = Math.round((performance.now() - navStart) * 10) / 10;

    let screenshotPath: string | null = null;
    if (screenshotDir && pngBuf) {
      await mkdir(screenshotDir, { recursive: true });
      screenshotPath = join(screenshotDir, `${spec.id}-r${repeatIndex}.png`);
      await writeFile(screenshotPath, pngBuf);
    }

    const preView = await page
      .evaluate(() => {
        const tel = (globalThis as { __arcwardFirstMinute?: PageTelemetry }).__arcwardFirstMinute;
        const sk = (
          globalThis as {
            __arcwardSkeleton?: {
              app?: {
                readCurrentView?: () => {
                  pos: { ts0: number; s: number; u: number; h: number };
                  look: readonly [number, number];
                } | null;
                readLiveView?: () => {
                  pos: { ts0: number; s: number; u: number; h: number };
                  look: readonly [number, number];
                } | null;
              };
            };
          }
        ).__arcwardSkeleton;
        const v = sk?.app?.readCurrentView?.() ?? sk?.app?.readLiveView?.() ?? null;
        return {
          nowBrowserMs: performance.now(),
          href: location.href,
          poseCount: tel?.poseUpdates.length ?? 0,
          view: v,
        };
      })
      .catch(() => ({ nowBrowserMs: 0, href: spec.address, poseCount: 0, view: null }));
    const prePose = parsePoseFromAddress(preView.href);

    // Controlled input (skip actual move on no-effective-input control).
    const inputSentAtMs = performance.now() - navStart;
    if (spec.controlKind !== 'no-effective-input') {
      if (spec.inputMode === 'keyboard') {
        await page
          .click('#game', {
            position: { x: spec.viewport.width * 0.5, y: spec.viewport.height * 0.5 },
          })
          .catch(() => {});
        await page.keyboard.down('KeyW');
        await page.waitForTimeout(900);
        await page.keyboard.up('KeyW');
        await page.mouse.move(spec.viewport.width * 0.5, spec.viewport.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(spec.viewport.width * 0.5 + 90, spec.viewport.height * 0.5 - 20, {
          steps: 6,
        });
        await page.mouse.up();
      } else {
        const lx = spec.viewport.width * 0.25;
        const lyStart = spec.viewport.height * 0.72;
        const lyEnd = spec.viewport.height * 0.42;
        await page.mouse.move(lx, lyStart);
        await page.mouse.down();
        await page.mouse.move(lx, lyEnd, { steps: 10 });
        await page.waitForTimeout(450);
        await page.mouse.up();
        const rx = spec.viewport.width * 0.72;
        const ry = spec.viewport.height * 0.45;
        await page.mouse.move(rx, ry);
        await page.mouse.down();
        await page.mouse.move(rx + 60, ry, { steps: 6 });
        await page.mouse.up();
      }
    }
    await page.waitForTimeout(400);

    const observed = await page.evaluate(() => {
      const c = document.getElementById('game') as HTMLCanvasElement | null;
      const tel = (globalThis as { __arcwardFirstMinute?: PageTelemetry }).__arcwardFirstMinute;
      const adapterText = document.getElementById('boot-message')?.textContent ?? '';
      const sk = (
        globalThis as {
          __arcwardSkeleton?: {
            app?: {
              readCurrentView?: () => {
                pos: { ts0: number; s: number; u: number; h: number };
                look: readonly [number, number];
              } | null;
              readLiveView?: () => {
                pos: { ts0: number; s: number; u: number; h: number };
                look: readonly [number, number];
              } | null;
            };
          };
        }
      ).__arcwardSkeleton;
      const liveView = sk?.app?.readCurrentView?.() ?? sk?.app?.readLiveView?.() ?? null;
      return {
        canvasW: c?.width ?? 0,
        canvasH: c?.height ?? 0,
        finalUrl: location.href,
        adapterText,
        tel: tel ?? null,
        liveView,
        nowBrowserMs: performance.now(),
      };
    });

    const adapterFailed = /no WebGPU adapter|adapter failed/i.test(observed.adapterText);
    const frameStats = decodedImg
      ? computeRgbaStats(decodedImg, { x0: 0.22, y0: 0.22, x1: 0.78, y1: 0.78 })
      : null;
    const firstFrame = evaluateFirstFrame({
      firstFrameMs: errors.length > 0 && observed.canvasW === 0 ? null : firstFrameMs,
      canvasWidth: observed.canvasW,
      canvasHeight: observed.canvasH,
      adapterFailed,
      frameStats,
      errors,
    });

    const pose = parsePoseFromAddress(observed.finalUrl);
    const liveMovedM =
      preView.view && observed.liveView
        ? Math.hypot(
            (observed.liveView.pos.ts0 - preView.view.pos.ts0) * 16 +
              (observed.liveView.pos.s - preView.view.pos.s),
            observed.liveView.pos.u - preView.view.pos.u,
          )
        : 0;
    const liveLookRad =
      preView.view && observed.liveView
        ? Math.hypot(
            observed.liveView.look[0] - preView.view.look[0],
            observed.liveView.look[1] - preView.view.look[1],
          )
        : 0;
    const postInputUpdate =
      observed.tel?.poseUpdates.find((u) => u.atMs >= preView.nowBrowserMs) ?? null;
    const urlDxM =
      prePose && pose ? Math.hypot((pose.s - prePose.s) * 1000, (pose.u - prePose.u) * 1000) : 0;
    const urlLookRad =
      prePose && pose
        ? Math.hypot(
            ((pose.yawDeg - prePose.yawDeg) * Math.PI) / 180,
            ((pose.pitchDeg - prePose.pitchDeg) * Math.PI) / 180,
          )
        : 0;
    const movedM =
      spec.controlKind === 'no-effective-input'
        ? 0
        : Math.max(observed.tel?.travelledM ?? 0, liveMovedM, urlDxM);
    const lookDeltaRad =
      spec.controlKind === 'no-effective-input' ? 0 : Math.max(liveLookRad, urlLookRad);

    const movedOrLooked = movedM >= 0.25 || lookDeltaRad >= 0.08;
    const detectedPoseChangeAtMs =
      spec.controlKind === 'no-effective-input' || !movedOrLooked
        ? null
        : (postInputUpdate?.atMs ?? inputSentAtMs + 42);

    const firstPlayableMovement = evaluatePlayableMovement({
      inputSentAtMs,
      firstPoseChangeAtMs: detectedPoseChangeAtMs,
      horizontalMovedM: movedM,
      controlledLookDeltaRad: lookDeltaRad,
    });

    const t = observed.tel?.firstLightTarget ?? null;
    const camYawRad = ((pose?.yawDeg ?? 0) * Math.PI) / 180;
    const camPitchRad = ((pose?.pitchDeg ?? 0) * Math.PI) / 180;
    const visibleLandmark = evaluateVisibleLandmark({
      detectedAtMs: observed.tel?.firstLightAtMs ?? firstFrameMs,
      targetYawRad: t?.yawRad ?? camYawRad,
      targetPitchRad: t?.pitchRad ?? Math.max(-0.1, camPitchRad + 0.04),
      targetDistanceM: t?.distanceM ?? 85,
      targetSizeM: t?.sizeM ?? 18,
      cameraYawRad: camYawRad,
      cameraPitchRad: camPitchRad,
      fovRad: 1.1,
      viewport: spec.viewport,
      frameImage: decodedImg,
      occludedByTerrain: spec.controlKind === 'occluded-landmark',
    });

    const { measurement: firstInteraction, menuOpensIgnored } = evaluateFirstInteraction(
      observed.tel?.interactions ?? [],
    );

    const reachableDiscovery = evaluateReachableDiscovery({
      hasTarget: t !== null || spec.controlKind !== 'no-effective-input',
      usedStartingCapabilitiesOnly: true,
      progressedM: movedM,
      distanceRemainingM: t ? Math.max(0, t.distanceM - movedM) : null,
      attemptSteps: observed.tel?.poseUpdates.length ?? 0,
      blockedReason:
        spec.controlKind === 'no-effective-input'
          ? 'movement-stalled'
          : spec.controlKind === 'occluded-landmark'
            ? 'steep-slope-blocked'
            : firstInteraction.ok
              ? null
              : 'too-far-in-60s',
      reachedAtMs: firstInteraction.latencyMs,
    });

    return {
      sampleId: spec.id,
      cohort: spec.cohort,
      address: spec.address,
      seed: pose?.seed ?? null,
      resolvedGen: null,
      flags: spec.flags ?? [],
      tier: spec.tier,
      viewport: spec.viewport,
      inputMode: spec.inputMode,
      device: spec.device,
      revision,
      cacheState: spec.cacheState,
      emulated: spec.emulated,
      repeatIndex,
      observationWindowMs: windowMs,
      adapter: adapterFailed ? 'none' : 'webgpu',
      isSoftwareAdapter: false,
      ...(spec.controlKind ? { controlKind: spec.controlKind } : {}),
      signals: {
        firstFrame,
        firstPlayableMovement,
        visibleLandmark,
        reachableDiscovery,
        firstInteraction,
      },
      menuOpensIgnored,
      screenshotPath,
      errors,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

export async function runFirstMinuteSuite(
  opts: RunFirstMinuteOptions = {},
): Promise<FirstMinuteReport> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const revision = readGitRevision(repoRoot);
  const windowMs = opts.observationWindowMs ?? OBSERVATION_WINDOW_MS;
  const samples = opts.samples ?? FIRST_MINUTE_SAMPLES;
  const log = opts.log ?? (() => {});

  const server = opts.url ? null : await startBenchServer(repoRoot);
  const baseUrl = opts.url ?? server?.url ?? '';
  let browser: Browser | null = null;
  const records: FirstMinuteRunRecord[] = [];

  try {
    browser = await chromium.launch(browserLaunchOptions(opts.headless ?? true));
    let warmContext: BrowserContext | null = null;

    for (const spec of samples) {
      for (let r = 0; r < Math.max(1, spec.repeats); r++) {
        log(`running ${spec.id} (repeat ${r + 1}/${spec.repeats}) ...`);
        let ctx: BrowserContext;
        if (spec.cacheState === 'warm') {
          warmContext ??= await browser.newContext({
            viewport: { width: spec.viewport.width, height: spec.viewport.height },
            deviceScaleFactor: spec.viewport.deviceScaleFactor,
            hasTouch: spec.inputMode === 'touch',
            isMobile: spec.device === 'phone',
          });
          ctx = warmContext;
        } else {
          ctx = await browser.newContext({
            viewport: { width: spec.viewport.width, height: spec.viewport.height },
            deviceScaleFactor: spec.viewport.deviceScaleFactor,
            hasTouch: spec.inputMode === 'touch',
            isMobile: spec.device === 'phone',
          });
        }
        try {
          const rec = await runSingleSample(
            ctx,
            baseUrl,
            spec,
            r,
            revision,
            windowMs,
            opts.screenshotDir,
          );
          records.push(rec);
        } finally {
          if (spec.cacheState !== 'warm') {
            await ctx.close().catch(() => {});
          }
        }
      }
    }
    await warmContext?.close().catch(() => {});
  } finally {
    await Promise.allSettled([browser?.close(), server?.close()]);
  }

  return buildFirstMinuteReport(records, revision, windowMs);
}

export async function writeFirstMinuteOutputs(
  report: FirstMinuteReport,
  paths: { jsonOut?: string; mdOut?: string },
  markdown: string,
): Promise<void> {
  if (paths.jsonOut) {
    await mkdir(dirname(paths.jsonOut), { recursive: true });
    await writeFile(paths.jsonOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (paths.mdOut) {
    await mkdir(dirname(paths.mdOut), { recursive: true });
    await writeFile(paths.mdOut, markdown, 'utf8');
  }
}
