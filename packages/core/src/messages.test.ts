import { describe, expect, it } from 'vitest';
import { parseFlags } from './flags.ts';
import { type AnyMessage, isEnvelope, isMessage, type SimToMain } from './messages.ts';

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
});

describe('flags', () => {
  it('parses ?flags= into a set, ignoring junk', () => {
    expect([...parseFlags('?flags=fly,Debug-Grid,,bad flag!&x=1')]).toEqual(['fly', 'debug-grid']);
    expect(parseFlags('').size).toBe(0);
  });
});
