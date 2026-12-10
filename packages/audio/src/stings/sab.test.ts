import { SEQ_INDEX } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { createStingPlayer } from './player.ts';
import {
  createStingBuffer,
  emptyStingSharedState,
  readStingParams,
  readStingSeq,
  STING_SNAPSHOT_BYTES,
  stingViews,
  writeStingParams,
} from './shared.ts';

function makeMockAudioCtx(): BaseAudioContext {
  return {
    state: 'running',
    sampleRate: 48_000,
    destination: {},
    createGain: () => ({
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createBuffer: (_ch: number, len: number, sr: number) => {
      const ch0 = new Float32Array(len);
      const ch1 = new Float32Array(len);
      return {
        sampleRate: sr,
        length: len,
        getChannelData: (c: number) => (c === 0 ? ch0 : ch1),
      };
    },
    createBufferSource: () => ({
      buffer: null,
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }),
  } as unknown as BaseAudioContext;
}

describe('stings lock-free SAB seqlock transport', () => {
  it('roundtrips uiGain, musicGain, mono, and seed across int32 wraparound and syncs createStingPlayer lock-free', () => {
    expect(() => stingViews(new ArrayBuffer(8))).toThrow(RangeError);
    expect(STING_SNAPSHOT_BYTES).toBe(64);

    const { buffer, views } = createStingBuffer();
    expect(buffer).toBeInstanceOf(SharedArrayBuffer);

    const player = createStingPlayer(makeMockAudioCtx(), {
      paramsBuffer: buffer as SharedArrayBuffer,
    });
    expect(player.paramsBuffer).toBe(buffer);

    player.setUiGain(1.2);
    player.setMusicGain(0.45);
    player.setMono(true);
    player.setSeed(0x1234_5678);

    const state = emptyStingSharedState();
    expect(readStingParams(views, state)).toBe(true);
    expect(state.uiGain).toBeCloseTo(1.2, 5);
    expect(state.musicGain).toBeCloseTo(0.45, 5);
    expect(state.mono).toBe(true);

    // Cross-thread writer muting UI gain via SAB seqlock takes effect on next play() without postMessage.
    views.i32[SEQ_INDEX] = -2;
    writeStingParams(views, { uiGain: 0, musicGain: 0.9, mono: false }, 99);
    expect(readStingSeq(views)).toBe(2);
    expect(player.play('ui-click')).toBe(false);
    expect(player.play('discovery')).toBe(true);
    player.dispose();

    const copyPlayer = createStingPlayer(makeMockAudioCtx(), { forceCopyParams: true });
    expect(copyPlayer.paramsBuffer).toBeNull();
    copyPlayer.dispose();
  });
});
