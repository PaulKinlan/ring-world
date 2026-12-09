import { describe, expect, it } from 'vitest';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  CAPTION_TTL_MS,
  directionIndicator,
  MAX_CAPTIONS,
  pruneCaptions,
  upsertCaption,
} from './captions.ts';

describe('audio-captions state and direction formatting', () => {
  it('exposes the custom event contract and distinct directional indicators', () => {
    expect(AUDIO_SOUNDSCAPE_CUE_EVENT).toBe('arcward:audio-soundscape-cue');
    expect(directionIndicator('left')).toEqual({
      chevron: '‹',
      tag: 'LEFT',
      aria: 'from the left',
    });
    expect(directionIndicator('center')).toEqual({
      chevron: '•',
      tag: 'AHEAD',
      aria: 'ahead or ambient',
    });
    expect(directionIndicator('right')).toEqual({
      chevron: '›',
      tag: 'RIGHT',
      aria: 'from the right',
    });
  });

  it('caps simultaneous lines at MAX_CAPTIONS (2), updates matching kinds, and expires after 3.5 s', () => {
    let slots = upsertCaption(
      [],
      { kind: 'rim-shear', label: 'Rim-wall shear', direction: 'left' },
      1000,
    );
    expect(slots).toHaveLength(1);
    expect(slots[0]?.expiresAtMs).toBe(1000 + CAPTION_TTL_MS);

    // Updating the same cue kind replaces its slot rather than filling both lines.
    slots = upsertCaption(
      slots,
      { kind: 'rim-shear', label: 'Rim-wall shear', direction: 'right' },
      1500,
    );
    expect(slots).toHaveLength(1);
    expect(slots[0]?.direction).toBe('right');
    expect(slots[0]?.chevron).toBe('›');

    slots = upsertCaption(
      slots,
      { kind: 'cave-drips', label: 'Water drips echoing', direction: 'center' },
      2000,
    );
    slots = upsertCaption(
      slots,
      { kind: 'shadow-hush', label: 'Shadow-edge stillness', direction: 'center' },
      2500,
    );
    expect(slots).toHaveLength(MAX_CAPTIONS);
    expect(slots.map((s) => s.kind)).toEqual(['shadow-hush', 'cave-drips']);

    const remaining = pruneCaptions(slots, 2000 + CAPTION_TTL_MS);
    expect(remaining.map((s) => s.kind)).toEqual(['shadow-hush']);
    expect(pruneCaptions(remaining, 2500 + CAPTION_TTL_MS)).toHaveLength(0);
  });

  it('ignores malformed or empty caption cues without throwing', () => {
    expect(upsertCaption([], { kind: '', label: 'Empty', direction: 'left' }, 0)).toEqual([]);
    expect(upsertCaption([], { kind: 'rim-shear', label: '   ', direction: 'left' }, 0)).toEqual(
      [],
    );
    expect(
      upsertCaption(
        [],
        {
          kind: 'water-rush',
          label: 'Rushing water',
          direction: 'unknown' as 'center',
        },
        Number.NaN,
      )[0]?.direction,
    ).toBe('center');

    expect(upsertCaption(null as never, null as never, 0)).toEqual([]);
    expect(pruneCaptions(null as never, 0)).toEqual([]);
    expect(
      pruneCaptions(
        [
          null as never,
          {
            kind: 'bad',
            label: 'Bad',
            direction: 'center',
            chevron: '•',
            tag: 'AHEAD',
            ariaText: 'Bad',
            expiresAtMs: Number.POSITIVE_INFINITY,
          },
        ],
        100,
      ),
    ).toEqual([]);
  });
});
