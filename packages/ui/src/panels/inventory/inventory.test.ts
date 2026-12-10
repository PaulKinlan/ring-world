import { describe, expect, it } from 'vitest';
import { INVENTORY_HUD_CSS } from './panel.ts';
import {
  formatLoadBadge,
  formatWeightKg,
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  MAX_INVENTORY_RECIPE_INPUTS,
  MAX_INVENTORY_RECIPES,
  MAX_INVENTORY_SLOTS,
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

    // Reject prototype-inherited properties and cap oversized arrays / strip control chars.
    const protoNorm = normalizeInventoryHudDetail(
      Object.create({ active: true, overloaded: true, slots: [{ itemId: 'x', kind: 'gear' }] }),
    );
    expect(protoNorm?.active).toBe(false);
    expect(protoNorm?.overloaded).toBe(false);
    expect(protoNorm?.slots).toEqual([]);

    const big = normalizeInventoryHudDetail({
      active: true,
      statusMessage: `${String.fromCharCode(0x00)}Pack${String.fromCharCode(0x7f, 0x85)}Full\n`,
      slots: Array.from({ length: MAX_INVENTORY_SLOTS + 10 }, (_, i) => ({
        itemId: `item-${i}`,
        label: `Item ${String.fromCharCode(0x07)}${i}`,
        kind: 'terrain',
        count: 1,
      })),
      recipes: Array.from({ length: MAX_INVENTORY_RECIPES + 10 }, (_, i) => ({
        id: `rec-${i}`,
        inputs: Array.from({ length: MAX_INVENTORY_RECIPE_INPUTS + 5 }, (__, j) => ({
          itemId: `in-${j}`,
          count: 1,
        })),
      })),
    });
    expect(big?.statusMessage).toBe('PackFull');
    expect(big?.slots).toHaveLength(MAX_INVENTORY_SLOTS);
    expect(big?.slots[0]?.label).toBe('Item 0');
    expect(big?.recipes).toHaveLength(MAX_INVENTORY_RECIPES);
    expect(big?.recipes[0]?.inputs).toHaveLength(MAX_INVENTORY_RECIPE_INPUTS);
    expect(formatWeightKg(1e308)).toBe('1000000000.0 kg');
  });

  it('ships complete 5-selector Clean View, 100dvw clamp & forced-colors CSS without !important', () => {
    expect(INVENTORY_HUD_CSS).not.toContain('!important');
    expect(INVENTORY_HUD_CSS).toContain('html.aw-clean .aw-panel.aw-p-inventory');
    expect(INVENTORY_HUD_CSS).toContain('body.aw-clean .aw-panel.aw-p-inventory');
    expect(INVENTORY_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-inventory');
    expect(INVENTORY_HUD_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-inventory');
    expect(INVENTORY_HUD_CSS).toContain('.aw-clean .aw-panel.aw-p-inventory');
    expect(INVENTORY_HUD_CSS).toContain('100dvw');
  });
});
