import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArgError, parseArgs } from './args.ts';
import {
  formatErrors,
  formatEvents,
  formatFrames,
  formatReports,
  formatSlow,
  time,
} from './format.ts';
import { followLine, runOnce } from './run.ts';
import { type Fixture, fixture, T } from './test/fixture.ts';

let f: Fixture;
beforeAll(() => {
  f = fixture();
});
afterAll(() => f.dispose());

const run = (...argv: string[]) => runOnce(f.db, parseArgs(argv, {}, T));

describe('runOnce', () => {
  it('prints errors as one JSON array with --json', () => {
    const rows = JSON.parse(run('errors', '--since', '10m', '--json'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ message: 'TypeError: x is undefined', count: 3 });
    expect(run('errors', '--json').split('\n')).toHaveLength(1);
  });

  it('prints every command for people', () => {
    expect(run('errors')).toContain('x3  [sim]  TypeError: x is undefined');
    expect(run('errors')).toContain('at step (sim.ts:10:5)');
    expect(run('reports')).toContain('crash');
    expect(run('events')).toContain('navigation');
    const slow = run('slow');
    expect(slow).toContain('frame.render');
    expect(slow).toContain('render.terrain');
    expect(slow).toContain('long animation frame (window estimated)');
    expect(run('frames')).toMatch(/main\s+frame\.ms\s+2\s+600/);
  });

  it('says so when there is nothing', () => {
    expect(run('errors', '--session', 'nobody')).toBe('No errors.');
    expect(run('slow', '--session', 'nobody')).toBe('No frames over 16.6 ms.');
  });

  it('prefers resolved_stack in errors output and supports --raw-stack (#249)', () => {
    f.insert('errors', {
      id: 'e-mapped',
      fingerprint: 'fp-mapped',
      first_seen: T - 2_000,
      last_seen: T - 1_000,
      count: 2,
      message: 'Mapped boom',
      stack: 'Error: Mapped boom\n    at minified (/assets/app-123.js:1:99)',
      resolved_stack: 'Error: Mapped boom\n    at stepSim (packages/sim/src/step.ts:42:3)',
      build: 'b2',
      thread: 'sim',
      session: 's-mapped',
    });
    const resolvedOut = run('errors', '--session', 's-mapped');
    expect(resolvedOut).toContain('at stepSim (packages/sim/src/step.ts:42:3)');
    expect(resolvedOut).not.toContain('at minified');

    const rawOut = run('errors', '--session', 's-mapped', '--raw-stack');
    expect(rawOut).toContain('at minified (/assets/app-123.js:1:99)');
    expect(rawOut).not.toContain('at stepSim');
  });

  it('prints followed errors, reports and events, and nothing for spans', () => {
    expect(
      followLine({ table: 'errors', last_seen: T, count: 2, thread: 'sim', message: 'boom' }),
    ).toContain('error x2  [sim]  boom');
    expect(followLine({ table: 'spans', id: 'x' })).toBeUndefined();
  });

  it('formats invalid timestamps and non-finite metrics safely instead of throwing (#708)', () => {
    expect(time(Number.NaN)).toBe('?');
    expect(time(Number.POSITIVE_INFINITY)).toBe('?');
    expect(time(1e20)).toBe('?');
    expect(
      formatFrames(
        [
          {
            thread: 'main',
            name: 'frame.ms',
            windows: 1,
            samples: 10,
            p50: Number.NaN,
            p95: Number.POSITIVE_INFINITY,
            p99: undefined as unknown as number,
            max: 12.3,
            overBudget: 0,
          },
        ],
        16.6,
      ),
    ).toContain('12.3');

    // Circular / BigInt payloads and nullish rows/reports never throw in formatters or run helpers.
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(
      formatEvents([
        null as never,
        {
          id: '1',
          received_at: T,
          session: 's',
          thread: null as never,
          name: 'ev',
          t: T,
          data: cyclic,
          build: null,
          address: null,
        },
        {
          id: '2',
          received_at: T,
          session: 's',
          thread: 'sim',
          name: 'big',
          t: T,
          data: 42n,
          build: null,
          address: null,
        },
      ]),
    ).toContain('42');
    expect(formatErrors(null as never)).toBe('No errors.');
    expect(formatReports(null as never)).toBe('No browser reports.');
    expect(formatSlow(null as never)).toContain('No frames over 16.6 ms.');
    expect(
      formatFrames([{ thread: null as never, name: null as never } as never], Number.NaN),
    ).toContain('over 16.6');
    expect(followLine(null as never)).toBeUndefined();
    expect(() => runOnce(f.db, null as never)).toThrow(ArgError);
  });
});
