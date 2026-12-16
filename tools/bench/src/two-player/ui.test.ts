import { describe, expect, it, vi } from 'vitest';
import { parseTwoPlayerArgs } from './args.ts';
import {
  allowUiWrites,
  judgeStep,
  type Observation,
  observeTools,
  sampleAfterApply,
} from './ui.ts';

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
  it('associates nested tool updates only with the remote edit being applied', () => {
    const doc = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', {});
    try {
      observeTools();
      const emit = (name: string, detail: unknown) =>
        doc.dispatchEvent(new CustomEvent(`arcward:${name}`, { detail }));
      const delta = (clientOpId: string, reason = 'remote') =>
        emit('shared-edits-delta', {
          reason,
          op: { kind: 'build', action: 'place', state: 'confirmed', clientOpId },
        });
      emit('building-render', { parts: { count: 2 } });
      doc.addEventListener('arcward:shared-edits-delta', (event) => {
        if ((event as CustomEvent).detail.op.clientOpId === 'applied')
          emit('building-render', { parts: { count: 3 } });
      });
      sampleAfterApply('build');
      delta('local', 'confirmed');
      delta('dropped');
      delta('applied');
      emit('building-render', { parts: { count: 4 } });
      const { remote } = window.twoPlayerTrial;
      expect(remote).toHaveLength(2);
      expect(judgeStep('build', 'dropped', remote)).toBe('no-peer-ui-change');
      expect(judgeStep('build', 'applied', remote)).toBe('passed');
    } finally {
      vi.unstubAllGlobals();
    }
  });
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
