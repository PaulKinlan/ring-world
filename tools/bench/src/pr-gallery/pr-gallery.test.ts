import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePng, type RgbaImage } from '../../visual/png.ts';
import {
  buildViewTargetUrl,
  captureOptionsFromArgs,
  parsePrGalleryArgs,
  resolveSafeArtifactDir,
  validateHttpBaseUrl,
} from './capture.ts';
import {
  compareGalleryImages,
  DEFAULT_GALLERY_CHANNEL_THRESHOLD,
  DEFAULT_GALLERY_MAX_DIFF_RATIO,
  type PrGalleryCompareInput,
  type PrGalleryViewDiff,
  type PrGalleryViewDiffStatus,
} from './diff.ts';
import {
  PR_GALLERY_VIEWS as INDEX_VIEWS,
  compareGalleryImages as indexCompareGalleryImages,
  parsePrGalleryArgs as indexParsePrGalleryArgs,
  renderPrGalleryHtml as indexRenderPrGalleryHtml,
  renderPrGalleryMarkdown as indexRenderPrGalleryMarkdown,
  selectPrGalleryViews as indexSelectPrGalleryViews,
} from './index.ts';
import {
  type PrGalleryCardEntry,
  type PrGallerySummary,
  renderPrGalleryHtml,
  renderPrGalleryMarkdown,
  sanitizeHttpUrl,
} from './render-card.ts';
import {
  PR_GALLERY_VIEWS,
  type PrGalleryView,
  type PrGalleryViewId,
  selectPrGalleryViews,
} from './views.ts';

function makeGradientPng(width: number, height: number, seedOffset = 0): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = (x * 17 + y * 5 + seedOffset) & 255;
      data[idx + 1] = (y * 23 + x * 3 + seedOffset) & 255;
      data[idx + 2] = ((x + y) * 11 + 40 + seedOffset) & 255;
      data[idx + 3] = 255;
    }
  }
  const image: RgbaImage = { width, height, data };
  return encodePng(image);
}

function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return encodePng({ width, height, data });
}

function makeMutatedRegionPng(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = (x * 17 + y * 5) & 255;
      data[idx + 1] = (y * 23 + x * 3) & 255;
      data[idx + 2] = ((x + y) * 11 + 40) & 255;
      data[idx + 3] = 255;
      if (x >= 2 && x < 6 && y >= 2 && y < 6) {
        data[idx] = 255;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
      }
    }
  }
  return encodePng({ width, height, data });
}

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-pr-gallery-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('pr-gallery canonical views & selection', () => {
  it('defines the exact 4 canonical PR diff views including desktop, 50km arch, mobile portrait, and dusk/night', () => {
    expect(PR_GALLERY_VIEWS).toHaveLength(4);
    expect(INDEX_VIEWS).toEqual(PR_GALLERY_VIEWS);
    const ids: PrGalleryViewId[] = PR_GALLERY_VIEWS.map((v: PrGalleryView) => v.id);
    expect(ids).toEqual(['bare-desktop', 'arch-50km', 'mobile-portrait', 'dusk-night']);

    const byId = new Map(PR_GALLERY_VIEWS.map((v) => [v.id, v]));
    expect(byId.get('bare-desktop')?.viewport).toEqual({ width: 1440, height: 900 });
    expect(byId.get('bare-desktop')?.address.startsWith('/')).toBe(true);

    expect(byId.get('arch-50km')?.viewport).toEqual({ width: 1440, height: 900 });
    expect(byId.get('arch-50km')?.address).toContain('alt=50000');

    expect(byId.get('mobile-portrait')?.viewport).toEqual({ width: 390, height: 844 });
    expect(byId.get('mobile-portrait')?.isMobile).toBe(true);
    expect(byId.get('mobile-portrait')?.hasTouch).toBe(true);

    expect(byId.get('dusk-night')?.viewport).toEqual({ width: 1440, height: 900 });
    expect(byId.get('dusk-night')?.address).toContain('t=0.78');
  });

  it('filters views via selectPrGalleryViews and rejects unknown view IDs', () => {
    expect(selectPrGalleryViews()).toEqual(PR_GALLERY_VIEWS);
    const subset = indexSelectPrGalleryViews('mobile-portrait, bare-desktop, mobile-portrait');
    expect(subset.map((v) => v.id)).toEqual(['mobile-portrait', 'bare-desktop']);
    expect(() => selectPrGalleryViews('bare-desktop,does-not-exist')).toThrow(
      /Unknown PR gallery view/i,
    );
  });
});

describe('compareGalleryImages diff & frame validation', () => {
  it('returns zero diff for identical non-uniform PNGs', () => {
    const png = makeGradientPng(16, 16);
    const input: PrGalleryCompareInput = {
      baselinePng: png,
      candidatePng: png,
    };
    const res: PrGalleryViewDiff = indexCompareGalleryImages(input);
    const status: PrGalleryViewDiffStatus = res.status;
    expect(status).toBe('pass');
    expect(res.passed).toBe(true);
    expect(res.uniformFrameRejected).toBe(false);
    expect(res.dimensionMismatch).toBe(false);
    expect(res.diffPixels).toBe(0);
    expect(res.diffRatio).toBe(0);
    expect(res.meanLumaDelta).toBe(0);
    expect(res.maxChannelDelta).toBe(0);
    expect(res.diffPng).toBeInstanceOf(Uint8Array);
  });

  it('detects regional pixel diffs, computes meanLumaDelta/maxChannelDelta, and emits heatmap diffPng', () => {
    const baseline = makeGradientPng(16, 16);
    const candidate = makeMutatedRegionPng(16, 16);
    const res = compareGalleryImages({
      baselinePng: baseline,
      candidatePng: candidate,
      channelThreshold: DEFAULT_GALLERY_CHANNEL_THRESHOLD,
      maxDiffRatio: DEFAULT_GALLERY_MAX_DIFF_RATIO,
    });
    expect(res.status).toBe('changed');
    expect(res.passed).toBe(false);
    expect(res.diffPixels).toBeGreaterThan(0);
    expect(res.diffPixels).toBeLessThanOrEqual(16);
    expect(res.diffRatio).toBeCloseTo(res.diffPixels / 256, 6);
    expect(res.meanLumaDelta).toBeGreaterThan(0);
    expect(res.maxChannelDelta).toBeGreaterThan(0);
    expect(res.diffPng).toBeDefined();
    expect((res.diffPng ?? new Uint8Array()).length).toBeGreaterThan(20);
  });

  it('rejects solid black and uniform-color candidate frames before comparison', () => {
    const black = makeSolidPng(16, 16, 0, 0, 0);
    const baseline = makeGradientPng(16, 16);
    const blackRes = compareGalleryImages({ baselinePng: baseline, candidatePng: black });
    expect(blackRes.status).toBe('uniform-frame');
    expect(blackRes.passed).toBe(false);
    expect(blackRes.uniformFrameRejected).toBe(true);
    expect(blackRes.uniformRgb).toEqual([0, 0, 0]);

    const flatSky = makeSolidPng(16, 16, 120, 160, 210);
    const flatRes = compareGalleryImages({ candidatePng: flatSky });
    expect(flatRes.status).toBe('uniform-frame');
    expect(flatRes.passed).toBe(false);
    expect(flatRes.uniformFrameRejected).toBe(true);
    expect(flatRes.uniformRgb).toEqual([120, 160, 210]);
  });

  it('handles missing baseline gracefully and dimension mismatches without crashing', () => {
    const candidate = makeGradientPng(16, 16);
    const noBase = compareGalleryImages({ candidatePng: candidate });
    expect(noBase.status).toBe('no-baseline');
    expect(noBase.passed).toBe(true);
    expect(noBase.uniformFrameRejected).toBe(false);
    expect(noBase.diffPng).toBeUndefined();

    const wrongSizeBase = makeGradientPng(20, 12);
    const mismatch = compareGalleryImages({
      baselinePng: wrongSizeBase,
      candidatePng: candidate,
    });
    expect(mismatch.status).toBe('dimension-mismatch');
    expect(mismatch.passed).toBe(false);
    expect(mismatch.dimensionMismatch).toBe(true);
    expect(mismatch.width).toBe(16);
    expect(mismatch.height).toBe(16);
    expect(mismatch.baselineWidth).toBe(20);
    expect(mismatch.baselineHeight).toBe(12);
  });

  it('rejects invalid threshold and maxDiffRatio bounds', () => {
    const png = makeGradientPng(8, 8);
    expect(() => compareGalleryImages({ candidatePng: png, channelThreshold: -1 })).toThrow();
    expect(() => compareGalleryImages({ candidatePng: png, channelThreshold: 300 })).toThrow();
    expect(() => compareGalleryImages({ candidatePng: png, maxDiffRatio: 1.5 })).toThrow();
    expect(() => compareGalleryImages({ candidatePng: png, maxDiffRatio: Number.NaN })).toThrow();
  });
});

describe('renderPrGalleryMarkdown & renderPrGalleryHtml', () => {
  function getView(index: number): PrGalleryView {
    const view = PR_GALLERY_VIEWS[index];
    if (!view) throw new Error(`Missing canonical view at index ${index}`);
    return view;
  }

  function sampleSummary(): PrGallerySummary {
    const candidateDataUri = 'data:image/png;base64,iVBORw0KGgo=';
    const entries: PrGalleryCardEntry[] = [
      {
        view: getView(0),
        candidateImagePath: 'bare-desktop.candidate.png',
        baselineImagePath: 'bare-desktop.baseline.png',
        diffImagePath: 'bare-desktop.diff.png',
        candidateDataUri,
        baselineDataUri: candidateDataUri,
        diffDataUri: candidateDataUri,
        diff: {
          status: 'pass',
          passed: true,
          uniformFrameRejected: false,
          dimensionMismatch: false,
          width: 1440,
          height: 900,
          diffPixels: 0,
          totalPixels: 1440 * 900,
          diffRatio: 0,
          meanAbsDiff: 0,
          meanLumaDelta: 0,
          maxChannelDelta: 0,
        },
        captureMs: 312,
        firstFrameMs: 140,
      },
      {
        view: getView(2),
        candidateImagePath: 'mobile-portrait.candidate.png',
        candidateDataUri,
        diff: {
          status: 'no-baseline',
          passed: true,
          uniformFrameRejected: false,
          dimensionMismatch: false,
          width: 390,
          height: 844,
          diffPixels: 0,
          totalPixels: 390 * 844,
          diffRatio: 0,
          meanAbsDiff: 0,
          meanLumaDelta: 0,
          maxChannelDelta: 0,
          message: 'No baseline PNG provided',
        },
      },
    ];
    return {
      title: 'PR #5500 <script>alert(1)</script> | Visual Gallery',
      baseUrl: 'https://preview.arcward.app/pr-5500',
      commitSha: 'abc1234',
      prNumber: 5500,
      generatedAt: '2026-12-12T21:40:00Z',
      passed: true,
      entries,
    };
  }

  it('produces deterministic GitHub PR Markdown and offline standalone HTML with strict XSS/Markdown escaping', () => {
    const summary = sampleSummary();
    const md1 = renderPrGalleryMarkdown(summary);
    const md2 = indexRenderPrGalleryMarkdown(summary);
    expect(md1).toBe(md2);
    expect(md1).toContain('| View | Viewport | Status | Diff % | Mean Luma Δ | Max Δ | Notes |');
    expect(md1).toContain('<details>');
    expect(md1).toContain('bare-desktop');
    expect(md1).toContain('mobile-portrait');
    expect(md1).not.toContain('<script>alert(1)</script>');

    const html1 = renderPrGalleryHtml(summary);
    const html2 = indexRenderPrGalleryHtml(summary);
    expect(html1).toBe(html2);
    expect(html1).toContain('<!doctype html>');
    expect(html1).toContain('Baseline');
    expect(html1).toContain('Candidate');
    expect(html1).toContain('Heatmap Diff');
    expect(html1).toContain('No baseline yet');
    expect(html1).not.toContain('<script>alert(1)</script>');
    // Zero external CDN script/stylesheet links for standalone offline viewing.
    expect(html1).not.toMatch(/<script\s+[^>]*src=/i);
    expect(html1).not.toMatch(/<link\s+[^>]*href=['"]https?:/i);
  });

  it('validates and rejects unsafe URL schemes like javascript: or data: in sanitizeHttpUrl and rendered outputs', () => {
    expect(sanitizeHttpUrl('https://arcward.app/?t=0.5')).toBe('https://arcward.app/?t=0.5');
    expect(sanitizeHttpUrl('http://127.0.0.1:5173/')).toBe('http://127.0.0.1:5173/');
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();

    const baseSummary = sampleSummary();
    const firstEntry = baseSummary.entries[0];
    if (!firstEntry) throw new Error('Expected sample entry 0');
    const unsafeSummary: PrGallerySummary = {
      ...baseSummary,
      baseUrl: 'javascript:alert(1)',
      entries: [
        {
          ...firstEntry,
          candidateImagePath: 'javascript:alert(1)',
          candidateDataUri: 'javascript:alert(1)',
        },
      ],
    };
    const md = renderPrGalleryMarkdown(unsafeSummary);
    const html = renderPrGalleryHtml(unsafeSummary);
    expect(md).not.toContain('javascript:alert(1)');
    expect(html).not.toContain('javascript:alert(1)');
  });
});

describe('CLI arg, URL, and artifact path validation', () => {
  it('validates http(s) base URLs and constructs view target URLs safely', () => {
    expect(validateHttpBaseUrl('https://preview.arcward.app')).toBe('https://preview.arcward.app');
    expect(validateHttpBaseUrl('http://localhost:5173/#frag')).toBe('http://localhost:5173');
    expect(() => validateHttpBaseUrl('javascript:alert(1)')).toThrow(/http/i);
    expect(() => validateHttpBaseUrl('file:///etc/passwd')).toThrow(/http/i);
    expect(() => validateHttpBaseUrl('')).toThrow();

    const archView = PR_GALLERY_VIEWS[1];
    if (!archView) throw new Error('Expected arch-50km view');
    const target = buildViewTargetUrl('https://preview.arcward.app', archView);
    expect(target).toContain('https://preview.arcward.app/r/amber-hollow');
    expect(target).toContain('alt=50000');
  });

  it('rejects path traversal in --out and --baseline-dir while allowing valid subdirectories and temp dirs', () => {
    const cwd = createTempDir();
    const outInside = resolveSafeArtifactDir('.logs/pr-gallery', cwd);
    expect(outInside).toBe(join(cwd, '.logs/pr-gallery'));

    const tempOut = createTempDir();
    expect(resolveSafeArtifactDir(tempOut, cwd)).toBe(tempOut);

    expect(() => resolveSafeArtifactDir('../escape', cwd)).toThrow(/traversal/i);
    expect(() => resolveSafeArtifactDir('foo/../../escape', cwd)).toThrow(/traversal/i);
    expect(() => resolveSafeArtifactDir('bad\0path', cwd)).toThrow();
  });

  it('parses valid CLI args and rejects invalid URLs, path traversal, or out-of-range numeric flags', () => {
    const cwd = createTempDir();
    const baseDir = join(cwd, 'baselines');
    mkdirSync(baseDir, { recursive: true });
    writeFileSync(join(baseDir, 'keep.txt'), 'ok');

    const parsed = indexParsePrGalleryArgs(
      [
        '--base',
        'http://127.0.0.1:4173',
        '--out',
        '.logs/gallery',
        '--baseline-dir',
        'baselines',
        '--views',
        'bare-desktop,dusk-night',
        '--channel-threshold',
        '6',
        '--max-diff-ratio',
        '0.02',
        '--fail-on-diff',
      ],
      cwd,
    );
    expect(parsed.baseUrl).toBe('http://127.0.0.1:4173');
    expect(parsed.outDir).toBe(join(cwd, '.logs/gallery'));
    expect(parsed.baselineDir).toBe(baseDir);
    expect(parsed.views.map((v) => v.id)).toEqual(['bare-desktop', 'dusk-night']);
    expect(parsed.channelThreshold).toBe(6);
    expect(parsed.maxDiffRatio).toBe(0.02);
    expect(parsed.failOnDiff).toBe(true);

    const opts = captureOptionsFromArgs(parsed);
    expect(opts.baseUrl).toBe('http://127.0.0.1:4173');
    expect(opts.views).toHaveLength(2);

    expect(() =>
      parsePrGalleryArgs(['--base', 'ftp://example.com', '--out', '.logs/gallery'], cwd),
    ).toThrow(/http/i);
    expect(() =>
      parsePrGalleryArgs(['--base', 'http://localhost:5173', '--out', '../../etc'], cwd),
    ).toThrow(/traversal/i);
    expect(() =>
      parsePrGalleryArgs(
        ['--base', 'http://localhost:5173', '--baseline-dir', '../baselines'],
        cwd,
      ),
    ).toThrow(/traversal/i);
    expect(() =>
      parsePrGalleryArgs(['--base', 'http://localhost:5173', '--channel-threshold', '300'], cwd),
    ).toThrow();
    expect(() =>
      parsePrGalleryArgs(['--base', 'http://localhost:5173', '--max-diff-ratio', '2'], cwd),
    ).toThrow();
  });
});
