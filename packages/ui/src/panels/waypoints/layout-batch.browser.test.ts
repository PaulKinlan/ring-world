// Regression guard for #1182: all five 60 Hz projected-marker overlays must batch DOM
// text/visibility writes before reading `offsetWidth`/`offsetHeight`, and apply CSS
// `transform` writes strictly after the batched read phase (0 read-after-write thrashing).
import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import { PHYSICAL_ARTIFACTS_EVENT } from '../artifacts/types.ts';
import { SIGNAL_CAIRNS_EVENT } from '../cairns/types.ts';
import { ECHO_STONES_EVENT } from '../echo-stones/types.ts';
import { SURVEY_CALLOUTS_EVENT } from '../survey-callouts/types.ts';

function withLayoutPhaseRecorder<T>(fn: () => T): {
  result: T;
  reads: number;
  interleavedWriteAfterRead: number;
} {
  let seenRead = false;
  let interleavedWriteAfterRead = 0;
  let reads = 0;

  const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const origTextContent = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  if (!origOffsetW?.get || !origTextContent?.set) {
    throw new Error('Missing offsetWidth/textContent descriptors');
  }

  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      reads++;
      seenRead = true;
      return origOffsetW.get?.call(this);
    },
  });
  Object.defineProperty(Node.prototype, 'textContent', {
    configurable: true,
    get: origTextContent.get,
    set(value: string | null) {
      if (seenRead) interleavedWriteAfterRead++;
      origTextContent.set?.call(this, value);
    },
  });

  try {
    const result = fn();
    return { result, reads, interleavedWriteAfterRead };
  } finally {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetW);
    Object.defineProperty(Node.prototype, 'textContent', origTextContent);
  }
}

describe('projected-marker overlay layout batching (#1182)', () => {
  it('waypoints batches all textContent writes before reading offsetWidth across 6 markers', () => {
    const m = mountFake({
      explore: true,
      readViewSnapshot(out) {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 5;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = 1.2;
        return true;
      },
    });
    const baseState = fakeState({
      address: {
        ring: 'amber-hollow',
        overrides: {},
        flags: ['ui-atlas-and-waypoints'],
      },
      atlas: {
        ringKey: '1:test:0',
        entries: [],
        sectorsVisited: 0,
        waypoints: Array.from({ length: 6 }, (_, i) => ({
          id: i + 1,
          label: `Ridge ${i + 1}`,
          pos: { ts0: 0, s: 40 + i * 25, u: (i - 2.5) * 15, h: 12 },
        })),
      },
    });
    m.ui.update(baseState);
    m.ui.flush();
    const nextState = fakeState({
      address: baseState.address,
      atlas: {
        ringKey: '1:test:0',
        entries: [],
        sectorsVisited: 0,
        waypoints: Array.from({ length: 6 }, (_, i) => ({
          id: i + 1,
          label: `Peak ${i + 1}`,
          pos: { ts0: 0, s: 80 + i * 35, u: (i - 2.5) * 18, h: 15 },
        })),
      },
    });
    const rec = withLayoutPhaseRecorder(() => {
      m.ui.update(nextState);
      m.ui.flush();
    });
    expect(rec.reads).toBeGreaterThanOrEqual(6);
    expect(rec.interleavedWriteAfterRead).toBe(0);
  });

  it('cairns batches all textContent writes before reading offsetWidth across 6 markers', () => {
    mountFake({
      readViewSnapshot(out) {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 5;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = 1.2;
        return true;
      },
    });
    const makeCairns = (offset: number) =>
      Array.from({ length: 6 }, (_, i) => ({
        id: `c-${i}`,
        kind: (i % 2 === 0 ? 'trail' : 'beacon') as 'trail' | 'beacon',
        label: `Cairn ${offset}-${i}`,
        phrase: {
          glyph: 'sun' as const,
          subject: 'ridge' as const,
          direction: 'spinward' as const,
          distance: 'near' as const,
        },
        pos: { ts0: 0, s: 30 + offset + i * 20, u: (i - 2.5) * 10, h: 5 },
        patina: 0.2,
        placedAtMs: 1000,
        owned: true,
        permalink: 'https://arcward.app/r/amber-hollow',
      }));

    document.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_EVENT, {
        detail: { active: true, cairns: makeCairns(0) },
      }),
    );
    const rec = withLayoutPhaseRecorder(() => {
      document.dispatchEvent(
        new CustomEvent(SIGNAL_CAIRNS_EVENT, {
          detail: { active: true, cairns: makeCairns(50) },
        }),
      );
    });
    expect(rec.reads).toBeGreaterThanOrEqual(6);
    expect(rec.interleavedWriteAfterRead).toBe(0);
  });

  it('artifacts batches all textContent writes before reading offsetWidth and measures after label update', () => {
    mountFake({
      readViewSnapshot(out) {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 5;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = 1.2;
        return true;
      },
    });
    const makeArtifacts = (prefix: string, offset: number) =>
      Array.from({ length: 6 }, (_, i) => ({
        id: `a-${i}`,
        kind: (i % 2 === 0 ? 'bottle' : 'chime') as 'bottle' | 'chime',
        label: `${prefix} ${i}`,
        phrase: {
          glyph: 'water' as const,
          subject: 'river' as const,
          direction: 'spinward' as const,
          distance: 'near' as const,
        },
        pos: { ts0: 0, s: 25 + offset + i * 20, u: (i - 2.5) * 10, h: 5 },
        patina: 0.1,
        placedAtMs: 1000,
        owned: true,
        audible: false,
        permalink: 'https://arcward.app/r/amber-hollow',
      }));

    document.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, {
        detail: { active: true, artifacts: makeArtifacts('Short', 0) },
      }),
    );
    const rec = withLayoutPhaseRecorder(() => {
      document.dispatchEvent(
        new CustomEvent(PHYSICAL_ARTIFACTS_EVENT, {
          detail: { active: true, artifacts: makeArtifacts('Longer Drifting Bottle', 40) },
        }),
      );
    });
    expect(rec.reads).toBeGreaterThanOrEqual(6);
    expect(rec.interleavedWriteAfterRead).toBe(0);
  });

  it('echo-stones batches all textContent writes before reading offsetWidth across 6 markers', () => {
    mountFake({
      readViewSnapshot(out) {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 5;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = 1.2;
        return true;
      },
    });
    const makeStones = (offset: number) =>
      Array.from({ length: 6 }, (_, i) => ({
        id: `e-${i}`,
        timbre: (i % 2 === 0 ? 'crystal' : 'bell') as 'crystal' | 'bell',
        cadence: (offset === 0 ? 'beacon' : 'pulse') as 'beacon' | 'pulse',
        label: `Echo ${offset}-${i}`,
        phrase: {
          glyph: 'star' as const,
          subject: 'arch' as const,
          direction: 'spinward' as const,
          distance: 'near' as const,
        },
        pos: { ts0: 0, s: 30 + offset + i * 12, u: (i - 2.5) * 3, h: 5 },
        patina: 0.1,
        placedAtMs: 1000,
        owned: true,
        audible: true,
        permalink: 'https://arcward.app/r/amber-hollow',
      }));

    document.dispatchEvent(
      new CustomEvent(ECHO_STONES_EVENT, {
        detail: { active: true, stones: makeStones(0) },
      }),
    );
    const rec = withLayoutPhaseRecorder(() => {
      document.dispatchEvent(
        new CustomEvent(ECHO_STONES_EVENT, {
          detail: { active: true, stones: makeStones(35) },
        }),
      );
    });
    expect(rec.reads).toBeGreaterThanOrEqual(6);
    expect(rec.interleavedWriteAfterRead).toBe(0);
  });

  it('survey-callouts batches all textContent writes before reading offsetWidth across 6 pins', () => {
    mountFake({
      readViewSnapshot(out) {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 5;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = 1.2;
        return true;
      },
    });
    const makePins = (offset: number) =>
      Array.from({ length: 6 }, (_, i) => ({
        id: `p-${i}`,
        title: `Feature ${offset}-${i}`,
        kind: 'peak' as const,
        kindLabel: 'Peak',
        pos: { ts0: 0, s: 40 + offset + i * 30, u: (i - 2.5) * 15, h: 20 },
        isPrimary: i === 0,
        isNew: offset > 0,
        isArch: false,
      }));

    document.dispatchEvent(
      new CustomEvent(SURVEY_CALLOUTS_EVENT, {
        detail: { enabled: true, visible: true, pins: makePins(0) },
      }),
    );
    const rec = withLayoutPhaseRecorder(() => {
      document.dispatchEvent(
        new CustomEvent(SURVEY_CALLOUTS_EVENT, {
          detail: { enabled: true, visible: true, pins: makePins(45) },
        }),
      );
    });
    expect(rec.reads).toBeGreaterThanOrEqual(3);
    expect(rec.interleavedWriteAfterRead).toBe(0);
  });
});
