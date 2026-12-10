import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildGpuScoreboard,
  defaultScoreboardBudgets,
  formatScoreboardJson,
  formatScoreboardMarkdown,
  parseScoreboardArgs,
  runScoreboardCli,
  SCOREBOARD_FRAME_BUDGET_MS,
} from './scoreboard.ts';
import type { BenchRunReport, HistSummary } from './types.ts';

function hist(p50: number, p95 = p50 * 1.25, count = 64): HistSummary {
  return { count, p50, p95, p99: p95 * 1.1, max: p95 * 1.2 };
}

function makeReport(overrides?: Partial<BenchRunReport>): BenchRunReport {
  return {
    v: 1,
    timestamp: '2026-12-10T15:00:00.000Z',
    gitSha: 'deadbeef1234',
    branch: 'main',
    platform: 'darwin-arm64',
    chromeVersion: '159.0.8154.6',
    gpuMode: 'hardware',
    scenes: [
      {
        scene: 'great-noon-walk',
        address: '/r/amber-hollow?class=great&t=0.5',
        quality: 'high',
        durationS: 3,
        elapsedMs: 3200,
        firstFrameMs: 420,
        adapter: {
          vendor: 'apple',
          architecture: 'metal-3',
          description: 'Apple M3 Pro',
        },
        isSoftwareAdapter: false,
        timestamps: true,
        threads: { 'render.frame': hist(1.4, 2.2, 180) },
        passes: {
          'gpu.post': hist(0.55, 0.72),
          'gpu.terrain': hist(1.75, 2.25),
          'gpu.prepass': hist(0.9, 1.15),
          'gpu.resolve': hist(0.5, 0.68),
          'gpu.sky': hist(0.3, 0.42),
          // Ignored non-GPU / zero-count / NaN metrics:
          'render.encode': hist(0.2, 0.4),
          'gpu.zero': { count: 0, p50: 9.9, p95: 9.9, p99: 9.9, max: 9.9 },
          'gpu.nan': { count: 10, p50: Number.NaN, p95: 1, p99: 1, max: 1 },
        },
        hists: {},
        counts: {},
        errors: [],
      },
    ],
    ...overrides,
  };
}

describe('gpu scoreboard', () => {
  it('sorts gpu.* passes by p50 descending, filters invalid entries, and keeps shares summing to ~100%', () => {
    const board = buildGpuScoreboard(makeReport());
    expect(board.anySoftwareAdapter).toBe(false);
    expect(board.softwareAdapterWarning).toBeNull();
    expect(board.scenes).toHaveLength(1);

    const scene = board.scenes[0];
    expect(scene).toBeDefined();
    expect(scene?.passes.map((p) => p.metric)).toEqual([
      'gpu.terrain',
      'gpu.prepass',
      'gpu.post',
      'gpu.resolve',
      'gpu.sky',
    ]);
    expect(scene?.totalGpuP50Ms).toBe(4);
    expect(scene?.frameBudgetMs).toBe(SCOREBOARD_FRAME_BUDGET_MS.hero);
    expect(scene?.frameVerdict).toBe('pass');

    const shareSum = scene?.passes.reduce((acc, p) => acc + p.sharePct, 0) ?? 0;
    expect(shareSum).toBeCloseTo(100, 0);

    // `gpu.prepass` (0.900 ms) exceeds hero budget (0.400 ms), `gpu.terrain` (1.750 ms) is within 2.200 ms.
    const prepass = scene?.passes.find((p) => p.metric === 'gpu.prepass');
    expect(prepass?.budgetMs).toBe(0.4);
    expect(prepass?.budgetDeltaMs).toBe(0.5);
    expect(prepass?.verdict).toBe('over');

    const terrain = scene?.passes.find((p) => p.metric === 'gpu.terrain');
    expect(terrain?.verdict).toBe('pass');
    expect(board.topBottlenecks[0]?.metric).toBe('gpu.terrain');
  });

  it('flags software rasterisers cleanly and applies custom budget overrides', () => {
    const baseScene = makeReport().scenes[0];
    if (!baseScene) throw new Error('expected base scene');
    const report = makeReport({
      gpuMode: 'software',
      scenes: [
        {
          ...baseScene,
          scene: 'ci-swiftshader',
          quality: 'low',
          adapter: {
            vendor: 'google',
            architecture: 'swiftshader',
            description: 'Google SwiftShader',
          },
          isSoftwareAdapter: false,
          passes: {
            'gpu.post': hist(12.5, 18.0),
            'gpu.sky': hist(4.0, 5.0),
          },
        },
      ],
    });

    const board = buildGpuScoreboard(report, { 'gpu.post': 0.5 });
    expect(board.anySoftwareAdapter).toBe(true);
    expect(board.softwareAdapterWarning).toContain('Software rasteriser detected');

    const scene = board.scenes[0];
    expect(scene).toBeDefined();
    expect(scene?.isSoftwareAdapter).toBe(true);
    expect(scene?.frameBudgetMs).toBe(SCOREBOARD_FRAME_BUDGET_MS.laptop);
    expect(scene?.frameVerdict).toBe('software-untrusted');
    expect(scene?.passes[0]?.budgetMs).toBe(0.5);
    expect(scene?.passes[0]?.verdict).toBe('software-untrusted');
    expect(defaultScoreboardBudgets('low')['gpu.terrain']).toBe(1.8);
    expect(defaultScoreboardBudgets('high')['gpu.terrain']).toBe(2.2);

    // Falls back cleanly to `hists['render:gpu.*']` and avoids `-0` rounding artifacts.
    const histsFallback = buildGpuScoreboard(
      makeReport({
        scenes: [
          {
            ...baseScene,
            scene: 'hists-fallback',
            passes: {},
            hists: {
              'render:gpu.terrain': hist(0.0001, 0.0002),
              'render:render.frame': hist(1.0, 1.5),
            },
          },
        ],
      }),
    );
    const fbRow = histsFallback.scenes[0]?.passes[0];
    expect(fbRow?.metric).toBe('gpu.terrain');
    expect(Object.is(fbRow?.p50Ms, -0)).toBe(false);
    expect(Object.is(fbRow?.sharePct, -0)).toBe(false);
  });

  it('formats deterministic Markdown and valid JSON and runs standalone CLI cleanly', async () => {
    const report = makeReport();
    const board = buildGpuScoreboard(report);
    const md1 = formatScoreboardMarkdown(board);
    const md2 = formatScoreboardMarkdown(board);
    expect(md1).toBe(md2);
    expect(md1).toContain('# GPU Pass Scoreboard (`deadbeef1234`)');
    expect(md1).toContain('| 1 | `gpu.terrain` | 64 | 1.750 |');
    expect(md1).toContain('## Cross-Scene Top Bottlenecks');

    const parsed = JSON.parse(formatScoreboardJson(board)) as ReturnType<typeof buildGpuScoreboard>;
    expect(parsed.scenes[0]?.totalGpuP50Ms).toBe(4);

    const parsedArgs = parseScoreboardArgs(['--input', 'foo.json', '--json']);
    expect(parsedArgs.json).toBe(true);
    expect(parsedArgs.input.endsWith('foo.json')).toBe(true);

    const tmp = await mkdtemp(join(tmpdir(), 'arcward-scoreboard-'));
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const inPath = join(tmp, 'in.json');
      const outPath = join(tmp, 'out.json');
      const mdPath = join(tmp, 'out.md');
      await writeFile(inPath, JSON.stringify(report), 'utf8');

      const code = await runScoreboardCli(['--input', inPath, '--out', outPath, '--md', mdPath]);
      expect(code).toBe(0);
      expect(JSON.parse(await readFile(outPath, 'utf8')).scenes[0].totalGpuP50Ms).toBe(4);
      expect(await readFile(mdPath, 'utf8')).toContain('| 2 | `gpu.prepass` |');
    } finally {
      logSpy.mockRestore();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
