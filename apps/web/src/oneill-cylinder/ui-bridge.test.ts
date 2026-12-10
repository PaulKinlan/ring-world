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
  it('lists the open ring and every cylinder preset, named as the renderer names them', () => {
    expect(HABITAT_CHOICES.map((c) => c.id)).toEqual([
      'open',
      ...Object.keys(ONEILL_CYLINDER_PRESETS),
    ]);
    for (const [id, preset] of Object.entries(ONEILL_CYLINDER_PRESETS)) {
      expect(HABITAT_CHOICES.find((c) => c.id === id)?.name).toBe(preset.label);
    }
  });

  it('reads the open ring until a controller exists, then follows and drives that controller', () => {
    const app = {} as App;
    const api = habitatUiApi(app).habitats;
    expect(api?.current()).toBe('open');

    const { controller, select } = fakeController('rama');
    const dispose = registerCylinderController(app, controller);
    expect(api?.current()).toBe('rama');

    api?.select('topopolis');
    expect(select).toHaveBeenCalledWith('topopolis');
    api?.select('not-a-habitat');
    expect(select).toHaveBeenCalledTimes(1);

    dispose();
    expect(api?.current()).toBe('open');
  });
});
