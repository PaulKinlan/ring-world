import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArgs } from './args.ts';
import { formatEvents, formatFrames, time } from './format.ts';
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

  it('keeps device and quality cohorts separate and budgets each window', () => {
    const g = fixture();
    try {
      g.db.exec(`UPDATE hists SET quality='high' WHERE id='h2';
        UPDATE hists SET quality='low', session='phone' WHERE id='h1';
        INSERT INTO hists (id,received_at,session,thread,name,t,count,p50,p95,p99,max,quality)
        VALUES ('h4',1,'phone','main','frame.ms',1,10,8,15,16,17,'high');
        INSERT INTO events (id,received_at,session,thread,name,t,data_json)
        VALUES ('boot',1,'phone','main','obs.start',1,'{"platform":"Android","hardwareConcurrency":8}');`);
      const args = parseArgs(['frames', '--budget', 'low:33', '--budget', 'high:10'], {}, T);
      const output = runOnce(g.db, args);
      expect(output).toContain('Android');
      expect(output).toContain('low');
      expect(JSON.parse(runOnce(g.db, { ...args, json: true }))).toMatchObject([
        { quality: null, budget: 16.6 },
        {
          quality: 'low',
          platform: 'Android',
          hardwareConcurrency: 8,
          windows: 1,
          budget: 33,
          overBudget: 0,
        },
        { quality: 'high', platform: 'Android', windows: 1, budget: 10, overBudget: 1 },
        { quality: 'high', platform: null, windows: 1, budget: 10, overBudget: 1 },
      ]);
    } finally {
      g.dispose();
    }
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

    // Circular / BigInt values in event/report payloads do not throw inside short().
    const cyc: Record<string, unknown> = { big: 1n };
    cyc.self = cyc;
    const out = formatEvents([
      {
        id: 'ev-cyc',
        received_at: T,
        session: 's1',
        thread: 'main',
        name: 'custom',
        t: T,
        data: cyc,
        build: null,
        address: null,
      },
    ]);
    expect(out).toContain('custom');
  });
});
