import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_FLAG,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  DEFAULT_A11Y_PREFERENCES,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachA11ySettings } from '../a11y-settings/boot.ts';
import type { App } from '../app.ts';
import a11ySettingsFlag from './a11y-settings.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('flags/a11y-settings (#1364)', () => {
  it('registers behind ?flags=a11y-settings cleanly and stays inert without app.spec', () => {
    expect(a11ySettingsFlag.name).toBe(A11Y_SETTINGS_FLAG);
    expect(A11Y_SETTINGS_FLAG).toBe('a11y-settings');
    expect(a11ySettingsFlag.task).toBe('web-a11y-settings-flag');
    expect(a11ySettingsFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();
  });

  it('hydrates stored preferences, replays on READY, applies document tokens on CHANGE, and cleans up on stop', () => {
    const store = new Map<string, string>([
      [
        A11Y_SETTINGS_STORAGE_KEY,
        JSON.stringify({
          uiScale: 1.5,
          highContrast: true,
          reducedMotion: true,
          softenFlashes: true,
          captionScale: 1.25,
        }),
      ],
    ]);
    const props = new Map<string, string>();
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];

    const fakeDoc = {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => props.set(k, v),
          removeProperty: (k: string) => props.delete(k),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      },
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
      dispatchEvent(ev: CustomEvent) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        for (const fn of listeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
    } as unknown as Document;

    const applied: A11yPreferences[] = [];
    const ctrl = attachA11ySettings({ spec: { name: 'amber-reach' } } as unknown as App, {
      doc: fakeDoc,
      win: {} as Window,
      storage: { getItem: (k) => store.get(k) ?? null },
      onApplyPreferences: (p) => applied.push(p),
    });

    expect(applied[0]?.uiScale).toBe(1.5);
    expect(applied[0]?.highContrast).toBe(true);
    expect(attrs.get('data-aw-reduced-motion')).toBe('true');
    expect(props.get('--aw-caption-scale')).toBe('1.25');
    expect(dispatched.at(-1)?.type).toBe(A11Y_SETTINGS_EVENT);

    // Late-mount READY triggers immediate replay.
    fakeDoc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_READY_EVENT));
    expect(dispatched.filter((e) => e.type === A11Y_SETTINGS_EVENT)).toHaveLength(2);

    // CHANGE event updates live tokens cleanly.
    fakeDoc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
        detail: { ...DEFAULT_A11Y_PREFERENCES, captionScale: 1.75, reducedMotion: false },
      }),
    );
    expect(props.get('--aw-caption-scale')).toBe('1.75');
    expect(attrs.has('data-aw-reduced-motion')).toBe(false);

    ctrl.stop();
    expect(dispatched.at(-1)).toEqual({
      type: A11Y_SETTINGS_EVENT,
      detail: { active: false },
    });
    expect(attrs.has('data-aw-soften-flashes')).toBe(false);
    expect(props.has('--aw-caption-scale')).toBe(false);
  });
});
