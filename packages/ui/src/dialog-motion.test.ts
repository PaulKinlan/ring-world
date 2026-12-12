import { describe, expect, it } from 'vitest';
import {
  contentVisibilityCss,
  dialogEntryMotionCss,
  handleDialogTabTrap,
  progressiveDialogCss,
} from './dialog-motion.ts';
import { A11Y_SETTINGS_CSS } from './panels/a11y-settings/panel.ts';
import { ARTIFACTS_CSS } from './panels/artifacts/panel.ts';
import { CAIRNS_CSS } from './panels/cairns/panel.ts';
import { ECHO_STONES_CSS } from './panels/echo-stones/panel.ts';
import { FAUNA_GUIDE_CSS } from './panels/fauna-guide/panel.ts';
import { FIELD_JOURNAL_CSS } from './panels/field-journal/panel.ts';
import { FLAG_HUB_CSS } from './panels/flag-hub/panel.ts';
import { GEAR_HUD_CSS } from './panels/gear/panel.ts';
import { INVENTORY_HUD_CSS } from './panels/inventory/panel.ts';
import { SCRIPT_DECODER_CSS } from './panels/script-decoder/panel.ts';
import { TOOL_DOCK_CSS } from './panels/tool-dock/panel.ts';
import { TRANSIT_RIDE_CSS } from './panels/transit-ride/panel.ts';
import { WORLD_LAB_CSS } from './panels/world-lab/panel.ts';
import { WORLD_MARKINGS_CSS } from './panels/world-markings/panel.ts';

describe('dialog-motion progressive CSS builders (#4799)', () => {
  it('builds @starting-style opacity-only fade rules inside prefers-reduced-motion: no-preference without geometry scale', () => {
    const css = dialogEntryMotionCss('dialog.aw-demo-dialog');
    expect(css).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(css).toContain('dialog.aw-demo-dialog[open]');
    expect(css).toContain('opacity: 1;');
    expect(css).toContain('transition: opacity 0.16s ease;');
    expect(css).toContain('@starting-style');
    expect(css).toContain('opacity: 0.01;');
    expect(css).not.toContain('scale:');
    expect(css).not.toContain('!important');
    expect(css).not.toContain('.aw-ui[hidden]');
  });

  it('builds @supports (content-visibility: auto) blocks and returns empty string for empty rules', () => {
    expect(contentVisibilityCss([])).toBe('');
    const css = progressiveDialogCss('dialog.aw-demo-dialog', [
      { selector: '.aw-demo-row', intrinsicHeightPx: 64 },
      { selector: '.aw-demo-card', intrinsicHeightPx: 96 },
    ]);
    expect(css).toContain('@supports (content-visibility: auto)');
    expect(css).toContain('.aw-demo-row {');
    expect(css).toContain('contain-intrinsic-size: auto 64px;');
    expect(css).toContain('.aw-demo-card {');
    expect(css).toContain('contain-intrinsic-size: auto 96px;');
    expect(css).not.toContain('!important');
  });

  it('ships @starting-style, reduced-motion translate: none, forced-colors, and list content-visibility across modal UI panels', () => {
    const panels: ReadonlyArray<{
      readonly name: string;
      readonly css: string;
      readonly dialogSelector: string;
      readonly listSelectors: readonly string[];
    }> = [
      {
        name: 'flag-hub',
        css: FLAG_HUB_CSS,
        dialogSelector: 'dialog.aw-flaghub-dialog',
        listSelectors: [
          '.aw-flaghub-chip:not([data-search-hidden="true"])',
          '.aw-flaghub-ctrl:not([hidden])',
          'a.aw-flaghub-wb',
        ],
      },
      {
        name: 'fauna-guide',
        css: FAUNA_GUIDE_CSS,
        dialogSelector: 'dialog.aw-fguide-dialog',
        listSelectors: ['button.aw-fguide-card'],
      },
      {
        name: 'field-journal',
        css: FIELD_JOURNAL_CSS,
        dialogSelector: 'dialog.aw-journal-dialog',
        listSelectors: ['.aw-journal-card'],
      },
      {
        name: 'inventory',
        css: INVENTORY_HUD_CSS,
        dialogSelector: 'dialog.aw-inv-dialog',
        listSelectors: ['.aw-inv-recipe-card'],
      },
      {
        name: 'gear',
        css: GEAR_HUD_CSS,
        dialogSelector: 'dialog.aw-gear-dialog',
        listSelectors: ['.aw-gear-card', '.aw-gear-beacon-item'],
      },
      {
        name: 'script-decoder',
        css: SCRIPT_DECODER_CSS,
        dialogSelector: 'dialog.aw-decoder-dialog',
        listSelectors: ['.aw-decoder-item'],
      },
      {
        name: 'transit-ride',
        css: TRANSIT_RIDE_CSS,
        dialogSelector: 'dialog.aw-transit-dialog',
        listSelectors: ['button.aw-transit-station-btn'],
      },
      {
        name: 'world-lab',
        css: WORLD_LAB_CSS,
        dialogSelector: 'dialog.aw-worldlab-dialog',
        listSelectors: ['.aw-worldlab-card', '.aw-worldlab-showcase-item:not([hidden])'],
      },
      {
        name: 'tool-dock',
        css: TOOL_DOCK_CSS,
        dialogSelector: 'dialog.aw-tooldock-dialog',
        listSelectors: ['button.aw-tooldock-item'],
      },
      {
        name: 'a11y-settings',
        css: A11Y_SETTINGS_CSS,
        dialogSelector: 'dialog.aw-a11y-dialog',
        listSelectors: ['.aw-a11y-row'],
      },
      {
        name: 'artifacts',
        css: ARTIFACTS_CSS,
        dialogSelector: 'dialog.aw-artifact-dialog',
        listSelectors: [],
      },
      {
        name: 'cairns',
        css: CAIRNS_CSS,
        dialogSelector: 'dialog.aw-cairn-dialog',
        listSelectors: [],
      },
      {
        name: 'echo-stones',
        css: ECHO_STONES_CSS,
        dialogSelector: 'dialog.aw-echo-dialog',
        listSelectors: ['button.aw-echo-chip'],
      },
      {
        name: 'world-markings',
        css: WORLD_MARKINGS_CSS,
        dialogSelector: 'dialog.aw-markings-dialog',
        listSelectors: ['button.aw-markings-stamp-btn'],
      },
    ];

    for (const p of panels) {
      expect(p.css, `${p.name}: zero !important`).not.toContain('!important');
      expect(p.css, `${p.name}: zero .aw-ui[hidden]`).not.toMatch(/\.aw-ui\s*\[hidden\]/);
      expect(p.css, `${p.name}: prefers-reduced-motion: no-preference`).toContain(
        '@media (prefers-reduced-motion: no-preference)',
      );
      expect(p.css, `${p.name}: @starting-style`).toContain('@starting-style');
      expect(p.css, `${p.name}: dialog[open]`).toContain(`${p.dialogSelector}[open]`);
      expect(p.css, `${p.name}: prefers-reduced-motion: reduce`).toContain(
        '@media (prefers-reduced-motion: reduce)',
      );
      expect(p.css, `${p.name}: scale: none`).toContain('scale: none;');
      expect(p.css, `${p.name}: forced-colors: active`).toContain('@media (forced-colors: active)');
      expect(
        p.css.indexOf('@media (forced-colors: active)'),
        `${p.name}: forced-colors after @starting-style`,
      ).toBeGreaterThan(p.css.indexOf('@starting-style'));
      if (p.listSelectors.length > 0) {
        expect(p.css, `${p.name}: content-visibility: auto`).toContain(
          '@supports (content-visibility: auto)',
        );
        for (const sel of p.listSelectors) {
          expect(p.css, `${p.name}: selector ${sel}`).toContain(sel);
        }
      }
    }
  });
});

describe('handleDialogTabTrap (#5283)', () => {
  it('wraps Tab and Shift+Tab across visible focusables inside an open dialog', () => {
    let active: unknown = null;
    const makeEl = (opts: { hidden?: boolean; tabIndex?: number } = {}) => {
      const el = {
        hidden: opts.hidden ?? false,
        tabIndex: opts.tabIndex ?? 0,
        closest: (selector: string) => (selector === '[hidden]' && el.hidden ? el : null),
        focus: () => {
          active = el;
        },
      } as unknown as HTMLElement;
      return el;
    };
    const first = makeEl();
    const middle = makeEl();
    const skippedHidden = makeEl({ hidden: true });
    const skippedNegative = makeEl({ tabIndex: -1 });
    const last = makeEl();
    const elements = [first, middle, skippedHidden, skippedNegative, last];

    const dialog = {
      open: true,
      querySelectorAll: () => elements,
      contains: (node: unknown) => elements.includes(node as HTMLElement),
      ownerDocument: {
        get activeElement() {
          return active;
        },
      },
    } as unknown as HTMLDialogElement;

    const makeTabEvent = (shiftKey = false, ctrlKey = false) => {
      let prevented = false;
      return {
        ev: {
          key: 'Tab',
          shiftKey,
          ctrlKey,
          metaKey: false,
          altKey: false,
          preventDefault: () => {
            prevented = true;
          },
        } as unknown as KeyboardEvent,
        isPrevented: () => prevented,
      };
    };

    // Middle element passes through without intercepting browser focus advance.
    active = middle;
    const midEvt = makeTabEvent(false);
    expect(handleDialogTabTrap(midEvt.ev, dialog)).toBe(false);
    expect(midEvt.isPrevented()).toBe(false);

    // Forward Tab from last wraps to first.
    active = last;
    const forwardWrap = makeTabEvent(false);
    expect(handleDialogTabTrap(forwardWrap.ev, dialog)).toBe(true);
    expect(forwardWrap.isPrevented()).toBe(true);
    expect(active).toBe(first);

    // Backward Shift+Tab from first wraps to last (skipping hidden / tabIndex -1 elements).
    const backWrap = makeTabEvent(true);
    expect(handleDialogTabTrap(backWrap.ev, dialog)).toBe(true);
    expect(backWrap.isPrevented()).toBe(true);
    expect(active).toBe(last);

    // Focus outside the dialog pulls into first (or last on Shift+Tab).
    active = null;
    const outsideTab = makeTabEvent(false);
    expect(handleDialogTabTrap(outsideTab.ev, dialog)).toBe(true);
    expect(active).toBe(first);

    // Modifier chords and closed dialogs are ignored.
    const ctrlTab = makeTabEvent(false, true);
    expect(handleDialogTabTrap(ctrlTab.ev, dialog)).toBe(false);
    (dialog as { open: boolean }).open = false;
    active = last;
    const closedTab = makeTabEvent(false);
    expect(handleDialogTabTrap(closedTab.ev, dialog)).toBe(false);
  });
});
