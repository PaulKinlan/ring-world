import { ONEILL_CYLINDER_PRESETS } from '@arcward/render';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import type { OneillCylinderController } from './boot.ts';
import { registerCylinderController } from './registry.ts';
import { HABITAT_CHOICES, habitatUiApi } from './ui-bridge.ts';

function fakeController(selection: string): {
  controller: OneillCylinderController;
  select: ReturnType<typeof vi.fn>;
} {
  const select = vi.fn();
  const controller = { selection, select } as unknown as OneillCylinderController;
  return { controller, select };
}

describe('ring picker habitat bridge', () => {
  it('lists the open ring and open hard-SF cylinder presets, matching renderer labels', () => {
    expect(HABITAT_CHOICES.map((c) => c.id)).toEqual([
      'open',
      'closed-cylinder',
      'banded-cylinder',
      'topopolis',
    ]);
    for (const choice of HABITAT_CHOICES) {
      if (choice.id === 'open') continue;
      const preset = ONEILL_CYLINDER_PRESETS[choice.id as keyof typeof ONEILL_CYLINDER_PRESETS];
      expect(choice.name).toBe(preset.label);
    }
  });

  it('reads the open ring until a controller exists, then follows and drives that controller', () => {
    const app = {} as App;
    const api = habitatUiApi(app).habitats;
    expect(api?.current()).toBe('open');

    const { controller, select } = fakeController('closed-cylinder');
    const dispose = registerCylinderController(app, controller);
    expect(api?.current()).toBe('closed-cylinder');

    api?.select('topopolis');
    expect(select).toHaveBeenCalledWith('topopolis');
    api?.select('not-a-habitat');
    expect(select).toHaveBeenCalledTimes(1);

    dispose();
    expect(api?.current()).toBe('open');
  });
});
