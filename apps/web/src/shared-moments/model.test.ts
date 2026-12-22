import { describe, expect, it } from 'vitest';
import { formatCountdown, type MomentInput, type MomentPeer, SharedMoments } from './model.ts';

const DAY_S = 4_320;
const peer = (over: Partial<MomentPeer> = {}): MomentPeer => ({
  id: 7,
  distanceM: 20,
  emote: 'none',
  ...over,
});
const at = (nowMs: number, over: Partial<MomentInput> = {}): MomentInput => ({
  nowMs,
  ringS: nowMs / 1000,
  nextDawnS: DAY_S,
  previewing: false,
  visible: true,
  peers: [peer()],
  ...over,
});

describe('company', () => {
  it('says nothing and offers nothing when alone', () => {
    const m = new SharedMoments();
    expect(m.step(at(0, { peers: [] }))).toEqual({
      line: '',
      canWave: false,
      canLight: false,
      raiseLight: false,
    });
  });

  it('notices someone once, then is quiet', () => {
    const m = new SharedMoments();
    expect(m.step(at(0)).line).toBe('Another explorer is here.');
    expect(m.step(at(7_000)).line).toBe('');
    m.step(at(8_000, { peers: [] }));
    expect(m.step(at(20_000)).line).toBe('');
    m.step(at(21_000, { peers: [] }));
    expect(m.step(at(21_000 + 6 * 60_000)).line).toBe('Another explorer is here.');
  });

  it('offers a wave up close and a light further off, unless the player is hidden', () => {
    const m = new SharedMoments();
    expect(m.step(at(0))).toMatchObject({ canWave: true, canLight: true });
    const far = [peer({ distanceM: 700 })];
    expect(m.step(at(1, { peers: far }))).toMatchObject({ canWave: false, canLight: true });
    expect(m.step(at(2, { visible: false }))).toMatchObject({ canWave: false, canLight: false });
  });
});

describe('waving', () => {
  it('a wave seen, then returned', () => {
    const m = new SharedMoments();
    m.step(at(0));
    expect(m.step(at(1_000, { peers: [peer({ emote: 'wave' })] })).line).toBe(
      'Someone is waving to you.',
    );
    m.gesture('wave', 2_000);
    expect(m.step(at(2_000, { peers: [peer({ emote: 'wave' })] })).line).toBe('You wave back.');
  });

  it('a wave sent, then answered', () => {
    const m = new SharedMoments();
    m.step(at(0));
    m.gesture('wave', 1_000);
    expect(m.step(at(1_000)).line).toBe('You wave.');
    expect(m.step(at(4_000, { peers: [peer({ emote: 'wave' })] })).line).toBe(
      'You waved to each other.',
    );
  });

  it('a late wave is a new greeting', () => {
    const m = new SharedMoments();
    m.step(at(0));
    m.gesture('wave', 1_000);
    expect(m.step(at(30_000, { peers: [peer({ emote: 'wave' })] })).line).toBe(
      'Someone is waving to you.',
    );
  });
});

describe('dawn together', () => {
  const near = (s: number, over: Partial<MomentInput> = {}) =>
    at(s * 1000, { ringS: s, nextDawnS: s < DAY_S ? DAY_S : DAY_S * 2, ...over });

  it('counts down, then the light comes up once', () => {
    const m = new SharedMoments();
    m.step(near(DAY_S - 200));
    expect(m.step(near(DAY_S - 130)).line).toBe('');
    expect(m.step(near(DAY_S - 72)).line).toBe('Dawn reaches you both in 1:12');
    m.step(near(DAY_S - 0.2));
    expect(m.step(near(DAY_S + 0.05))).toMatchObject({
      line: 'Dawn. You are watching it together.',
      raiseLight: true,
    });
    expect(m.step(near(DAY_S + 0.3))).toMatchObject({
      line: 'Dawn. You are watching it together.',
      raiseLight: false,
    });
    expect(m.step(near(DAY_S + 11)).line).toBe('');
  });

  it('says all for more than two', () => {
    const m = new SharedMoments();
    const peers = [peer(), peer({ id: 8 })];
    m.step(near(DAY_S - 200, { peers }));
    expect(m.step(near(DAY_S - 60, { peers })).line).toBe('Dawn reaches you all in 1:00');
  });

  it.each([
    ['alone', { peers: [] }],
    ['with someone too far away to share it', { peers: [peer({ distanceM: 600 })] }],
    ['while looking at another time', { previewing: true }],
    ['on a ring with no dawn', { nextDawnS: null }],
  ])('does not happen %s', (_name, over) => {
    const m = new SharedMoments();
    m.step(near(DAY_S - 200, over));
    expect(m.step(near(DAY_S - 60, over)).line).toBe('');
    m.step(near(DAY_S - 0.2, over));
    expect(m.step(near(DAY_S + 0.1, over))).toMatchObject({ line: '', raiseLight: false });
  });

  it('a dawn missed in a hidden tab is not claimed', () => {
    const m = new SharedMoments();
    m.step(near(DAY_S - 200));
    m.step(near(DAY_S - 60));
    expect(m.step(near(DAY_S + 300)).raiseLight).toBe(false);
  });

  it('a hidden player still sees the line but holds up no light', () => {
    const m = new SharedMoments();
    m.step(near(DAY_S - 0.2, { visible: false }));
    expect(m.step(near(DAY_S + 0.1, { visible: false }))).toMatchObject({
      line: 'Dawn. You are watching it together.',
      raiseLight: false,
    });
  });
});

it('formats a countdown', () => {
  expect([0, 0.2, 9, 60, 119.5].map(formatCountdown)).toEqual([
    '0:00',
    '0:01',
    '0:09',
    '1:00',
    '2:00',
  ]);
});
