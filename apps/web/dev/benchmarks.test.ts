import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { decodePublicBenchmarksSnapshot } from '../src/benchmarks/decoders.ts';
import {
  BENCHMARKS_DATA_PATH,
  copyBenchmarksSnapshot,
  resolveBenchmarksSnapshotFile,
} from './benchmarks.ts';

const tmp = mkdtempSync(join(tmpdir(), 'arcward-benchmarks-plugin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('benchmarksDataPlugin & live repo snapshot invariants (#5629)', () => {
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

  it('decodes the real committed docs/perf/public-benchmarks-snapshot.json (#5627) cleanly', () => {
    const repoRoot = resolve(import.meta.dirname, '../../..');
    const file = resolveBenchmarksSnapshotFile(repoRoot, BENCHMARKS_DATA_PATH);
    expect(file).toBe(join(repoRoot, 'docs/perf/public-benchmarks-snapshot.json'));
    if (!file) return;

    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const decoded = decodePublicBenchmarksSnapshot(raw);
    expect(decoded).not.toBeNull();
    expect(decoded?.v).toBe(1);
    expect(decoded?.gpuLedger.length).toBeGreaterThanOrEqual(1);
    expect(decoded?.subsystems.length).toBe(21);
    expect(decoded?.coverage.totalPackages).toBe(19);
    expect(decoded?.wasmFleetSummary.totalModules).toBeGreaterThan(0);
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

    const rawCombinedGz = gzipSync(Buffer.from(combined, 'utf8')).byteLength;
    expect(rawCombinedGz).toBeLessThanOrEqual(25 * 1024);
  });
});
