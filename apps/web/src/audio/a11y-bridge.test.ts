import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  AUDIO_MUTE_CHANGE_EVENT as UI_AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY as UI_AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR as UI_AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT as UI_AUDIO_SOUNDSCAPE_STATE_EVENT,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_SETTINGS_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_CAPTIONS_CUE_EVENT,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  DEFAULT_AUDIO_A11Y_PREFERENCES,
  MAX_AUDIO_A11Y_PREFS_BYTES,
  normalizeAudioA11yPreferences,
  publishAudioMutePreference,
  readStoredAudioA11yPreferences,
  readStoredAudioMuted,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
  writeStoredAudioMuted,
} from './a11y-bridge.ts';

function fakeDoc() {
  const listeners = new Map<string, Set<(ev: Event) => void>>();
  return {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, detail: unknown) {
      const ev = { type, detail } as unknown as Event;
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe('audio a11y-bridge (#1537)', () => {
  it('stays in exact contract parity with @arcward/ui event names and storage keys', () => {
    expect(AUDIO_A11Y_STORAGE_KEY).toBe(A11Y_SETTINGS_STORAGE_KEY);
    expect(AUDIO_A11Y_SETTINGS_EVENT).toBe(A11Y_SETTINGS_EVENT);
    expect(AUDIO_A11Y_CHANGE_EVENT).toBe(A11Y_SETTINGS_CHANGE_EVENT);
    expect(AUDIO_CAPTIONS_CUE_EVENT).toBe(AUDIO_SOUNDSCAPE_CUE_EVENT);
    expect(AUDIO_MUTE_STORAGE_KEY).toBe(UI_AUDIO_MUTE_STORAGE_KEY);
    expect(AUDIO_MUTE_CHANGE_EVENT).toBe(UI_AUDIO_MUTE_CHANGE_EVENT);
    expect(AUDIO_SOUNDSCAPE_STATE_EVENT).toBe(UI_AUDIO_SOUNDSCAPE_STATE_EVENT);
    expect(AUDIO_SOUNDSCAPE_ACTIVE_ATTR).toBe(UI_AUDIO_SOUNDSCAPE_ACTIVE_ATTR);
  });

  it('normalizes untrusted, out-of-range, and non-finite inputs safely', () => {
    expect(normalizeAudioA11yPreferences(null)).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);
    expect(
      normalizeAudioA11yPreferences({
        monoAudio: true,
        ambienceGain: 2.5,
        effectsGain: -0.4,
        uiGain: Number.NaN,
      }),
    ).toEqual({
      monoAudio: true,
      ambienceGain: 1,
      effectsGain: 0,
      uiGain: 1,
    });
  });

  it('hydrates stored preferences safely and survives malformed JSON or throwing storage', () => {
    const goodStorage = {
      getItem: (key: string) =>
        key === AUDIO_A11Y_STORAGE_KEY
          ? JSON.stringify({ monoAudio: true, ambienceGain: 0.4, effectsGain: 0.65, uiGain: 0.25 })
          : null,
    };
    expect(readStoredAudioA11yPreferences(goodStorage)).toEqual({
      monoAudio: true,
      ambienceGain: 0.4,
      effectsGain: 0.65,
      uiGain: 0.25,
    });

    const badJson = { getItem: () => '{broken json' };
    expect(readStoredAudioA11yPreferences(badJson)).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);

    const throwing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(readStoredAudioA11yPreferences(throwing)).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);
  });

  it('subscribes to live change and hydration events, deduplicates non-audio edits, and tears down cleanly', () => {
    const doc = fakeDoc();
    const onChange = vi.fn();
    const sub = subscribeAudioA11yPreferences(onChange, { doc, storage: null });

    expect(sub.get()).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);
    expect(doc.listenerCount(AUDIO_A11Y_CHANGE_EVENT)).toBe(1);
    expect(doc.listenerCount(AUDIO_A11Y_SETTINGS_EVENT)).toBe(1);

    // Visual-only change must not trigger audio callback.
    doc.dispatch(AUDIO_A11Y_CHANGE_EVENT, {
      uiScale: 1.5,
      highContrast: true,
      monoAudio: false,
      ambienceGain: 1,
      effectsGain: 1,
      uiGain: 1,
    });
    expect(onChange).not.toHaveBeenCalled();

    // Audio preference change propagates cleanly.
    doc.dispatch(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.35,
      effectsGain: 0.8,
      uiGain: 0.5,
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      monoAudio: true,
      ambienceGain: 0.35,
      effectsGain: 0.8,
      uiGain: 0.5,
    });
    expect(sub.get()).toEqual({
      monoAudio: true,
      ambienceGain: 0.35,
      effectsGain: 0.8,
      uiGain: 0.5,
    });

    // Hydration event with active: false is ignored; active: true updates changed fields.
    doc.dispatch(AUDIO_A11Y_SETTINGS_EVENT, {
      active: false,
      preferences: { monoAudio: false },
    });
    expect(onChange).toHaveBeenCalledTimes(1);

    doc.dispatch(AUDIO_A11Y_SETTINGS_EVENT, {
      active: true,
      preferences: { monoAudio: false, ambienceGain: 0.7 },
    });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(sub.get()).toEqual({
      monoAudio: false,
      ambienceGain: 0.7,
      effectsGain: 0.8,
      uiGain: 0.5,
    });

    // Stop is idempotent and removes all listeners.
    sub.stop();
    sub.stop();
    expect(doc.listenerCount(AUDIO_A11Y_CHANGE_EVENT)).toBe(0);
    expect(doc.listenerCount(AUDIO_A11Y_SETTINGS_EVENT)).toBe(0);
    doc.dispatch(AUDIO_A11Y_CHANGE_EVENT, { monoAudio: true });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('rejects array payloads and isolates throwing onChange and removeEventListener (#2074)', () => {
    expect(normalizeAudioA11yPreferences([1, 2, 3])).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);
    const doc = fakeDoc();
    let removeCalls = 0;
    const flakyDoc = {
      addEventListener: doc.addEventListener,
      removeEventListener(type: string, fn: (ev: Event) => void) {
        removeCalls++;
        doc.removeEventListener(type, fn);
        if (removeCalls === 1) throw new Error('remove boom');
      },
    };
    const sub = subscribeAudioA11yPreferences(
      () => {
        throw new Error('subscriber boom');
      },
      { doc: flakyDoc, storage: null },
    );
    expect(() => doc.dispatch(AUDIO_A11Y_CHANGE_EVENT, { monoAudio: true })).not.toThrow();
    expect(sub.get().monoAudio).toBe(true);
    expect(() => sub.stop()).not.toThrow();
    expect(removeCalls).toBe(2);
    expect(doc.listenerCount(AUDIO_A11Y_SETTINGS_EVENT)).toBe(0);

    // Negative zero normalizes to +0 and array hydrate details are ignored cleanly.
    const normalized = normalizeAudioA11yPreferences({ ambienceGain: -0 });
    expect(Object.is(normalized.ambienceGain, 0)).toBe(true);
    const sub2 = subscribeAudioA11yPreferences(() => {}, { doc: fakeDoc(), storage: null });
    const d2 = fakeDoc();
    const sub3 = subscribeAudioA11yPreferences(() => {}, { doc: d2, storage: null });
    d2.dispatch(AUDIO_A11Y_SETTINGS_EVENT, []);
    d2.dispatch(AUDIO_A11Y_SETTINGS_EVENT, { active: true, preferences: [] });
    expect(sub3.get()).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);
    sub2.stop();
    sub3.stop();
  });

  it('persists audio mute preference safely and reacts to live mute events (#10443)', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(readStoredAudioMuted(storage)).toBe(false);
    expect(writeStoredAudioMuted(true, storage)).toBe(true);
    expect(map.get(AUDIO_MUTE_STORAGE_KEY)).toBe('muted');
    expect(readStoredAudioMuted(storage)).toBe(true);
    expect(writeStoredAudioMuted(false, storage)).toBe(true);
    expect(readStoredAudioMuted(storage)).toBe(false);

    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredAudioMuted(throwing)).toBe(false);
    expect(writeStoredAudioMuted(true, throwing)).toBe(false);

    const doc = fakeDoc();
    const onMute = vi.fn();
    const sub = subscribeAudioMutePreference(onMute, { doc, storage });
    expect(sub.get()).toBe(false);
    expect(doc.listenerCount(AUDIO_MUTE_CHANGE_EVENT)).toBe(1);

    doc.dispatch(AUDIO_MUTE_CHANGE_EVENT, { muted: true });
    doc.dispatch(AUDIO_MUTE_CHANGE_EVENT, { muted: true });
    doc.dispatch(AUDIO_MUTE_CHANGE_EVENT, { muted: 'invalid' });
    expect(onMute).toHaveBeenCalledTimes(1);
    expect(onMute).toHaveBeenLastCalledWith(true);
    expect(sub.get()).toBe(true);

    doc.dispatch(AUDIO_MUTE_CHANGE_EVENT, { muted: false });
    expect(onMute).toHaveBeenCalledTimes(2);
    expect(sub.get()).toBe(false);

    sub.stop();
    sub.stop();
    expect(doc.listenerCount(AUDIO_MUTE_CHANGE_EVENT)).toBe(0);
    doc.dispatch(AUDIO_MUTE_CHANGE_EVENT, { muted: true });
    expect(onMute).toHaveBeenCalledTimes(2);
  });

  it('caps oversized localStorage JSON payloads and ignores inherited prototype keys', () => {
    const oversized = {
      getItem: () => `{"monoAudio":true,"pad":"${'x'.repeat(MAX_AUDIO_A11Y_PREFS_BYTES + 16)}"}`,
    };
    expect(readStoredAudioA11yPreferences(oversized)).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);

    const inherited = Object.create({
      monoAudio: true,
      ambienceGain: 0.1,
      effectsGain: 0.2,
      uiGain: 0.3,
    });
    expect(normalizeAudioA11yPreferences(inherited)).toEqual(DEFAULT_AUDIO_A11Y_PREFERENCES);

    const doc = fakeDoc();
    const onMute = vi.fn();
    const sub = subscribeAudioMutePreference(onMute, { doc, storage: null });
    doc.dispatch(AUDIO_MUTE_CHANGE_EVENT, Object.create({ muted: true }));
    expect(onMute).not.toHaveBeenCalled();
    expect(sub.get()).toBe(false);
    sub.stop();
  });

  it('publishAudioMutePreference persists canonical mute key and broadcasts live event (#5012)', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    const base = fakeDoc();
    const doc = {
      ...base,
      dispatchEvent(ev: Event) {
        const ce = ev as CustomEvent<unknown>;
        base.dispatch(ev.type, ce.detail);
        return true;
      },
    };
    const seen: boolean[] = [];
    const sub = subscribeAudioMutePreference((m) => seen.push(m), { doc, storage });
    expect(sub.get()).toBe(false);

    expect(publishAudioMutePreference(true, { doc, storage })).toBe(true);
    expect(map.get(AUDIO_MUTE_STORAGE_KEY)).toBe('muted');
    expect(sub.get()).toBe(true);
    expect(seen).toEqual([true]);

    expect(publishAudioMutePreference(false, { doc, storage })).toBe(true);
    expect(map.get(AUDIO_MUTE_STORAGE_KEY)).toBe('on');
    expect(sub.get()).toBe(false);
    expect(seen).toEqual([true, false]);
    sub.stop();
  });
});
