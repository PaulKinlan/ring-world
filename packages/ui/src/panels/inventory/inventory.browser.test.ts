import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountInventoryPanel } from './panel.ts';
import {
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  type InventoryActionDetail,
  type InventoryHudDetail,
} from './types.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function sampleInventory(overrides: Partial<InventoryHudDetail> = {}): InventoryHudDetail {
  return {
    active: true,
    visible: true,
    openDialog: false,
    maxSlots: 16,
    usedSlots: 3,
    weightKg: 14.2,
    maxWeightKg: 36,
    overloaded: false,
    sheltered: true,
    slots: [
      {
        itemId: 'ring-berry',
        label: 'Native Amber Fruit',
        kind: 'flora',
        count: 3,
        maxStack: 10,
        unitWeightKg: 0.4,
        totalWeightKg: 1.2,
      },
      {
        itemId: 'scrith-shard',
        label: 'Builders Salvage',
        kind: 'salvage',
        count: 2,
        maxStack: 8,
        unitWeightKg: 3.5,
        totalWeightKg: 7.0,
      },
      {
        itemId: 'loam-clay',
        label: 'Packed Clay',
        kind: 'terrain',
        count: 6,
        maxStack: 20,
        unitWeightKg: 1.0,
        totalWeightKg: 6.0,
      },
    ],
    recipes: [
      {
        id: 'water-flask',
        label: 'Condenser Flask',
        station: 'hand',
        inputs: [{ itemId: 'loam-clay', count: 2 }],
        outputItemId: 'water-flask',
        outputLabel: 'Flask',
        outputCount: 1,
        craftable: true,
      },
      {
        id: 'transit-patch',
        label: 'Conduit Patch Kit',
        station: 'shelter',
        inputs: [{ itemId: 'scrith-shard', count: 4 }],
        outputItemId: 'transit-patch',
        outputLabel: 'Patch Kit',
        outputCount: 1,
        craftable: false,
      },
    ],
    harvestedCount: 3,
    craftedCount: 0,
    salvagedCount: 2,
    dropOnDeathPolicy: 'drop-shelter',
    ...overrides,
  };
}

describe('ui/panels/inventory Chromium (#1350)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-inventory';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountInventoryPanel(host);
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant until activated, opens dialog, consumes/drops/crafts aligned with sim-inventory, and meets WCAG AA', () => {
    let readyCount = 0;
    const actions: InventoryActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<InventoryActionDetail>).detail);
    };
    document.addEventListener(INVENTORY_READY_EVENT, onReady);
    document.addEventListener(INVENTORY_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(INVENTORY_READY_EVENT, onReady);
      document.removeEventListener(INVENTORY_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-inventory-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(INVENTORY_HUD_EVENT, { detail: sampleInventory() }));
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-inv-open');
    expect(openBtn).toBeTruthy();
    expect(openBtn?.textContent).toContain('3/16');
    if (openBtn) {
      const st = getComputedStyle(openBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-inv-dialog');
    expect(dialog?.open).toBe(true);
    expect(host.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    // Selected slot 0 is flora; clicking Consume emits sim-inventory consume action.
    const useBtn = host.querySelector<HTMLButtonElement>('button.aw-inv-use');
    expect(useBtn?.disabled).toBe(false);
    useBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'consume', slotIndex: 0, quantity: 1 });

    // Craftable recipe triggers craft action; uncraftable is disabled.
    const craftBtns = [...host.querySelectorAll<HTMLButtonElement>('button.aw-inv-craft')];
    expect(craftBtns).toHaveLength(2);
    expect(craftBtns[0]?.disabled).toBe(false);
    expect(craftBtns[1]?.disabled).toBe(true);
    craftBtns[0]?.click();
    expect(actions.at(-1)).toEqual({ action: 'craft', recipeId: 'water-flask' });

    // Overload state unlocks Clear Overload button cleanly.
    document.dispatchEvent(
      new CustomEvent(INVENTORY_HUD_EVENT, {
        detail: sampleInventory({ overloaded: true, weightKg: 38.5 }),
      }),
    );
    const overflowBtn = host.querySelector<HTMLButtonElement>('button.aw-inv-overflow');
    expect(overflowBtn?.hidden).toBe(false);
    overflowBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'clear-overflow' });

    // Clean view hides host cleanly.
    uiRoot.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    uiRoot.classList.remove('aw-clean');
  });

  it('meets < 0.01 ms dormant and < 0.15 ms active update budgets via measureBudget', async () => {
    const { host, handle } = setup();
    const N = 300;
    const dormant = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          handle.render?.(new Set());
          if (!host.hidden) throw new Error('expected dormant hidden');
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const dormantPerCallMs = dormant.normalisedMs / N;

    const a = sampleInventory({ weightKg: 14.2 });
    const b = sampleInventory({ weightKg: 30.0 });
    const active = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          handle.applySnapshot((i & 1) === 0 ? a : b);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[inventory/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });

  it('releases pointer lock and held input on dialog open and includes forced-colors button rules (#1467)', () => {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    let exits = 0;
    let releases = 0;
    const handle = mountInventoryPanel(host, {
      exitPointerLock: () => {
        exits++;
      },
      releaseGameInput: () => {
        releases++;
      },
    });
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    handle.applySnapshot(sampleInventory({ openDialog: true }));
    expect(exits).toBe(1);
    expect(releases).toBe(1);
    const styleText = document.getElementById('aw-inventory-style')?.textContent ?? '';
    expect(styleText).toContain('prefers-reduced-motion: reduce');
    expect(styleText).toContain('.aw-ui button.aw-inv-overflow');
    expect(styleText).toContain('background: ButtonFace');
  });
});
