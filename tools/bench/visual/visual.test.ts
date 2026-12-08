import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseVisualArgs } from './cli.ts';
import { compareRgba, decodePng, encodePng, type RgbaImage } from './png.ts';
import { buildComparisonHtml } from './report.ts';
import { discoverReferenceScenes, modeSettings, runVisualSuite } from './runner.ts';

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

  it('parses CLI options and keeps macOS hardware captures headless', () => {
    const args = parseVisualArgs([
      '--hardware',
      '--update',
      '--shots',
      'ref-first-light,ref-long-dusk',
      '--threshold',
      '12',
      '--max-diff',
      '0.03',
    ]);
    expect(args.mode).toBe('hardware');
    expect(args.updateBaselines).toBe(true);
    expect(args.shots).toEqual(['ref-first-light', 'ref-long-dusk']);
    expect(args.channelThreshold).toBe(12);
    expect(args.maxDiffRatio).toBe(0.03);

    expect(modeSettings('hardware', 'darwin').headless).toBe(true);
    expect(modeSettings('software', 'linux').headless).toBe(true);
  });

  it('discovers all four reference views from tools/bench/scenes', async () => {
    const scenes = await discoverReferenceScenes();
    expect(scenes.map((s) => s.id)).toEqual([
      'ref-first-light',
      'ref-from-the-ridge',
      'ref-into-the-star',
      'ref-long-dusk',
    ]);
  });
});

describe('reference view software baseline comparison', () => {
  it('matches all four low-res software baselines within tolerance and writes comparison HTML', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'arcward-visual-'));
    try {
      const res = await runVisualSuite({
        mode: 'software',
        outDir,
        log: () => {},
      });
      expect(res.report.views).toHaveLength(4);
      for (const v of res.report.views) {
        expect(v.error, `error in ${v.id}`).toBeUndefined();
        expect(v.status, `${v.id} diffRatio=${v.diffRatio}`).toBe('pass');
      }
      expect(res.allPassed).toBe(true);
      const html = readFileSync(res.htmlPath, 'utf8');
      expect(html).toContain('ref-first-light');
      expect(html).toContain('ref-into-the-star');
      expect(html).toContain('ref-long-dusk');
      expect(html).toContain('ref-from-the-ridge');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 90_000);
});
