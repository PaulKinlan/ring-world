import { describe, expect, it } from 'vitest';
import {
  buildCommitUrl,
  DEFAULT_HEALTH_URL,
  GITHUB_COMMIT_BASE_URL,
  normalizeCommitSha,
  publishBuildInfoToDocument,
  resolveWebBuildInfo,
} from './build-info.ts';

describe('apps/web/src/build-info (#5333)', () => {
  it('validates commit SHAs, derives GitHub commit URLs, and handles dev/dirty fallbacks cleanly', () => {
    const full = '74289afe1234567890abcdef1234567890abcdef';
    expect(normalizeCommitSha(full.toUpperCase())).toBe(full);
    expect(normalizeCommitSha('74289afe1234-dirty')).toBe('74289afe1234');
    expect(normalizeCommitSha('dev')).toBe('');
    expect(normalizeCommitSha('not-a-sha!')).toBe('');
    expect(buildCommitUrl(full)).toBe(`${GITHUB_COMMIT_BASE_URL}${full}`);
    expect(buildCommitUrl('dev')).toBe('');

    const prod = resolveWebBuildInfo({
      ARCWARD_BUILD: '74289afe1234',
      ARCWARD_BUILD_COMMIT: full,
      ARCWARD_BUILD_TIME: '2026-12-10T04:15:00.000Z',
    });
    expect(prod).toEqual({
      buildId: '74289afe1234',
      commit: full,
      shortCommit: '74289af',
      commitUrl: `${GITHUB_COMMIT_BASE_URL}${full}`,
      healthUrl: DEFAULT_HEALTH_URL,
      builtAt: '2026-12-10T04:15:00.000Z',
    });

    const dev = resolveWebBuildInfo({ ARCWARD_BUILD: 'dev', ARCWARD_BUILD_COMMIT: '' });
    expect(dev.commit).toBe('');
    expect(dev.shortCommit).toBe('dev');
    expect(dev.commitUrl).toBe('');
    expect(dev.healthUrl).toBe('/health');
  });

  it('publishes build metadata cleanly onto document.documentElement.dataset', () => {
    const dataset: Record<string, string> = {};
    const fakeDoc = { documentElement: { dataset } } as unknown as Document;
    const info = resolveWebBuildInfo({
      ARCWARD_BUILD: '74289afe1234',
      ARCWARD_BUILD_COMMIT: '74289afe1234567890abcdef1234567890abcdef',
      ARCWARD_BUILD_TIME: '2026-12-10T04:15:00.000Z',
    });
    publishBuildInfoToDocument(fakeDoc, info);
    expect(dataset.awBuildCommit).toBe('74289afe1234567890abcdef1234567890abcdef');
    expect(dataset.awBuildShort).toBe('74289af');
    expect(dataset.awBuildCommitUrl).toBe(
      `${GITHUB_COMMIT_BASE_URL}74289afe1234567890abcdef1234567890abcdef`,
    );
    expect(dataset.awBuildHealthUrl).toBe('/health');
  });

  it('guards nullish/prototype/array env, strips control chars, pins safe URLs, and isolates read-only dataset writes', () => {
    const inherited = Object.create({ ARCWARD_BUILD: 'evil', ARCWARD_BUILD_COMMIT: 'abcdef1' });
    expect(resolveWebBuildInfo(inherited).buildId).toBe('dev');
    expect(resolveWebBuildInfo(null as unknown as Record<string, string>).buildId).toBe('dev');
    expect(resolveWebBuildInfo([] as unknown as Record<string, string>).buildId).toBe('dev');

    const sanitized = resolveWebBuildInfo({
      ARCWARD_BUILD: 'rel\u0000\u001f-1\u007f',
      ARCWARD_BUILD_TIME: '2026-12-10\u0007Z',
    });
    expect(sanitized.buildId).toBe('rel-1');
    expect(sanitized.builtAt).toBe('2026-12-10Z');

    // Malicious commitUrl/healthUrl passed directly to publishBuildInfoToDocument are sanitized.
    const dataset: Record<string, string> = {};
    const fakeDoc = { documentElement: { dataset } } as unknown as Document;
    publishBuildInfoToDocument(fakeDoc, {
      buildId: 'dev',
      commit: 'abcdef1',
      shortCommit: 'abcdef1',
      commitUrl: 'javascript:alert(1)',
      healthUrl: '//evil.example/health',
      builtAt: '',
    });
    expect(dataset.awBuildCommitUrl).toBe(`${GITHUB_COMMIT_BASE_URL}abcdef1`);
    expect(dataset.awBuildHealthUrl).toBe('/health');

    // Read-only/frozen dataset never throws.
    const frozenDoc = {
      documentElement: { dataset: Object.freeze({}) },
    } as unknown as Document;
    expect(() => publishBuildInfoToDocument(frozenDoc, sanitized)).not.toThrow();
  });
});
