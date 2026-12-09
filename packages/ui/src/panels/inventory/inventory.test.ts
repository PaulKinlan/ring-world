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

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in inventory payloads and formatters', () => {
    expect(normalizeInventoryHudDetail([])).toBeNull();
    expect(formatWeightKg(Number.NaN)).toBe('0.0 kg');
    expect(formatWeightKg(-0)).toBe('0.0 kg');
    expect(formatLoadBadge(Number.NaN, 36)).toBe('OK');
    expect(formatLoadBadge(-0, 36)).toBe('OK');
    expect(formatLoadBadge(10, Number.NaN)).toBe('FULL');

    const weird = normalizeInventoryHudDetail({
      active: true,
      maxSlots: Number.NaN,
      usedSlots: -0,
      weightKg: -0,
      maxWeightKg: Number.POSITIVE_INFINITY,
      slots: [
        [],
        { itemId: 'p', kind: '__proto__', count: 1 },
        { itemId: 'a', kind: 'flora', totalWeightKg: -0 },
      ],
      recipes: [[], { id: 'r', inputs: [[], { itemId: 'a', count: Number.NaN }], outputCount: -0 }],
      salvagedCount: -0,
    });
    expect(weird).not.toBeNull();
    expect(Object.is(weird?.weightKg, 0)).toBe(true);
    expect(Object.is(weird?.usedSlots, 0)).toBe(true);
    expect(Object.is(weird?.salvagedCount, 0)).toBe(true);
    expect(weird?.slots).toHaveLength(1);
    expect(Object.is(weird?.slots[0]?.totalWeightKg, 0)).toBe(true);
    expect(weird?.recipes).toHaveLength(1);
    expect(weird?.recipes[0]?.inputs).toEqual([{ itemId: 'a', count: 1 }]);
    expect(weird?.recipes[0]?.outputCount).toBe(1);
  });
});
