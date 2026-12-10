import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildGpuScoreboard,
  COALESCED_TERRAIN_NOTE,
  defaultScoreboardBudgets,
  formatScoreboardJson,
  formatScoreboardMarkdown,
  parseScoreboardArgs,
  RESOLVE_AND_POST_METRICS,
  runScoreboardCli,
  SCOREBOARD_FRAME_BUDGET_MS,
  SCOREBOARD_GROUP_BUDGETS_MS,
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

    // `gpu.prepass` (0.900 ms) exceeds hero budget (0.400 ms). `gpu.terrain` (1.750 ms) is coalesced
    // (no separate trees/groundcover pass), so it is within the 4.400 ms terrain + treesAndGroundCover budget.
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

  it('mirrors packages/core GPU_PASS_BUDGETS_MS group numbers for both tiers (#4731)', () => {
    expect(SCOREBOARD_GROUP_BUDGETS_MS.hero).toEqual({
      terrain: 2.2,
      treesAndGroundCover: 2.2,
      resolveAndPost: 0.6,
    });
    expect(SCOREBOARD_GROUP_BUDGETS_MS.laptop).toEqual({
      terrain: 1.8,
      treesAndGroundCover: 1.3,
      resolveAndPost: 0.7,
    });
    expect(RESOLVE_AND_POST_METRICS).toEqual(['gpu.resolve', 'gpu.post']);
  });

  it('budgets coalesced gpu.terrain against terrain + treesAndGroundCover on hero and laptop (#4731)', () => {
    const baseScene = makeReport().scenes[0];
    if (!baseScene) throw new Error('expected base scene');

    // Hero: 4.38 ms coalesced terrain (Scoreboard v5 worst case) passes the 4.4 ms group budget.
    const hero = buildGpuScoreboard(
      makeReport({
        scenes: [
          {
            ...baseScene,
            scene: 'hero-coalesced',
            quality: 'high',
            passes: { 'gpu.terrain': hist(4.38, 4.9), 'gpu.trees': hist(0, 0) },
          },
        ],
      }),
    );
    const heroTerrain = hero.scenes[0]?.passes.find((p) => p.metric === 'gpu.terrain');
    expect(heroTerrain?.budgetMs).toBe(4.4);
    expect(heroTerrain?.budgetDeltaMs).toBe(-0.02);
    expect(heroTerrain?.verdict).toBe('pass');
    expect(heroTerrain?.budgetNote).toBe(COALESCED_TERRAIN_NOTE);
    expect(hero.topBottlenecks[0]?.budgetMs).toBe(4.4);

    // Laptop: 1.8 + 1.3 = 3.1 ms. 3.0 ms passes, 3.2 ms is over.
    const laptopScene = (p50: number) =>
      buildGpuScoreboard(
        makeReport({
          scenes: [
            {
              ...baseScene,
              scene: `laptop-${p50}`,
              quality: 'low',
              passes: { 'gpu.terrain': hist(p50) },
            },
          ],
        }),
      ).scenes[0]?.passes[0];
    expect(laptopScene(3.0)?.budgetMs).toBe(3.1);
    expect(laptopScene(3.0)?.verdict).toBe('pass');
    expect(laptopScene(3.2)?.verdict).toBe('over');
    expect(laptopScene(3.2)?.budgetDeltaMs).toBe(0.1);

    // Separate tree / groundcover color passes: gpu.terrain keeps its own 2.2 ms line.
    const split = buildGpuScoreboard(
      makeReport({
        scenes: [
          {
            ...baseScene,
            scene: 'hero-split',
            passes: {
              'gpu.terrain': hist(2.39),
              'gpu.trees': hist(1.1),
              'gpu.groundcover': hist(0.4),
            },
          },
        ],
      }),
    );
    const splitTerrain = split.scenes[0]?.passes.find((p) => p.metric === 'gpu.terrain');
    expect(splitTerrain?.budgetMs).toBe(2.2);
    expect(splitTerrain?.verdict).toBe('over');
    expect(splitTerrain?.budgetNote).toBeNull();

    // An explicit override always wins over the coalesced group budget.
    const overridden = buildGpuScoreboard(
      makeReport({
        scenes: [{ ...baseScene, scene: 'override', passes: { 'gpu.terrain': hist(3.0) } }],
      }),
      { 'gpu.terrain': 2.5 },
    );
    expect(overridden.scenes[0]?.passes[0]?.budgetMs).toBe(2.5);
    expect(overridden.scenes[0]?.passes[0]?.verdict).toBe('over');
    expect(overridden.scenes[0]?.passes[0]?.budgetNote).toBeNull();
  });

  it('emits a combined resolveAndPost group verdict even when each pass alone is within 0.6 ms (#4731)', () => {
    const baseScene = makeReport().scenes[0];
    if (!baseScene) throw new Error('expected base scene');

    // Default report: resolve 0.50 + post 0.55 = 1.05 ms vs hero 0.6 ms.
    const board = buildGpuScoreboard(makeReport());
    const scene = board.scenes[0];
    expect(scene?.passes.find((p) => p.metric === 'gpu.resolve')?.verdict).toBe('pass');
    expect(scene?.passes.find((p) => p.metric === 'gpu.post')?.verdict).toBe('pass');
    expect(scene?.groups).toEqual([
      {
        group: 'resolveAndPost',
        metrics: ['gpu.resolve', 'gpu.post'],
        p50Ms: 1.05,
        budgetMs: 0.6,
        budgetDeltaMs: 0.45,
        verdict: 'over',
      },
    ]);

    // Laptop ceiling is 0.7 ms: 0.3 + 0.35 = 0.65 passes.
    const laptop = buildGpuScoreboard(
      makeReport({
        scenes: [
          {
            ...baseScene,
            scene: 'laptop-rp',
            quality: 'low',
            passes: { 'gpu.post': hist(0.35), 'gpu.resolve': hist(0.3), 'gpu.sky': hist(0.2) },
          },
        ],
      }),
    );
    expect(laptop.scenes[0]?.groups[0]?.budgetMs).toBe(0.7);
    expect(laptop.scenes[0]?.groups[0]?.p50Ms).toBe(0.65);
    expect(laptop.scenes[0]?.groups[0]?.verdict).toBe('pass');

    // Only one member present still yields a group row; none present yields no group.
    const resolveOnly = buildGpuScoreboard(
      makeReport({
        scenes: [{ ...baseScene, scene: 'resolve-only', passes: { 'gpu.resolve': hist(0.64) } }],
      }),
    );
    expect(resolveOnly.scenes[0]?.groups[0]?.metrics).toEqual(['gpu.resolve']);
    expect(resolveOnly.scenes[0]?.groups[0]?.verdict).toBe('over');
    const none = buildGpuScoreboard(
      makeReport({
        scenes: [{ ...baseScene, scene: 'no-rp', passes: { 'gpu.sky': hist(0.3) } }],
      }),
    );
    expect(none.scenes[0]?.groups).toEqual([]);

    // Software adapters never claim a pass/over verdict for groups either.
    const sw = buildGpuScoreboard(
      makeReport({
        scenes: [{ ...baseScene, scene: 'sw', isSoftwareAdapter: true }],
      }),
    );
    expect(sw.scenes[0]?.groups[0]?.verdict).toBe('software-untrusted');

    // Markdown surfaces the group table and the coalesced terrain note.
    const md = formatScoreboardMarkdown(board);
    expect(md).toContain('| Group | Passes | p50 (ms) | Budget (ms) | Delta (ms) | Verdict |');
    expect(md).toContain(
      '| `resolveAndPost` | `gpu.resolve` + `gpu.post` | 1.050 | 0.600 | +0.450 | over |',
    );
    expect(md).toContain(`_\`gpu.terrain\`: ${COALESCED_TERRAIN_NOTE} = 4.400 ms._`);
  });
});
