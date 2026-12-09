import { describe, expect, it } from 'vitest';
import { ArgError, DEFAULT_BUDGET_MS, MAX_INTERVAL_MS, parseArgs, parseSince } from './args.ts';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

describe('parseSince', () => {
  it('reads relative durations', () => {
    expect(parseSince('30s', NOW)).toBe(NOW - 30_000);
    expect(parseSince('10m', NOW)).toBe(NOW - 600_000);
    expect(parseSince('2h', NOW)).toBe(NOW - 7_200_000);
    expect(parseSince('1d', NOW)).toBe(NOW - 86_400_000);
    expect(parseSince('1.5m', NOW)).toBe(NOW - 90_000);
  });
  it('reads ISO times (including surrounding whitespace)', () => {
    expect(parseSince('2026-12-08T11:00:00Z', NOW)).toBe(NOW - 3_600_000);
    expect(parseSince(' 2026-12-08T11:00:00Z ', NOW)).toBe(NOW - 3_600_000);
  });
  it('rejects anything else', () => {
    expect(() => parseSince('yesterday', NOW)).toThrow(ArgError);
    expect(() => parseSince('10', NOW)).toThrow(ArgError);
    expect(() => parseSince('1e309d', NOW)).toThrow(ArgError);
    expect(() => parseSince('10m', Number.NaN)).toThrow(ArgError);
  });
});

describe('parseArgs', () => {
  it('reads a command and its options', () => {
    const a = parseArgs(['errors', '--since', '10m', '--json', '--limit', '5'], {}, NOW);
    expect(a).toMatchObject({ command: 'errors', since: NOW - 600_000, json: true, limit: 5 });
    expect(a.follow).toBe(false);
    expect(a.budget).toBe(DEFAULT_BUDGET_MS);
  });
  it('allows --follow with no command, and ignores a bare --', () => {
    const a = parseArgs(['--', '--follow'], {}, NOW);
    expect(a.follow).toBe(true);
    expect(a.command).toBeUndefined();
  });
  it('takes the database from the environment unless --db is given', () => {
    expect(parseArgs(['errors'], { ARCWARD_LOGS_DB: '/a.sqlite' }).db).toBe('/a.sqlite');
    expect(parseArgs(['errors', '--db', '/b.sqlite'], { ARCWARD_LOGS_DB: '/a.sqlite' }).db).toBe(
      '/b.sqlite',
    );
  });
  it('reads the per-command filters', () => {
    expect(parseArgs(['events', '--name', 'frame.*', '--session', 's1'])).toMatchObject({
      name: 'frame.*',
      session: 's1',
    });
    expect(parseArgs(['slow', '--budget', '33.3']).budget).toBe(33.3);
  });
  it('rejects mistakes with the usage text', () => {
    expect(() => parseArgs([])).toThrow(/usage: pnpm logs/);
    expect(() => parseArgs(['eros'])).toThrow(/unknown command "eros"/);
    expect(() => parseArgs(['errors', '--bogus'])).toThrow(/unknown option --bogus/);
    expect(() => parseArgs(['errors', 'reports'])).toThrow(/one command at a time/);
    expect(() => parseArgs(['errors', '--limit', '0'])).toThrow(/positive/);
    expect(() => parseArgs(['errors', '--limit', '0.5'])).toThrow(ArgError);
    expect(() => parseArgs(['errors', '--limit', '1.5'])).toThrow(ArgError);
    expect(() => parseArgs(['errors', '--limit', '-1'])).toThrow(ArgError);
    expect(() => parseArgs(['errors', '--limit', 'NaN'])).toThrow(ArgError);
    expect(() => parseArgs(['errors', '--limit', 'Infinity'])).toThrow(ArgError);
    expect(parseArgs(['errors', '--limit', '1']).limit).toBe(1);
    expect(() => parseArgs(['errors', '--since'])).toThrow(/needs a value/);
  });
  it('lets --help through without a command', () => {
    expect(parseArgs(['--help']).help).toBe(true);
  });

  it('validates --interval ceiling and --url scheme (#708)', () => {
    expect(parseArgs(['--follow', '--interval', String(MAX_INTERVAL_MS)]).interval).toBe(
      MAX_INTERVAL_MS,
    );
    expect(() => parseArgs(['--follow', '--interval', String(MAX_INTERVAL_MS + 1)])).toThrow(
      ArgError,
    );
    expect(() => parseArgs(['errors', '--remote', '--url', 'not-a-url'])).toThrow(ArgError);
    expect(() => parseArgs(['errors', '--remote', '--url', 'ftp://example.com'])).toThrow(ArgError);
    expect(() =>
      parseArgs(['errors', '--remote'], { ARCWARD_ADMIN_URL: 'file:///etc/passwd' }),
    ).toThrow(ArgError);
    expect(parseArgs(['errors', '--remote', '--url', 'https://arcward.app/']).url).toBe(
      'https://arcward.app',
    );
  });

  it('guards non-string parseSince, nullish argv/env, non-string tokens, and blank env vars', () => {
    expect(() => parseSince(null as never, NOW)).toThrow(ArgError);
    expect(() => parseArgs(null as never, null as never)).toThrow(ArgError);
    const parsed = parseArgs(
      [null as never, 'errors', 42 as never, '--json'],
      { ARCWARD_ADMIN_URL: '   ', ARCWARD_LOGS_DB: '  ' },
      NOW,
    );
    expect(parsed.command).toBe('errors');
    expect(parsed.json).toBe(true);
    expect(parsed.db).toBeUndefined();
    expect(parsed.url).toBe('https://arcward.app');
  });
});
