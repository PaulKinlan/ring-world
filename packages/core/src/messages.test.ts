import { describe, expect, it } from 'vitest';
import { parseFlags } from './flags.ts';
import {
  type AnyMessage,
  type DebugHop,
  isEnvelope,
  isMessage,
  type MainToSim,
  PROTOCOL_VERSION,
  type SimToMain,
} from './messages.ts';

describe('messages', () => {
  it('recognises current-version messages only', () => {
    const m: SimToMain = { v: 1, type: 'survey', kind: 'arch', distanceM: 1.5e11 };
    expect(isMessage(m)).toBe(true);
    expect(isMessage({ v: 2, type: 'survey' })).toBe(false);
    expect(isMessage({ type: 'survey' })).toBe(false);
    expect(isMessage(null)).toBe(false);
    // The right envelope with a type no thread sends is not one of our messages.
    expect(isEnvelope({ v: 1, type: 'nope' })).toBe(true);
    expect(isMessage({ v: 1, type: 'nope' })).toBe(false);
    expect(isMessage({ v: 1, type: 'toString' })).toBe(false);
    // Worldgen jobs are payloads inside transport's job envelope, not messages of their own.
    expect(isMessage({ v: 1, type: 'genTile' })).toBe(false);
    expect(isMessage({ v: 1, type: 'genPlants' })).toBe(false);
    expect(isMessage({ v: 1, type: 'genTreeMesh' })).toBe(false);
    expect(isMessage({ v: 1, type: 'setRing', spec: {} })).toBe(true);

    // Every AnyMessage type passes isMessage.
    const allTypes: readonly AnyMessage['type'][] = [
      'init',
      'resize',
      'setRing',
      'setQuality',
      'snapshot',
      'ready',
      'firstFrame',
      'fatal',
      'setTimeScale',
      'setTime',
      'teleport',
      'setMode',
      'setFlySpeed',
      'debugHop',
      'followPath',
      'view',
      'survey',
      'pathDone',
      'obs',
    ];
    for (const type of allTypes) {
      expect(isMessage({ v: 1, type }), `type ${type}`).toBe(true);
    }
  });

  it('recognises setFlySpeed and all sim-relative debugHop variants', () => {
    const speedMsg: MainToSim = { v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: 3 };
    expect(isMessage(speedMsg)).toBe(true);

    const hops: readonly DebugHop[] = [
      { kind: 'ground' },
      { kind: 'offset', dh: 200 },
      { kind: 'offset', ds: 10_000, du: -50, dh: 5_000 },
      { kind: 'altitude', altM: 50_000 },
    ];
    for (const hop of hops) {
      const msg: Extract<MainToSim, { type: 'debugHop' }> = {
        v: PROTOCOL_VERSION,
        type: 'debugHop',
        ...hop,
      };
      expect(isMessage(msg), `debugHop ${hop.kind}`).toBe(true);

      // Verify discriminated narrowing works on extracted MainToSim<'debugHop'> (Channel.on shape).
      const label = (() => {
        switch (msg.kind) {
          case 'ground':
            return 'ground';
          case 'offset':
            return `offset:${msg.ds ?? 0},${msg.du ?? 0},${msg.dh ?? 0}`;
          case 'altitude':
            return `altitude:${msg.altM}`;
        }
      })();
      expect(label.startsWith(hop.kind)).toBe(true);
    }
  });
});

describe('flags', () => {
  it('parses ?flags= into a set, ignoring junk', () => {
    expect([...parseFlags('?flags=fly,Debug-Grid,,bad flag!&x=1')]).toEqual(['fly', 'debug-grid']);
    expect(parseFlags('').size).toBe(0);
  });
});
