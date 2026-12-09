import { describe, expect, it } from 'vitest';
import {
  formatLoadBadge,
  formatWeightKg,
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  normalizeInventoryHudDetail,
} from './types.ts';

describe('ui/panels/inventory pure helpers', () => {
  it('exposes exact sim-inventory event contract constants and formats weight & load badges', () => {
    expect(INVENTORY_HUD_EVENT).toBe('arcward:inventory');
    expect(INVENTORY_READY_EVENT).toBe('arcward:inventory-ready');
    expect(INVENTORY_ACTION_EVENT).toBe('arcward:inventory-action');

    expect(formatWeightKg(12.34)).toBe('12.3 kg');
    expect(formatWeightKg(0.45)).toBe('0.5 kg');
    expect(formatLoadBadge(10, 36)).toBe('OK');
    expect(formatLoadBadge(30, 36)).toBe('HEAVY');
    expect(formatLoadBadge(37, 36)).toBe('FULL');
    expect(formatLoadBadge(10, 36, true)).toBe('FULL');
  });

  it('normalizes untrusted sim-inventory slot/recipe payloads safely', () => {
    expect(normalizeInventoryHudDetail(null)).toBeNull();
    const clean = normalizeInventoryHudDetail({
      active: true,
      maxSlots: 16,
      usedSlots: 1,
      weightKg: 7.2,
      maxWeightKg: 36,
      overloaded: false,
      sheltered: true,
      slots: [
        {
          itemId: 'basalt-chip',
          label: 'Basalt Stone',
          kind: 'terrain',
          count: 6,
          maxStack: 20,
          unitWeightKg: 1.2,
          totalWeightKg: 7.2,
        },
        { itemId: '', kind: 'invalid' },
      ],
      recipes: [
        {
          id: 'patch-seal',
          label: 'Tube Patch Seal',
          station: 'shelter',
          inputs: [{ itemId: 'basalt-chip', count: 2 }],
          outputItemId: 'patch-seal',
          outputLabel: 'Patch Seal',
          outputCount: 1,
          craftable: true,
        },
      ],
      harvestedCount: 2,
      craftedCount: 1,
      salvagedCount: 0,
      dropOnDeathPolicy: 'drop-shelter',
    });
    expect(clean).not.toBeNull();
    expect(clean?.slots).toHaveLength(1);
    expect(clean?.recipes).toHaveLength(1);
    expect(clean?.sheltered).toBe(true);
    expect(clean?.weightKg).toBe(7.2);
  });

  it('rejects array payloads/sub-objects, trims blank IDs, and guards non-number weight/load inputs', () => {
    expect(normalizeInventoryHudDetail([])).toBeNull();
    expect(formatWeightKg('3.5' as unknown as number)).toBe('0.0 kg');
    expect(formatLoadBadge(Number.NaN, 36)).toBe('OK');
    expect(formatLoadBadge(10, '36' as unknown as number)).toBe('FULL');

    const clean = normalizeInventoryHudDetail({
      active: true,
      slots: [
        [],
        { itemId: '   ', kind: 'terrain' },
        { itemId: ' basalt ', label: '   ', kind: 'terrain', count: 2 },
      ],
      recipes: [
        [],
        { id: '   ', inputs: [] },
        {
          id: ' rope ',
          label: '   ',
          outputItemId: ' ',
          outputLabel: ' ',
          inputs: [[], { itemId: '   ', count: 1 }, { itemId: ' fiber ', count: 3 }],
        },
      ],
    });
    expect(clean).not.toBeNull();
    expect(clean?.slots).toHaveLength(1);
    expect(clean?.slots[0]?.itemId).toBe('basalt');
    expect(clean?.slots[0]?.label).toBe('basalt');
    expect(clean?.recipes).toHaveLength(1);
    expect(clean?.recipes[0]?.id).toBe('rope');
    expect(clean?.recipes[0]?.label).toBe('rope');
    expect(clean?.recipes[0]?.outputItemId).toBe('rope');
    expect(clean?.recipes[0]?.inputs).toEqual([{ itemId: 'fiber', count: 3 }]);
  });
});
