import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BENCHMARKS_DATA_PATH,
  copyBenchmarksSnapshot,
  resolveBenchmarksSnapshotFile,
} from './benchmarks.ts';

const tmp = mkdtempSync(join(tmpdir(), 'arcward-benchmarks-plugin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('benchmarksDataPlugin & standalone bundle invariants (#5629)', () => {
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

  it('enforces CSP, zero unsafe HTML sinks, zero engine imports, <= 600 LOC, and <= 25 kB gzip total weight', () => {
    const webRoot = resolve(import.meta.dirname, '..');
    const html = readFileSync(join(webRoot, 'benchmarks/index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).toContain('/src/benchmarks/entry.ts');
    expect(html).toContain('/bench/phone/');

    const sourceFiles = [
      'types.ts',
      'decoders.ts',
      'dom.ts',
      'charts.ts',
      'subsystems-view.ts',
      'community-view.ts',
      'view.ts',
      'entry.ts',
      'snapshot-mirror.ts',
    ];

    const unsafeHtmlRe = new RegExp(
      '\\.\\s*(?:inner' + 'HTML|outer' + 'HTML|insertAdjacent' + 'HTML)',
      'i',
    );
    let combined = html;
    for (const file of sourceFiles) {
      const text = readFileSync(join(webRoot, 'src/benchmarks', file), 'utf8');
      expect(text.split('\n').length, `${file} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(text, `${file} uses unsafe HTML sink`).not.toMatch(unsafeHtmlRe);
      expect(text, `${file} imports engine package`).not.toMatch(
        /@arcward\/(?:render|worldgen|sim|audio)|app\.ts/,
      );
      combined += `\n${text}`;
    }

    // Even unminified source + HTML combined gzips well below the 25 kB ceiling.
    const rawCombinedGz = gzipSync(Buffer.from(combined, 'utf8')).byteLength;
    expect(rawCombinedGz).toBeLessThanOrEqual(25 * 1024);
  });
});
