import { describe, expect, it } from 'vitest';
import {
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  CAPTION_BUILDING_ENCLOSURE_EVENT,
  CAPTION_CRAFT_ENVELOPE_EVENT,
  CAPTION_GEAR_BEACON_EVENT,
  CAPTION_TRANSIT_RELAY_EVENT,
  CAPTION_TRANSITION_COOLDOWN_MS,
  CAPTION_TTL_MS,
  createCrossFeatureCaptionTracker,
  directionIndicator,
  evaluateCrossFeatureCaption,
  MAX_CAPTION_KIND_LEN,
  MAX_CAPTION_LABEL_LEN,
  MAX_CAPTIONS,
  MAX_TRACKED_RELAY_STATIONS,
  pruneCaptions,
  readStoredAudioMuted,
  resetCrossFeatureCaptionTracker,
  upsertCaption,
  writeStoredAudioMuted,
} from './captions.ts';
import { AUDIO_CAPTIONS_CSS } from './panel.ts';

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
  });

  it('emits rate-limited transition-only M4/M5/M6 cross-feature captions and resets cleanly on ring swap', () => {
    const tracker = createCrossFeatureCaptionTracker();

    // 1. M5 shelter hearth transition fires once, ignores steady polls, and respects cooldown on re-entry.
    const hearth1 = evaluateCrossFeatureCaption(
      tracker,
      CAPTION_BUILDING_ENCLOSURE_EVENT,
      { enclosure: 0.85, hearthWarmth: 0.9, dominantMaterial: 'timber' },
      1_000,
    );
    expect(hearth1?.kind).toBe('shelter-hearth');
    expect(hearth1?.label).toBe('Shelter hearth crackling — exterior wind muffled');
    // Steady poll inside shelter emits nothing.
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_BUILDING_ENCLOSURE_EVENT,
        { enclosure: 0.85, hearthWarmth: 0.9 },
        2_000,
      ),
    ).toBeNull();
    // Exiting and re-entering within cooldown emits nothing; after cooldown fires again.
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_BUILDING_ENCLOSURE_EVENT,
        { enclosure: 0, hearthWarmth: 0 },
        3_000,
      ),
    ).toBeNull();
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_BUILDING_ENCLOSURE_EVENT,
        { enclosure: 0.8, hearthWarmth: 0.8 },
        4_000,
      ),
    ).toBeNull();
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_BUILDING_ENCLOSURE_EVENT,
        { enclosure: 0, hearthWarmth: 0 },
        4_500,
      ),
    ).toBeNull();
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_BUILDING_ENCLOSURE_EVENT,
        { enclosure: 0.8, hearthWarmth: 0.8 },
        1_000 + CAPTION_TRANSITION_COOLDOWN_MS + 50,
      )?.kind,
    ).toBe('shelter-hearth');

    // 2. M5 beacon deployed & M4/M5 transit relay online transitions.
    expect(
      evaluateCrossFeatureCaption(tracker, CAPTION_GEAR_BEACON_EVENT, { active: true }, 10_000)
        ?.label,
    ).toBe('Shelter beacon pulsing');
    expect(
      evaluateCrossFeatureCaption(tracker, CAPTION_GEAR_BEACON_EVENT, { active: true }, 11_000),
    ).toBeNull();
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_TRANSIT_RELAY_EVENT,
        { stage: 'salvaged', stationId: 'hub-a' },
        12_000,
      ),
    ).toBeNull();
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_TRANSIT_RELAY_EVENT,
        { stage: 'online', stationId: 'hub-a' },
        12_500,
      )?.label,
    ).toBe('Transit relay chime online');
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_TRANSIT_RELAY_EVENT,
        { stage: 'online', stationId: 'hub-a' },
        25_000,
      ),
    ).toBeNull();

    // 3. M6 craft orbital vacuum boundary transition + ring-change reset.
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_CRAFT_ENVELOPE_EVENT,
        { aeroAuthority: 0.8, rcsAuthority: 0.2, orbitalHandoffReady: false },
        30_000,
      ),
    ).toBeNull();
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_CRAFT_ENVELOPE_EVENT,
        { aeroAuthority: 0.02, rcsAuthority: 0.98, orbitalHandoffReady: true },
        31_000,
      )?.label,
    ).toBe('Vacuum boundary reached — exterior silent');
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_CRAFT_ENVELOPE_EVENT,
        { aeroAuthority: 0, rcsAuthority: 1, orbitalHandoffReady: true },
        40_000,
      ),
    ).toBeNull();

    resetCrossFeatureCaptionTracker(tracker);
    expect(
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_TRANSIT_RELAY_EVENT,
        { stage: 'online', stationId: 'hub-a' },
        50_000,
      )?.label,
    ).toBe('Transit relay chime online');

    // 4. Forced-colors ButtonFace/ButtonText & Highlight focus-visible parity + Clean View rules.
    expect(AUDIO_CAPTIONS_CSS).toContain('background: ButtonFace;');
    expect(AUDIO_CAPTIONS_CSS).toContain('color: ButtonText;');
    expect(AUDIO_CAPTIONS_CSS).toContain('.aw-cap-toggle:focus-visible');
    expect(AUDIO_CAPTIONS_CSS).toContain('.aw-cap-mute:focus-visible');
    expect(AUDIO_CAPTIONS_CSS).toContain('.aw-cap-controls');
    expect(AUDIO_CAPTIONS_CSS).toContain('body.aw-clean .aw-panel.aw-p-audio-captions');
  });

  it('persists HUD audio mute preference safely and exports state contracts (#10443)', () => {
    expect(AUDIO_MUTE_STORAGE_KEY).toBe('arcward.audio.muted.v1');
    expect(AUDIO_MUTE_CHANGE_EVENT).toBe('arcward:audio-mute-change');
    expect(AUDIO_SOUNDSCAPE_STATE_EVENT).toBe('arcward:audio-soundscape-state');
    expect(AUDIO_SOUNDSCAPE_ACTIVE_ATTR).toBe('data-arcward-audio-soundscape');

    const map = new Map<string, string>();
    const store = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(readStoredAudioMuted(store)).toBe(false);
    expect(writeStoredAudioMuted(true, store)).toBe(true);
    expect(readStoredAudioMuted(store)).toBe(true);
    expect(writeStoredAudioMuted(false, store)).toBe(true);
    expect(readStoredAudioMuted(store)).toBe(false);

    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredAudioMuted(broken)).toBe(false);
    expect(writeStoredAudioMuted(true, broken)).toBe(false);
  });

  it('guards prototype-inherited fields, control characters, length caps, relay-station cardinality, clock rebase, and 5-selector Clean View CSS', () => {
    expect(AUDIO_CAPTIONS_CSS).not.toContain('!important');
    expect(AUDIO_CAPTIONS_CSS).toContain('html.aw-clean .aw-panel.aw-p-audio-captions');
    expect(AUDIO_CAPTIONS_CSS).toContain('.aw-clean .aw-panel.aw-p-audio-captions');
    expect(AUDIO_CAPTIONS_CSS).toContain('forced-color-adjust: auto');
    expect(AUDIO_CAPTIONS_CSS).toContain('color: GrayText;');

    // Rejects arrays and prototype-inherited cue fields; strips C0/C1/DEL & caps lengths.
    expect(upsertCaption([], [] as unknown as never, 1_000)).toEqual([]);
    const protoCue = Object.create({ kind: 'rim-shear', label: 'Leaked', direction: 'left' });
    expect(upsertCaption([], protoCue, 1_000)).toEqual([]);

    const slots = upsertCaption(
      [],
      {
        kind: `\u0007rim\t${'k'.repeat(MAX_CAPTION_KIND_LEN + 10)}`,
        label: `\u001b[31mWind\n${'x'.repeat(MAX_CAPTION_LABEL_LEN + 20)}\u007f`,
        direction: 'left',
      },
      1_000,
    );
    expect(slots).toHaveLength(1);
    expect(slots[0]?.kind.length).toBeLessThanOrEqual(MAX_CAPTION_KIND_LEN);
    expect(slots[0]?.label.length).toBeLessThanOrEqual(MAX_CAPTION_LABEL_LEN);
    expect(slots[0]?.kind).not.toContain('\u0007');
    expect(slots[0]?.label).not.toContain('\u001b');
    expect(slots[0]?.label).not.toContain('\u007f');
    expect(pruneCaptions(null as unknown as never[], 1_000)).toEqual([]);

    // Prototype-inherited cross-feature fields are ignored.
    const tracker = createCrossFeatureCaptionTracker();
    const protoEnc = Object.create({ enclosure: 0.9, hearthWarmth: 0.9, pressurized: true });
    expect(
      evaluateCrossFeatureCaption(tracker, CAPTION_BUILDING_ENCLOSURE_EVENT, protoEnc, 5_000),
    ).toBeNull();
    const protoCraft = Object.create({ orbitalHandoffReady: true, aeroAuthority: 0 });
    expect(
      evaluateCrossFeatureCaption(tracker, CAPTION_CRAFT_ENVELOPE_EVENT, protoCraft, 5_000),
    ).toBeNull();

    // Clock rebase (nowMs moving backward) does not wedge transition cooldown permanently.
    expect(
      evaluateCrossFeatureCaption(tracker, CAPTION_GEAR_BEACON_EVENT, { active: true }, 50_000)
        ?.kind,
    ).toBe('shelter-beacon');
    evaluateCrossFeatureCaption(tracker, CAPTION_GEAR_BEACON_EVENT, { active: false }, 51_000);
    expect(
      evaluateCrossFeatureCaption(tracker, CAPTION_GEAR_BEACON_EVENT, { active: true }, 1_000)
        ?.kind,
    ).toBe('shelter-beacon');

    // Relay station set stays bounded at MAX_TRACKED_RELAY_STATIONS.
    for (let i = 0; i < MAX_TRACKED_RELAY_STATIONS + 20; i++) {
      evaluateCrossFeatureCaption(
        tracker,
        CAPTION_TRANSIT_RELAY_EVENT,
        { stage: 'online', stationId: `station-${i}` },
        100_000 + i * 10_000,
      );
    }
    expect(tracker.lastRelayStations.size).toBe(MAX_TRACKED_RELAY_STATIONS);
  });

  it('docks audio-captions inside bottom-left at 641..1139px to stay clear of craft in bottom-right (#6592)', () => {
    expect(AUDIO_CAPTIONS_CSS).not.toContain('max(188px, calc(100dvw - 676px))');
    expect(AUDIO_CAPTIONS_CSS).toContain('@media (min-width: 641px) and (max-width: 1139px)');
    expect(AUDIO_CAPTIONS_CSS).toContain('@media (min-width: 1140px)');
    expect(AUDIO_CAPTIONS_CSS).toContain('width: min(28em, calc(100dvw - 818px));');
  });
});
