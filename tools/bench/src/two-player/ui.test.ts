import { describe, expect, it } from 'vitest';
import { parseTwoPlayerArgs } from './args.ts';
import { allowUiWrites, judgeStep, type Observation } from './ui.ts';

const local = 'http://localhost:5173/w/test';
const preview = 'https://trial-arcward.kinlan-test.workers.dev/w/test';

describe('UI trial write gate', () => {
  it('requires explicit opt-in even for local runs, and positive health evidence', () => {
    const opts = parseTwoPlayerArgs([local, '--write']);
    expect(allowUiWrites(opts, 'dev')).toBe(true);
    expect(allowUiWrites(parseTwoPlayerArgs([local]), 'dev')).toBe(false);
    expect(allowUiWrites(parseTwoPlayerArgs([local, '--read-only']), 'dev')).toBe(false);
    for (const env of [undefined, 'prod', 'unknown', 'preview']) {
      expect(allowUiWrites(opts, env)).toBe(false);
    }
  });
  it('accepts only an HTTPS preview reporting preview, never a production or arbitrary host', () => {
    const allow = (url: string, env = 'preview') =>
      allowUiWrites(parseTwoPlayerArgs([url, '--write']), env);
    expect(allow(preview)).toBe(true);
    expect(allow(preview, 'dev')).toBe(false);
    expect(allow(preview, 'prod')).toBe(false);
    expect(allow(preview.replace('https:', 'http:'))).toBe(false);
    expect(allow(preview.replace('trial-', ''))).toBe(false);
    expect(allow('https://arcward.app/w/test')).toBe(false);
    expect(allow('https://other.example/w/test')).toBe(false);
  });
});

describe('controls evidence', () => {
  const remote: Observation = { kind: 'build', action: 'place', id: 'fresh', before: 3, after: 4 };
  it('requires both the exact remote op and a corresponding change in B’s tool', () => {
    expect(judgeStep('build', undefined, [remote])).toBe('no-input-op');
    expect(judgeStep('build', 'other', [remote])).toBe('no-peer-delta');
    expect(judgeStep('dig', 'fresh', [remote])).toBe('no-peer-delta');
    expect(judgeStep('build', 'fresh', [{ ...remote, action: 'remove' }])).toBe('no-peer-delta');
    expect(judgeStep('build', 'fresh', [{ ...remote, after: 3 }])).toBe('no-peer-ui-change');
    expect(judgeStep('build', 'fresh', [remote])).toBe('passed');
    expect(judgeStep('dig', 'fresh', [{ ...remote, kind: 'dig', action: 'carve' }])).toBe('passed');
  });
});
