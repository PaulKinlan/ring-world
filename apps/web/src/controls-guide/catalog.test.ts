import { defaultBindings } from '@arcward/input';
import { expect, it } from 'vitest';
import { shouldToggleFlightAutopilotKey } from '../flight-autopilot/model.ts';
import { shouldIgnoreFlightDeckHotkey } from '../flight-deck/boot.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import { buildControlGroups, DEFAULT_CONTROLS_A11Y } from './bindings.ts';
import { conflicts, keyboardCatalog } from './catalog.ts';

it('gives every entry an owner and every simultaneous physical chord one command', () => {
  for (const mode of ['keyboard', 'touch', 'gamepad'] as const) {
    for (const group of buildControlGroups(mode, DEFAULT_CONTROLS_A11Y)) {
      for (const row of group.rows) expect(row.owner, row.action).toBeTruthy();
    }
  }
  const commands = keyboardCatalog();
  expect(conflicts(commands)).toEqual([]);
  const clash = keyboardCatalog({ bindings: { ...defaultBindings, jump: ['KeyH'] } });
  expect(conflicts(clash)).toContainEqual(['KeyH', 'jump', 'clean']);
});

it('lists both opt-in drawers independently when their flags are enabled', () => {
  const flags = ['flight-trials', 'topopolis-sim'];
  const commands = keyboardCatalog({ flags });
  expect(commands.find((c) => c.owner === 'flight-trials')).toMatchObject({
    available: true,
    resolved: ['Alt+Shift+KeyT'],
    keys: 'Alt+Shift+T',
  });
  expect(commands.find((c) => c.owner === 'topopolis-sim')).toMatchObject({
    available: true,
    resolved: ['Alt+Shift+PageUp'],
    keys: 'Alt+Shift+PgUp',
  });
  expect(conflicts(commands)).toEqual([]);
});

it('matches the actual flight guards on a non-US keyboard with Mac Option', () => {
  const catalog = keyboardCatalog({ layout: new Map([['KeyF', 'é']]) });
  for (const id of ['deck', 'autopilot']) {
    const command = catalog.find((c) => c.id === id);
    const chord = command?.resolved[0]?.split('+') ?? [];
    const event = {
      code: chord.at(-1) ?? '',
      altKey: chord.includes('Alt'),
      shiftKey: chord.includes('Shift'),
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 0,
      defaultPrevented: false,
      target: null,
    };
    const accepts = (e: typeof event) =>
      id === 'deck' ? !shouldIgnoreFlightDeckHotkey(e, null) : shouldToggleFlightAutopilotKey(e);
    expect(accepts(event)).toBe(true);
    expect(accepts({ ...event, repeat: true })).toBe(false);
    expect(accepts({ ...event, ctrlKey: true })).toBe(false);
    expect(accepts({ ...event, keyCode: 229 })).toBe(false);
    expect(localizeShortcutLabel(command?.keys ?? '', { platform: 'MacIntel' })).toBe(
      id === 'deck' ? '⌥ Option+Shift+É' : '⌥ Option+Shift+=',
    );
  }
});

it('distinguishes disabled features, mode and building overrides, not display legends', () => {
  const commands = keyboardCatalog({
    flags: ['building'],
    mode: 'fly',
    building: true,
    bindings: { ...defaultBindings, speedUp: ['KeyY'] },
    layout: new Map([['KeyY', 'z']]),
  });
  const find = (id: string) => commands.find((c) => c.id === id);
  expect(find('speedUp')).toMatchObject({
    defaults: ['BracketRight', 'Equal'],
    resolved: ['KeyY'],
    keys: 'Z',
    available: true,
  });
  expect(find('survey')?.available).toBe(false);
  expect(find('pickup')?.available).toBe(true);
  expect(find('autopilot')?.available).toBe(false);
  expect(find('jump')?.available).toBe(false);
  expect(conflicts(commands)).toEqual([]);
});

it('offers rapid travel only in flight and detects a conflicting remap', () => {
  const speeds = (mode: 'fly' | 'walk') =>
    keyboardCatalog({ mode })
      .filter((c) => c.available && ['flightFaster', 'flightSlower', 'flightReset'].includes(c.id))
      .flatMap((c) => c.resolved);
  expect(speeds('walk')).toEqual([]);
  expect(speeds('fly')).toEqual(['PageUp', 'PageDown', 'Home']);
  const bindings = { ...defaultBindings, speedUp: ['PageUp'] };
  expect(conflicts(keyboardCatalog({ mode: 'fly', bindings }))).toContainEqual([
    'PageUp',
    'speedUp',
    'flightFaster',
  ]);
});
