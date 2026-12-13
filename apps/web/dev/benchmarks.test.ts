import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BENCHMARKS_DATA_PATH,
  copyBenchmarksSnapshot,
  resolveBenchmarksSnapshotFile,
} from './benchmarks.ts';

const tmp = mkdtempSync(join(tmpdir(), 'arcward-benchmarks-plugin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('benchmarksDataPlugin helpers (#5629)', () => {
  it('resolves docs/perf/public-benchmarks-snapshot.json when present and copies it to dist/benchmarks/data.json', () => {
    const repoRoot = join(tmp, 'repo-with-snapshot');
    const outDir = join(tmp, 'dist-with-snapshot');
    mkdirSync(join(repoRoot, 'docs', 'perf'), { recursive: true });
    writeFileSync(
      join(repoRoot, 'docs', 'perf', 'public-benchmarks-snapshot.json'),
      '{"v":1,"ok":true}',
    );

    const resolved = resolveBenchmarksSnapshotFile(repoRoot, `${BENCHMARKS_DATA_PATH}?v=1`);
    expect(resolved).toBe(join(repoRoot, 'docs', 'perf', 'public-benchmarks-snapshot.json'));

    const copied = copyBenchmarksSnapshot(repoRoot, outDir);
    expect(copied).toBe(true);
    expect(readFileSync(join(outDir, 'benchmarks', 'data.json'), 'utf8')).toBe('{"v":1,"ok":true}');
  });

  it('returns null / false gracefully when snapshot file is absent or path does not match', () => {
    const repoRoot = join(tmp, 'repo-empty');
    const outDir = join(tmp, 'dist-empty');
    mkdirSync(repoRoot, { recursive: true });

    expect(resolveBenchmarksSnapshotFile(repoRoot, BENCHMARKS_DATA_PATH)).toBeNull();
    expect(resolveBenchmarksSnapshotFile(repoRoot, '/benchmarks/other.json')).toBeNull();
    expect(copyBenchmarksSnapshot(repoRoot, outDir)).toBe(false);
    expect(existsSync(join(outDir, 'benchmarks', 'data.json'))).toBe(false);
  });
});
