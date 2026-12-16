import { defaultBindings } from '@arcward/input';
import { expect, it } from 'vitest';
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
