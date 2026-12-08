// A fake UiApi for tests and the workbench. Records every call.
import type { UiApi, UiState } from './types.ts';

export interface FakeApi extends UiApi {
  calls: { name: string; args: unknown[] }[];
  /** Calls of one callback, by name. */
  callsOf(name: string): unknown[][];
}

export function fakeState(over: Partial<UiState> = {}): UiState {
  return {
    ring: {
      name: 'brightwater',
      ringClass: 'class-b',
      radiusM: 9.53e10,
      widthM: 1.6e9,
      dayLengthS: 30 * 3600,
      gravityG: 0.99,
    },
    address: {
      ring: 'brightwater',
      sector: 'kalo',
      x: 1.5,
      y: -2,
      t: 0.25,
      look: [90, 5],
      overrides: {},
      flags: ['hud'],
    },
    dayFraction: 0.25,
    timeScale: 1,
    mode: 'walk',
    survey: null,
    ...over,
  };
}

/**
 * Class ids here are made up on purpose: ring classes are an open set, and the overlay
 * must work with whatever `content` lists.
 */
export function fakeApi(over: Partial<UiApi> = {}): FakeApi {
  const calls: FakeApi['calls'] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push({ name, args });
    };
  let r = 0;
  return {
    presets: [
      { id: 'class-a', name: 'Class A' },
      { id: 'class-b', name: 'Class B' },
      { id: 'class-c', name: 'Class C' },
    ],
    initial: fakeState(),
    dev: false,
    origin: 'https://arcward.test',
    setTimeScale: rec('setTimeScale'),
    setTimeOfDay: rec('setTimeOfDay'),
    setMode: rec('setMode'),
    setFlySpeedLog10: rec('setFlySpeedLog10'),
    debugHop: rec('debugHop'),
    releaseGameInput: rec('releaseGameInput'),
    navigate: rec('navigate'),
    random: () => {
      r = (r + 0.37) % 1;
      return r;
    },
    copyText: async (text: string) => {
      calls.push({ name: 'copyText', args: [text] });
    },
    ...over,
    calls,
    callsOf(name) {
      return calls.filter((c) => c.name === name).map((c) => c.args);
    },
  };
}
