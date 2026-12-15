import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseVisualArgs } from './cli.ts';
import {
  assertNonUniformCapture,
  compareRgba,
  decodePng,
  encodePng,
  inspectUniformFrame,
  type RgbaImage,
} from './png.ts';
import { buildComparisonHtml } from './report.ts';
import {
  buildShotUrl,
  CORE_REFERENCE_VIEW_IDS,
  captureSettledShot,
  defaultBaselinesDir,
  discoverReferenceScenes,
  filterRunnableReferenceScenes,
  formatSceneErrorLog,
  modeSettings,
  resolveVisualConcurrency,
  resolveVisualFirstFrameTimeoutMs,
  resolveVisualSettleMs,
  runVisualSuite,
  shouldRetryVisualCapture,
  softwareBaselineSkipReason,
  VISUAL_GOTO_TIMEOUT_MS,
  VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS,
  VISUAL_SCREENSHOT_OPTIONS,
  VISUAL_SCREENSHOT_TIMEOUT_MS,
  VISUAL_SETTLE_BUDGET_MS,
  VISUAL_SOFTWARE_FIRST_FRAME_RETRIES,
  VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS,
  visualLaunchSettings,
  visualSuiteTimeoutMs,
} from './runner.ts';
import { resolveVisualModelAsset, startVisualServer } from './server.ts';

function solidImage(width: number, height: number, r: number, g: number, b: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

describe('bench visual unit helpers', () => {
  it('round-trips RGBA images through PNG encode/decode and highlights diffs', () => {
    const base = solidImage(16, 12, 60, 120, 200);
    const decoded = decodePng(encodePng(base));
    expect(decoded.width).toBe(16);
    expect(decoded.height).toBe(12);
    expect(decoded.data).toEqual(base.data);

    const same = compareRgba(decoded, base);
    expect(same.passed).toBe(true);
    expect(same.diffPixels).toBe(0);
    expect(same.diffRatio).toBe(0);

    const changed = solidImage(16, 12, 60, 120, 200);
    for (let p = 0; p < 16; p++) {
      changed.data[p * 4] = 240;
    }
    const diff = compareRgba(changed, base, { channelThreshold: 10, maxDiffRatio: 0.05 });
    expect(diff.passed).toBe(false);
    expect(diff.diffPixels).toBe(16);
    expect(diff.maxChannelDiff).toBe(180);
    expect(diff.diffImage.data[0]).toBe(255);
  });

  it('rejects solid black or single-colour compositor captures before compare or --update (#5355)', () => {
    const black = solidImage(16, 12, 0, 0, 0);
    expect(inspectUniformFrame(black)).toEqual({ uniform: true, rgb: [0, 0, 0] });
    expect(() => assertNonUniformCapture(black, 'ref-first-light', 'google · swiftshader')).toThrow(
      /solid rgb\(0, 0, 0\) compositor frame.*ref-first-light.*google · swiftshader/,
    );

    const flatBlue = solidImage(8, 8, 12, 34, 56);
    expect(inspectUniformFrame(flatBlue)).toEqual({ uniform: true, rgb: [12, 34, 56] });
    expect(() => assertNonUniformCapture(flatBlue, 'ref-high-day', 'software')).toThrow(
      /solid rgb\(12, 34, 56\)/,
    );

    // Even a single differing pixel passes the uniform-frame guard.
    const rendered = solidImage(16, 12, 0, 0, 0);
    rendered.data[(16 * 12 - 1) * 4 + 2] = 1;
    expect(inspectUniformFrame(rendered)).toEqual({ uniform: false, rgb: [0, 0, 0] });
    expect(() =>
      assertNonUniformCapture(rendered, 'ref-first-light', 'google · swiftshader'),
    ).not.toThrow();

    // Truncated RGBA buffers still fail loudly.
    expect(() => inspectUniformFrame({ width: 4, height: 4, data: new Uint8Array(8) })).toThrow(
      /RGBA buffer truncated/,
    );
  });

  it('requires two quiet intervals after a late high-day change without consulting a baseline (#6441)', async () => {
    const frame = (r: number) => {
      const image = solidImage(16, 12, 60, 120, 200);
      for (let i = 0; i < 10; i++) image.data[i * 4] = r;
      return encodePng(image);
    };
    const frames = [frame(61), frame(62), frame(100), frame(101), frame(102)] as const;
    let reads = 0;
    const capture = async () => frames[reads++] ?? frames[4];
    const pause = async () => {};
    expect(await captureSettledShot('ref-high-day', 'test', capture, pause)).toBe(frames[4]);
    expect(reads).toBe(5);
    reads = 0;
    expect(await captureSettledShot('ref-first-light', 'test', capture, pause)).toBe(frames[0]);
    expect(reads).toBe(1);
    const changing = async () => frames[reads++ % 2 === 0 ? 0 : 2];
    await expect(captureSettledShot('ref-high-day', 'test', changing, pause)).rejects.toThrow(
      /ref-high-day.*did not settle/,
    );
    const black = async () => encodePng(solidImage(16, 12, 0, 0, 0));
    await expect(captureSettledShot('ref-high-day', 'test', black, pause)).rejects.toThrow(
      /solid rgb/,
    );
  });

  it('renders escaped side-by-side HTML comparison panels', () => {
    const html = buildComparisonHtml({
      generatedAt: '2026-12-08T00:00:00Z',
      mode: 'software',
      channelThreshold: 16,
      maxDiffRatio: 0.025,
      views: [
        {
          id: 'ref-first-light',
          description: 'View <script>alert(1)</script>',
          address: '/r/amber-hollow?class=tuned&t=0.268&look=0,9',
          quality: 'low',
          width: 320,
          height: 180,
          adapter: 'software',
          firstFrameMs: 120,
          captureMs: 800,
          status: 'pass',
          diffRatio: 0.005,
          meanAbsDiff: 0.8,
          maxChannelDiff: 6,
          currentPath: 'ref-first-light.current.png',
          baselinePath: 'ref-first-light.baseline.png',
          diffPath: 'ref-first-light.diff.png',
        },
      ],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Before (Baseline)');
    expect(html).toContain('After (Current)');
    expect(html).toContain('Pixel Diff');
  });

  it('formats per-scene errors with the FAIL prefix forwarded by visual tests (#553)', () => {
    const line = formatSceneErrorLog('ref-first-light', 'tile settle timeout', 60123);
    expect(line.trimStart().startsWith('FAIL ')).toBe(true);
    expect(line).toContain('ref-first-light');
    expect(line).toContain('tile settle timeout');
    expect(line).toContain('60123 ms');
  });

  it('uses explicit >30s Playwright goto and screenshot timeouts for SwiftShader CI (#594)', () => {
    expect(VISUAL_GOTO_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
    expect(VISUAL_SCREENSHOT_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    expect(VISUAL_SCREENSHOT_OPTIONS).toEqual({
      type: 'png',
      timeout: VISUAL_SCREENSHOT_TIMEOUT_MS,
    });
  });

  it('parses CLI options and keeps macOS hardware captures headless', () => {
    const args = parseVisualArgs([
      '--hardware',
      '--update',
      '--allow-hardware-baseline',
      '--shots',
      'ref-first-light,ref-long-dusk',
      '--threshold',
      '12',
      '--max-diff',
      '0.03',
    ]);
    expect(args.mode).toBe('hardware');
    expect(args.updateBaselines).toBe(true);
    expect(args.allowHardwareForSoftware).toBe(true);
    expect(parseVisualArgs([]).allowHardwareForSoftware).toBe(false);
    expect(args.shots).toEqual(['ref-first-light', 'ref-long-dusk']);
    expect(args.channelThreshold).toBe(12);
    expect(args.maxDiffRatio).toBe(0.03);

    expect(modeSettings('hardware', 'darwin').headless).toBe(true);
    expect(modeSettings('software', 'linux').headless).toBe(true);
  });

  it('skips cross-driver software baseline diffs when a hardware host runs against SwiftShader baselines (#333)', () => {
    expect(
      softwareBaselineSkipReason(
        { canPresent: false, isSoftware: false, adapterLabel: 'unknown' },
        { mode: 'software', updateBaselines: false, baselineIsSoftware: true },
      ),
    ).toContain('unavailable');
    expect(
      softwareBaselineSkipReason(
        { canPresent: true, isSoftware: true, adapterLabel: 'google · swiftshader' },
        { mode: 'software', updateBaselines: false, baselineIsSoftware: true },
      ),
    ).toBeUndefined();
    expect(
      softwareBaselineSkipReason(
        { canPresent: true, isSoftware: false, adapterLabel: 'apple · metal-3' },
        { mode: 'software', updateBaselines: false, baselineIsSoftware: true },
      ),
    ).toContain('apple · metal-3');
    expect(
      softwareBaselineSkipReason(
        { canPresent: true, isSoftware: false, adapterLabel: 'apple · metal-3' },
        { mode: 'software', updateBaselines: false, baselineIsSoftware: false },
      ),
    ).toBeUndefined();
    expect(
      softwareBaselineSkipReason(
        { canPresent: true, isSoftware: false, adapterLabel: 'apple · metal-3' },
        { mode: 'hardware', updateBaselines: false, baselineIsSoftware: false },
      ),
    ).toBeUndefined();
  });

  it('discovers all seven 33-visual-target reference views from tools/bench/scenes', async () => {
    const scenes = await discoverReferenceScenes();
    const ids = scenes.map((s) => s.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        ...CORE_REFERENCE_VIEW_IDS,
        'ref-high-day',
        'ref-under-the-plate',
        'ref-into-the-ground',
      ]),
    );
    const coreSet = new Set<string>(CORE_REFERENCE_VIEW_IDS);
    for (const scene of scenes) {
      expect(scene.id.startsWith('ref-')).toBe(true);
      if (coreSet.has(scene.id)) {
        // Core M1 reference baselines opt out of the default-on M1.5 visual stack (#1080).
        expect(scene.flags).toContain('no-render-hifi');
      }
    }
  });

  it('commits decodable 320x180 software and 1920x1080 hardware baseline PNGs for all 7 reference views', async () => {
    const scenes = await discoverReferenceScenes();
    const baseDir = defaultBaselinesDir();
    const requiredIds = new Set<string>([
      ...CORE_REFERENCE_VIEW_IDS,
      'ref-high-day',
      'ref-under-the-plate',
      'ref-into-the-ground',
    ]);
    for (const scene of scenes) {
      const swPath = join(baseDir, 'software', `${scene.id}.png`);
      const hwPath = join(baseDir, 'hardware', `${scene.id}.png`);
      // Required 7 visual-target views always carry baselines; extra feature-flagged ref-* scenes
      // only require matching pair validation once at least one baseline file is committed.
      if (!requiredIds.has(scene.id) && !existsSync(swPath) && !existsSync(hwPath)) {
        continue;
      }
      const sw = decodePng(new Uint8Array(readFileSync(swPath)));
      expect([sw.width, sw.height], `software ${scene.id}`).toEqual([320, 180]);
      const hw = decodePng(new Uint8Array(readFileSync(hwPath)));
      expect([hw.width, hw.height], `hardware ${scene.id}`).toEqual([1920, 1080]);
    }
  });

  it('skips newly added unbaselined ref-* scenes on default comparison runs without hiding core views (#403)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-visual-scenes-'));
    try {
      const scenesDir = join(dir, 'tools/bench/scenes');
      const baselinesDir = join(dir, 'tools/bench/visual/baselines/software');
      mkdirSync(scenesDir, { recursive: true });
      mkdirSync(baselinesDir, { recursive: true });

      const allIds = [...CORE_REFERENCE_VIEW_IDS, 'ref-high-day'];
      for (const id of allIds) {
        const flagsLine = id === 'ref-high-day' ? "  flags: ['render-clouds'],\n" : '';
        writeFileSync(
          join(scenesDir, `${id}.ts`),
          `export default {\n  id: '${id}',\n  description: '${id}',\n  address: '/r/amber-hollow?class=tuned&t=0.5',\n  quality: 'high',\n  durationS: 5,\n${flagsLine}  keyframes: [{ atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }],\n};\n`,
        );
      }

      const discovered = await discoverReferenceScenes(dir);
      expect(discovered.map((s) => s.id)).toEqual(expect.arrayContaining(allIds));

      // Without a committed ref-high-day.png baseline, default comparison keeps core views and skips ref-high-day.
      const skipped: string[] = [];
      const runnable = filterRunnableReferenceScenes(discovered, {
        updateBaselines: false,
        baselinesDir,
        log: (m) => skipped.push(m),
      });
      expect(runnable.map((s) => s.id)).toEqual(
        expect.arrayContaining([...CORE_REFERENCE_VIEW_IDS]),
      );
      expect(runnable.some((s) => s.id === 'ref-high-day')).toBe(false);
      expect(skipped.some((m) => m.includes('ref-high-day'))).toBe(true);

      // Once ref-high-day.png is committed or --update / --shots is given, ref-high-day runs too.
      expect(
        filterRunnableReferenceScenes(discovered, { updateBaselines: true, baselinesDir }).map(
          (s) => s.id,
        ),
      ).toContain('ref-high-day');
      expect(
        filterRunnableReferenceScenes(discovered, {
          updateBaselines: false,
          shots: ['ref-high-day'],
          baselinesDir,
        }).map((s) => s.id),
      ).toEqual(['ref-high-day']);
      writeFileSync(join(baselinesDir, 'ref-high-day.png'), new Uint8Array([1]));
      expect(
        filterRunnableReferenceScenes(discovered, { updateBaselines: false, baselinesDir }).map(
          (s) => s.id,
        ),
      ).toContain('ref-high-day');

      // On SwiftShader CI running against hardware-captured M1.5 software PNGs, non-core M1.5 views
      // are skipped to avoid cross-driver clouds/foliage/water drift while core views still run.
      const ciLogs: string[] = [];
      const ciFiltered = filterRunnableReferenceScenes(discovered, {
        updateBaselines: false,
        baselinesDir,
        mode: 'software',
        probeIsSoftware: true,
        baselineIsSoftware: false,
        log: (m) => ciLogs.push(m),
      });
      expect(ciFiltered.map((s) => s.id)).toEqual(
        expect.arrayContaining([...CORE_REFERENCE_VIEW_IDS]),
      );
      expect(ciFiltered.some((s) => s.id === 'ref-high-day')).toBe(false);
      expect(ciLogs.some((m) => m.includes('cross-driver'))).toBe(true);

      // buildShotUrl forwards scene feature flags cleanly.
      const flagged = discovered.find((s) => s.id === 'ref-high-day');
      if (!flagged) throw new Error('expected ref-high-day');
      expect(buildShotUrl('http://localhost:5173', flagged, 'high', 1000)).toContain(
        'flags=render-clouds',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid PNG dimensions/truncated buffers and guards NaN compare options (#727)', () => {
    expect(() => encodePng({ width: 0, height: 0, data: new Uint8Array(0) })).toThrow(
      /Invalid RGBA dimensions/,
    );
    expect(() => encodePng({ width: -2, height: -2, data: new Uint8Array(16) })).toThrow(
      /Invalid RGBA dimensions/,
    );

    // Truncated IHDR (< 13 bytes) is rejected.
    const truncIhdr = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 8, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
      0,
    ]);
    expect(() => decodePng(truncIhdr)).toThrow(/IHDR length/);

    const black = solidImage(4, 4, 0, 0, 0);
    const white = solidImage(4, 4, 255, 255, 255);
    expect(() => compareRgba({ width: 4, height: 4, data: new Uint8Array(4) }, black)).toThrow(
      /truncated/,
    );

    // NaN channelThreshold / maxDiffRatio fall back to defaults instead of passing inverted images.
    const nanCmp = compareRgba(black, white, {
      channelThreshold: Number.NaN,
      maxDiffRatio: Number.NaN,
    });
    expect(nanCmp.diffPixels).toBe(16);
    expect(nanCmp.passed).toBe(false);
  });

  it('bounds scene concurrency and settle duration cleanly for software vs hardware (#2048)', () => {
    expect(resolveVisualConcurrency('software', 4)).toBe(2);
    expect(resolveVisualConcurrency('software', 1)).toBe(1);
    expect(resolveVisualConcurrency('software', 4, 3)).toBe(3);
    expect(resolveVisualConcurrency('software', 4, 99)).toBe(4);
    expect(resolveVisualConcurrency('software', 4, Number.NaN)).toBe(2);
    expect(resolveVisualConcurrency('hardware', 4)).toBe(1);
    expect(resolveVisualConcurrency('hardware', 4, 2)).toBe(2);

    expect(resolveVisualSettleMs('software', undefined, true)).toBe(200);
    expect(resolveVisualSettleMs('software', undefined, false)).toBe(1200);
    expect(resolveVisualSettleMs('software', 500, true)).toBe(500);
    expect(resolveVisualSettleMs('hardware', undefined, false)).toBe(3000);
  });

  it('grants 90 s SwiftShader first-frame timeout and single retry only on transient software timeouts (#2310)', () => {
    expect(VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
    expect(VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS).toBe(30_000);
    expect(VISUAL_SOFTWARE_FIRST_FRAME_RETRIES).toBe(1);

    expect(resolveVisualFirstFrameTimeoutMs('software')).toBe(
      VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS,
    );
    expect(resolveVisualFirstFrameTimeoutMs('hardware')).toBe(
      VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS,
    );
    expect(resolveVisualFirstFrameTimeoutMs('software', 75_000)).toBe(75_000);
    expect(resolveVisualFirstFrameTimeoutMs('software', 500)).toBe(1_000);
    expect(resolveVisualFirstFrameTimeoutMs('software', 999_999)).toBe(240_000);
    expect(resolveVisualFirstFrameTimeoutMs('software', Number.NaN)).toBe(
      VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS,
    );

    const shotUrl = buildShotUrl(
      'http://localhost:5173',
      {
        id: 'ref-into-the-star',
        description: 'ref-into-the-star',
        address: '/r/amber-hollow?class=tuned&t=0.5',
        quality: 'low',
        durationS: 5,
        keyframes: [{ atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }],
      },
      'low',
      200,
      false,
      VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS,
    );
    expect(shotUrl).toContain(`firstFrameTimeoutMs=${VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS}`);

    const timeoutMsg = 'renderer timed out waiting for first frame on ref-into-the-star';
    expect(shouldRetryVisualCapture('software', 0, timeoutMsg)).toBe(true);
    expect(shouldRetryVisualCapture('software', 1, timeoutMsg)).toBe(false);
    expect(shouldRetryVisualCapture('hardware', 0, timeoutMsg)).toBe(false);
    expect(shouldRetryVisualCapture('software', 0, 'WebGPU device lost')).toBe(false);
    expect(shouldRetryVisualCapture('software', -1, timeoutMsg)).toBe(false);
  });

  it('pre-bundles runner.html once and serves immutable assets, surfaces, and models with isolation headers (#2048)', async () => {
    const repoRoot = resolve(import.meta.dirname, '../../..');
    expect(resolveVisualModelAsset('/tmp/models', '/assets/models/../secret.glb')).toBeNull();
    expect(resolveVisualModelAsset('/tmp/models', '/assets/models/README.md')).toBeNull();
    expect(
      resolveVisualModelAsset('/tmp/models', '/assets/models/manifest.json')?.contentType,
    ).toBe('application/json; charset=utf-8');
    expect(
      resolveVisualModelAsset('/tmp/models', '/assets/models/arch/pillar.1234abcd.glb')
        ?.cacheControl,
    ).toContain('immutable');

    const srv = await startVisualServer(repoRoot);
    try {
      const htmlRes = await fetch(`${srv.url}/src/bench/runner.html?benchShot=1`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(htmlRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      const html = await htmlRes.text();
      expect(html).toContain('/assets/');
      const scriptMatch = /src="(\/assets\/[^"]+\.js)"/.exec(html);
      expect(scriptMatch?.[1]).toBeTruthy();

      const jsRes = await fetch(`${srv.url}${scriptMatch?.[1] ?? ''}`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('cache-control')).toContain('immutable');
      expect(jsRes.headers.get('content-type')).toContain('javascript');

      const surfRes = await fetch(`${srv.url}/assets/surfaces/manifest.json`);
      expect(surfRes.status).toBe(200);

      const travRes = await fetch(`${srv.url}/assets/models/%2e%2e/secret.glb`);
      expect(travRes.status).toBe(404);

      const postRes = await fetch(`${srv.url}/src/bench/runner.html`, { method: 'POST' });
      expect(postRes.status).toBe(405);
    } finally {
      await srv.close();
    }
  }, 30_000);
});

/** One scene per committed software baseline: the suite's work, which sets its timeout. */
const SOFTWARE_BASELINE_COUNT = readdirSync(join(defaultBaselinesDir(), 'software')).filter((f) =>
  f.endsWith('.png'),
).length;

const softwareLaunch = visualLaunchSettings('software');
const SOFTWARE_SUITE_TIMEOUT_MS = visualSuiteTimeoutMs(
  'software',
  SOFTWARE_BASELINE_COUNT,
  softwareLaunch.concurrency,
);

describe('visual browser launch', () => {
  it('keeps Vulkan presentation and rendering on SwiftShader for explicit Linux software runs', () => {
    expect(visualLaunchSettings('software', 'linux', '1')).toEqual({
      args: ['--use-vulkan=swiftshader', '--enable-unsafe-swiftshader'],
      concurrency: 1,
      requireSoftware: true,
    });
    expect(visualLaunchSettings('software', 'linux', 'true').requireSoftware).toBe(true);
    const native = { args: [], concurrency: undefined, requireSoftware: false };
    expect(visualLaunchSettings('software', 'linux', 'false')).toEqual(native);
    expect(visualLaunchSettings('hardware', 'linux', '1')).toEqual(native);
    expect(visualLaunchSettings('software', 'darwin', '1')).toEqual(native);
    expect(visualLaunchSettings('software', 'linux', '0')).toEqual(native);
  });
});

describe('visual suite timeout derives from the work', () => {
  it('scales with the scene count and concurrency instead of a fixed number', () => {
    const perSceneMs =
      VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS +
      VISUAL_SETTLE_BUDGET_MS +
      VISUAL_SCREENSHOT_TIMEOUT_MS;
    expect(visualSuiteTimeoutMs('software', 1)).toBe(perSceneMs);
    // Software runs two scenes at a time: 7 scenes take 4 rounds.
    expect(visualSuiteTimeoutMs('software', 7)).toBe(4 * perSceneMs);
    expect(visualSuiteTimeoutMs('software', 7, 7)).toBe(perSceneMs);
    // Hardware captures one scene at a time, so two scenes take two rounds against software's one.
    expect(visualSuiteTimeoutMs('hardware', 2)).toBeGreaterThan(
      visualSuiteTimeoutMs('software', 2),
    );
    expect(visualSuiteTimeoutMs('software', 0)).toBe(perSceneMs);
  });
});

describe('reference view software baseline comparison', () => {
  it(
    'matches all baselined low-res software views within tolerance and writes comparison HTML',
    async (t) => {
      const outDir = mkdtempSync(join(tmpdir(), 'arcward-visual-'));
      try {
        const res = await runVisualSuite({
          mode: 'software',
          outDir,
          skipIfNoWebGpu: true,
          log: (line) => {
            if (line.trimStart().startsWith('PASS ') || line.trimStart().startsWith('FAIL ')) {
              console.log(line);
            }
          },
        });
        if (res.skippedReason) {
          console.warn(`skipping live reference-view capture: ${res.skippedReason}`);
          t.skip();
          return;
        }
        expect(res.report.views.length).toBeGreaterThanOrEqual(CORE_REFERENCE_VIEW_IDS.length);
        for (const coreId of CORE_REFERENCE_VIEW_IDS) {
          expect(res.report.views.some((v) => v.id === coreId)).toBe(true);
        }
        for (const v of res.report.views) {
          expect(v.error, `error in ${v.id}`).toBeUndefined();
          expect(v.status, `${v.id} diffRatio=${v.diffRatio}`).toBe('pass');
        }
        expect(res.allPassed).toBe(true);
        const html = readFileSync(res.htmlPath, 'utf8');
        for (const v of res.report.views) {
          expect(html).toContain(v.id);
        }
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    },
    SOFTWARE_SUITE_TIMEOUT_MS,
  );
});
