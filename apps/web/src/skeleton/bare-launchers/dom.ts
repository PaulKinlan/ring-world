// DOM strip mounting, radio-group lazy wiring, UI sync, and teardown for bare-`/` launchers.
import type { wireRadioGroup } from '@arcward/ui';
import {
  AUTOPILOT_QUICK_MODES,
  BARE_TOOL_HINTS,
  type BareLauncherId,
  type BareLauncherRuntimeState,
  CRAFT_TIER_LIST,
  DOCK_TOOLS,
  type LaunchOptions,
} from './types.ts';

export interface BareLauncherUiSync {
  syncCraftUi(): void;
  syncAutopilotUi(): void;
  syncDockUi(): void;
  setLoading(id: BareLauncherId, loading: boolean): void;
  triggerExistingSelector(selector: string): boolean;
  mountIntoUi(): boolean;
  teardownDom(): void;
}

function syncFallbackRadioGroup(
  buttons: Iterable<HTMLButtonElement>,
  active: HTMLButtonElement | null,
): void {
  const list = [...buttons];
  const focusIdx = active ? list.indexOf(active) : 0;
  const targetIdx = Math.max(focusIdx, 0);
  list.forEach((btn, i) => {
    btn.setAttribute('aria-checked', String(btn === active));
    btn.tabIndex = i === targetIdx ? 0 : -1;
  });
}

export function createBareLauncherDomHelper(
  state: BareLauncherRuntimeState,
  doc: Document | undefined,
  launch: (id: BareLauncherId, opts?: LaunchOptions) => Promise<boolean>,
): BareLauncherUiSync {
  let wireRadioFn: typeof wireRadioGroup | null = null;
  const pendingRadioGroups: Array<() => void> = [];

  const ensureRadioWiring = (initFn: () => void): void => {
    if (wireRadioFn) {
      initFn();
      return;
    }
    pendingRadioGroups.push(initFn);
    if (pendingRadioGroups.length > 1) return;
    void import('../ui-radiogroup-shim.ts')
      .then((mod) => {
        if (state.stopped) return;
        wireRadioFn = mod.wireRadioGroup;
        const queue = pendingRadioGroups.splice(0, pendingRadioGroups.length);
        for (const fn of queue) fn();
      })
      .catch(() => {
        pendingRadioGroups.length = 0;
      });
  };

  const syncCraftUi = (): void => {
    if (state.craftToggleBtn) {
      state.craftToggleBtn.setAttribute(
        'aria-pressed',
        String(state.currentCraftTier !== 'none' || state.craftBarOpen),
      );
      state.craftToggleBtn.setAttribute('aria-expanded', String(state.craftBarOpen));
    }
    if (state.craftBarEl) {
      state.craftBarEl.hidden = !state.craftBarOpen;
    }
    const activeTierBtn = state.craftTierBtns.get(state.currentCraftTier) ?? null;
    if (state.craftTierRg) state.craftTierRg.sync(activeTierBtn);
    else syncFallbackRadioGroup(state.craftTierBtns.values(), activeTierBtn);
  };

  const syncAutopilotUi = (): void => {
    const active = Boolean(state.autopilotCtrl?.active) || state.activeAutopilotMode !== null;
    if (state.autopilotToggleBtn) {
      state.autopilotToggleBtn.setAttribute(
        'aria-pressed',
        String(Boolean(state.autopilotCtrl?.open || active)),
      );
    }
    const activeModeBtn =
      state.activeAutopilotMode && state.activeAutopilotMode !== 'panel'
        ? (state.autopilotModeBtns.get(state.activeAutopilotMode) ?? null)
        : null;
    if (state.autopilotRg) state.autopilotRg.sync(activeModeBtn);
    else syncFallbackRadioGroup(state.autopilotModeBtns.values(), activeModeBtn);
    if (state.pilotHintEl) {
      state.pilotHintEl.hidden = !active;
    }
  };

  const syncDockUi = (): void => {
    let activeToolBtn: HTMLButtonElement | null = null;
    for (const [id, btn] of state.dockToolBtns) {
      const pressed =
        id === 'digging'
          ? Boolean(state.diggingCtrl?.panelOpen) || state.activeDockTool === 'digging'
          : id === 'building'
            ? Boolean(state.buildingCtrl?.panelOpen) || state.activeDockTool === 'building'
            : state.activeDockTool === 'world-markings';
      if (pressed && !activeToolBtn) activeToolBtn = btn;
    }
    if (state.dockRg) state.dockRg.sync(activeToolBtn);
    else syncFallbackRadioGroup(state.dockToolBtns.values(), activeToolBtn);
    if (state.dockHintEl) {
      state.dockHintEl.textContent = state.activeDockHint;
      state.dockHintEl.hidden = state.activeDockHint.length === 0;
    }
  };

  const setLoading = (id: BareLauncherId, loading: boolean): void => {
    if (id === 'craft' && state.craftToggleBtn) state.craftToggleBtn.disabled = loading;
    if (id === 'flight-autopilot' && state.autopilotToggleBtn) {
      state.autopilotToggleBtn.disabled = loading;
    }
    if (id === 'digging' || id === 'world-markings' || id === 'building') {
      const btn = state.dockToolBtns.get(id);
      if (btn) btn.disabled = loading;
    }
  };

  const triggerExistingSelector = (selector: string): boolean => {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    const el = doc.querySelector<HTMLElement>(selector);
    if (el && typeof el.click === 'function') {
      el.click();
      return true;
    }
    return false;
  };

  const makeBtn = (
    targetDoc: Document,
    label: string,
    attrs: Record<string, string>,
    onClick: (ev: MouseEvent) => void,
  ): HTMLButtonElement => {
    const btn = targetDoc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-bare-btn';
    btn.textContent = label;
    for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v);
    btn.addEventListener('click', (ev) => {
      if (state.stopped) return;
      if (ev.detail > 0) btn.blur();
      onClick(ev);
    });
    return btn;
  };

  const mountIntoUi = (): boolean => {
    if (state.stopped || !doc || typeof doc.querySelector !== 'function') return false;

    const modePanel = doc.querySelector<HTMLElement>('.aw-panel.aw-p-mode');
    if (modePanel) {
      // 1. Flying Craft button right beside Walk | Fly inside the Movement row.
      if (!state.craftToggleBtn) {
        const moveRow = modePanel.querySelector<HTMLElement>('.aw-row[aria-label="Movement"]');
        if (moveRow) {
          state.craftToggleBtn = makeBtn(
            doc,
            'Craft',
            {
              'data-aw-launcher': 'craft',
              'data-aw-kind': 'toggle',
              'aria-pressed': 'false',
              'aria-expanded': 'false',
              title: 'Personal Craft — Suit, Flycycle & Ship (lazy-loaded)',
            },
            () => {
              void launch('craft');
            },
          );
          const readout = moveRow.querySelector('.aw-mode-readout');
          if (readout) moveRow.insertBefore(state.craftToggleBtn, readout);
          else moveRow.append(state.craftToggleBtn);
        }
      }

      if (!state.craftBarEl) {
        const craftBarEl = doc.createElement('div');
        craftBarEl.className = 'aw-bare-craft-bar';
        craftBarEl.dataset.role = 'bare-craft-bar';
        craftBarEl.hidden = true;
        state.craftBarEl = craftBarEl;

        const row = doc.createElement('div');
        row.className = 'aw-bare-craft-row';
        row.setAttribute('role', 'radiogroup');
        row.setAttribute('aria-label', 'Personal craft tier');

        for (const item of CRAFT_TIER_LIST) {
          const btn = makeBtn(
            doc,
            item.label,
            {
              role: 'radio',
              'data-aw-craft-tier': item.tier,
              'data-aw-kind': 'choice',
              'aria-checked': String(item.tier === state.currentCraftTier),
              title: `Switch personal craft to ${item.label}`,
            },
            () => {
              void launch('craft', { craftTier: item.tier });
            },
          );
          state.craftTierBtns.set(item.tier, btn);
          row.append(btn);
        }
        ensureRadioWiring(() => {
          if (state.stopped || !state.craftBarEl || state.craftTierRg) return;
          state.craftTierRg =
            wireRadioFn?.(row, {
              buttons: [...state.craftTierBtns.values()],
              label: 'Personal craft tier',
            }) ?? null;
          syncCraftUi();
        });

        const craftMetaEl = doc.createElement('span');
        craftMetaEl.className = 'aw-bare-craft-meta';
        craftMetaEl.textContent = 'Select Suit, Flycycle, or Ship to launch';
        state.craftMetaEl = craftMetaEl;

        const hint = doc.createElement('p');
        hint.className = 'aw-bare-craft-hint';
        hint.textContent = BARE_TOOL_HINTS.craft;

        craftBarEl.append(row, craftMetaEl, hint);
        const flyTools = modePanel.querySelector('[data-role="fly-tools"]');
        if (flyTools) modePanel.insertBefore(craftBarEl, flyTools);
        else modePanel.append(craftBarEl);
        syncCraftUi();
      }

      // 2. Autopilot button + 1-click modes directly inside the bare-`/` Fly bar.
      if (!state.autopilotGroupEl) {
        const flyTools = modePanel.querySelector<HTMLElement>('[data-role="fly-tools"]');
        if (flyTools) {
          const autopilotGroupEl = doc.createElement('div');
          autopilotGroupEl.className = 'aw-fly-group aw-bare-autopilot-group';
          autopilotGroupEl.dataset.awLauncherGroup = 'autopilot';
          state.autopilotGroupEl = autopilotGroupEl;

          const labelEl = doc.createElement('span');
          labelEl.className = 'aw-fly-label';
          labelEl.textContent = 'Pilot';

          const chips = doc.createElement('div');
          chips.className = 'aw-fly-chips';
          chips.setAttribute('role', 'group');
          chips.setAttribute('aria-label', 'Flight autopilot');

          state.autopilotToggleBtn = makeBtn(
            doc,
            'Autopilot',
            {
              'data-aw-launcher': 'flight-autopilot',
              'data-aw-kind': 'toggle',
              'aria-pressed': 'false',
              title: 'Open Flight Autopilot controls (lazy-loaded)',
            },
            () => {
              void launch('flight-autopilot', { autopilotMode: 'panel' });
            },
          );
          chips.append(state.autopilotToggleBtn);

          const modeRadioGroupEl = doc.createElement('div');
          modeRadioGroupEl.className = 'aw-bare-pilot-radios';
          modeRadioGroupEl.setAttribute('role', 'radiogroup');
          modeRadioGroupEl.setAttribute('aria-label', 'Flight autopilot mode');

          for (const quick of AUTOPILOT_QUICK_MODES) {
            const btn = makeBtn(
              doc,
              quick.label,
              {
                role: 'radio',
                'data-aw-autopilot-mode': quick.mode,
                'data-aw-kind': 'choice',
                'aria-checked': 'false',
                title: quick.title,
              },
              () => {
                void launch('flight-autopilot', { autopilotMode: quick.mode });
              },
            );
            state.autopilotModeBtns.set(quick.mode, btn);
            modeRadioGroupEl.append(btn);
          }
          chips.append(modeRadioGroupEl);
          ensureRadioWiring(() => {
            if (state.stopped || state.autopilotRg) return;
            state.autopilotRg =
              wireRadioFn?.(modeRadioGroupEl, {
                buttons: [...state.autopilotModeBtns.values()],
                label: 'Flight autopilot mode',
              }) ?? null;
            syncAutopilotUi();
          });

          const pilotHintEl = doc.createElement('p');
          pilotHintEl.className = 'aw-bare-pilot-hint';
          pilotHintEl.textContent = BARE_TOOL_HINTS['flight-autopilot'];
          pilotHintEl.hidden = true;
          state.pilotHintEl = pilotHintEl;

          autopilotGroupEl.append(labelEl, chips, pilotHintEl);
          flyTools.append(autopilotGroupEl);
          syncAutopilotUi();
        }
      }
    }

    // 3. Dig, Draw & Build quick-launch strip + 1-line inline usage hint directly inside Tool Dock.
    const dockPanel = doc.querySelector<HTMLElement>('.aw-panel.aw-p-tool-dock');
    const dockOpenBtn = dockPanel?.querySelector<HTMLElement>('.aw-tooldock-open') ?? null;
    if (dockPanel && dockOpenBtn && !state.dockStripEl) {
      const dockStripEl = doc.createElement('div');
      dockStripEl.className = 'aw-bare-dock-strip';
      dockStripEl.setAttribute('role', 'radiogroup');
      dockStripEl.setAttribute('aria-label', 'World tools');
      state.dockStripEl = dockStripEl;

      for (const tool of DOCK_TOOLS) {
        const btn = makeBtn(
          doc,
          tool.label,
          {
            role: 'radio',
            'data-aw-launcher': tool.id,
            // One tool at a time (#4828, #4843): a single-choice radiogroup, and picking
            // one puts the other away (see closeOtherDockTools).
            'data-aw-kind': 'choice',
            'aria-checked': 'false',
            title: tool.title,
          },
          () => {
            void launch(tool.id);
          },
        );
        state.dockToolBtns.set(tool.id, btn);
        dockStripEl.append(btn);
      }

      ensureRadioWiring(() => {
        if (state.stopped || state.dockRg) return;
        state.dockRg =
          wireRadioFn?.(dockStripEl, {
            buttons: [...state.dockToolBtns.values()],
            label: 'World tools',
          }) ?? null;
        syncDockUi();
      });

      const dockHintEl = doc.createElement('p');
      dockHintEl.className = 'aw-bare-dock-hint';
      dockHintEl.setAttribute('role', 'status');
      dockHintEl.setAttribute('aria-live', 'polite');
      dockHintEl.hidden = true;
      state.dockHintEl = dockHintEl;

      dockPanel.append(dockStripEl, dockHintEl);
      syncDockUi();
    }

    return Boolean(state.craftToggleBtn && state.autopilotGroupEl && state.dockStripEl);
  };

  const teardownDom = (): void => {
    pendingRadioGroups.length = 0;
    wireRadioFn = null;
    state.craftTierRg?.destroy();
    state.craftTierRg = null;
    state.autopilotRg?.destroy();
    state.autopilotRg = null;
    state.dockRg?.destroy();
    state.dockRg = null;

    state.craftToggleBtn?.remove();
    state.craftToggleBtn = null;
    state.craftBarEl?.remove();
    state.craftBarEl = null;
    state.craftMetaEl = null;
    state.craftTierBtns.clear();
    state.autopilotGroupEl?.remove();
    state.autopilotGroupEl = null;
    state.autopilotToggleBtn = null;
    state.pilotHintEl = null;
    state.autopilotModeBtns.clear();
    state.dockStripEl?.remove();
    state.dockStripEl = null;
    state.dockHintEl?.remove();
    state.dockHintEl = null;
    state.dockToolBtns.clear();
  };

  return {
    syncCraftUi,
    syncAutopilotUi,
    syncDockUi,
    setLoading,
    triggerExistingSelector,
    mountIntoUi,
    teardownDom,
  };
}
