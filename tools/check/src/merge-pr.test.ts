import { describe, expect, it } from 'vitest';
import { evidenceBlocker } from './merge-pr.ts';

const head = '4b6fd3a0d412eb4acd3cfc21c206e620ad8932b5';
const pass = {
  authorAssociation: 'OWNER',
  body: '[fleet gh-7197] pnpm check passed on 4b6fd3a0d in 132 s',
};
const review = {
  authorAssociation: 'OWNER',
  state: 'COMMENTED',
  commit: { oid: head },
  body: '[fleet rev-7247] VERDICT: PASS on head 4b6fd3a0 — correctness: PASS; performance: PASS; security: PASS',
};

describe('merge evidence on the checked head', () => {
  it('blocks #7247 until both the check and the review catch up after merging main', () => {
    const stale = { ...review, body: review.body.replace('4b6fd3a0', '7a89bb72') };
    const comments = [
      { ...pass, body: pass.body.replace('4b6fd3a0d', '7a89bb726') },
      { ...pass, body: 'started a fresh check on 4b6fd3a0d' },
    ];
    expect(evidenceBlocker(head, comments, [stale])).toMatch(/check/);
    expect(evidenceBlocker(head, [...comments, pass], [stale])).toMatch(/review/);
    expect(evidenceBlocker(head, [...comments, pass], [stale, review])).toBeNull();
  });

  it('rejects untrusted, quoted, truncated and conflicting check evidence', () => {
    for (const comment of [
      { ...pass, authorAssociation: 'NONE' },
      { ...pass, body: `> ${pass.body}` },
      { ...pass, body: pass.body.replace('4b6fd3a0d', '4b6f') },
      { ...pass, body: pass.body.replace('4b6fd3a0d', '4b6fd3a0df') },
    ])
      expect(evidenceBlocker(head, [comment], [review])).toMatch(/check/);
  });

  it('honours a later failed run on the same head', () => {
    const failed = { ...pass, body: pass.body.replace('passed', 'FAILED') };
    expect(evidenceBlocker(head, [pass, failed], [review])).toMatch(/check/);
  });

  it('does not fall back to a prior PASS when the latest verdict is invalid', () => {
    for (const invalid of [
      { ...review, commit: { oid: '7a89bb726' } },
      { ...review, state: 'DISMISSED' },
      { ...review, state: 'CHANGES_REQUESTED' },
      { ...review, authorAssociation: 'NONE' },
      { ...review, body: review.body.replace('rev-7247', 'gh-7197') },
      { ...review, body: review.body.replace('security: PASS', 'security: FAIL') },
      { ...review, body: review.body.replace('VERDICT: PASS', 'VERDICT: FAIL') },
    ])
      expect(evidenceBlocker(head, [pass], [review, invalid])).toMatch(/review/);
  });
});
