import { describe, expect, it } from 'vitest';
import panel, { WORLD_MARKINGS_CSS } from './panel.ts';
import {
  clampUiMarkingRadiusM,
  formatUiMarkingSummary,
  isValidUiMarkingPigmentId,
  isValidUiMarkingStampId,
  MAX_WORLD_MARKINGS_TEXT_LEN,
  normalizeUiMarkingRollDeg,
  normalizeWorldMarkingsDetail,
  UI_MARKING_DEFAULT_RADIUS_M,
  UI_MARKING_MAX_RADIUS_M,
  UI_MARKING_MIN_RADIUS_M,
  UI_MARKING_PIGMENT_IDS,
  UI_MARKING_PIGMENTS,
  UI_MARKING_ROLL_PRESETS,
  UI_MARKING_STAMP_IDS,
  UI_MARKING_STAMPS,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
} from './types.ts';

describe('ui/panels/world-markings helpers', () => {
  it('exports stable DOM event names and closed 16-stamp / 6-pigment catalogs', () => {
    expect(WORLD_MARKINGS_EVENT).toBe('arcward:world-markings');
    expect(WORLD_MARKINGS_ACTION_EVENT).toBe('arcward:world-markings-action');

    expect(UI_MARKING_STAMPS).toHaveLength(16);
    expect(UI_MARKING_STAMP_IDS).toHaveLength(16);
    expect(UI_MARKING_STAMPS.map((s) => s.atlasIndex)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
    expect(UI_MARKING_STAMPS.filter((s) => s.group === 'explorer')).toHaveLength(8);
    expect(UI_MARKING_STAMPS.filter((s) => s.group === 'glyph')).toHaveLength(8);

    expect(UI_MARKING_PIGMENTS).toHaveLength(6);
    expect(UI_MARKING_PIGMENT_IDS).toHaveLength(6);
    expect(UI_MARKING_PIGMENTS.filter((p) => p.emissive).map((p) => p.id)).toEqual(['spore-ink']);
    expect(UI_MARKING_ROLL_PRESETS).toEqual([-45, 0, 45]);
  });

  it('validates closed stamp and pigment enums and rejects free text or prototype keys', () => {
    for (const id of UI_MARKING_STAMP_IDS) {
      expect(isValidUiMarkingStampId(id)).toBe(true);
    }
    for (const id of UI_MARKING_PIGMENT_IDS) {
      expect(isValidUiMarkingPigmentId(id)).toBe(true);
    }

    for (const bad of [
      null,
      undefined,
      42,
      '',
      'toString',
      '__proto__',
      'constructor',
      'freehand',
      '<script>alert(1)</script>',
    ]) {
      expect(isValidUiMarkingStampId(bad)).toBe(false);
      expect(isValidUiMarkingPigmentId(bad)).toBe(false);
    }
  });

  it('clamps radii, normalizes rotation presets, and formats non-color-only summaries', () => {
    expect(clampUiMarkingRadiusM(0.01)).toBe(UI_MARKING_MIN_RADIUS_M);
    expect(clampUiMarkingRadiusM(9.9)).toBe(UI_MARKING_MAX_RADIUS_M);
    expect(clampUiMarkingRadiusM(Number.NaN)).toBe(UI_MARKING_DEFAULT_RADIUS_M);
    expect(clampUiMarkingRadiusM(Number.POSITIVE_INFINITY)).toBe(UI_MARKING_DEFAULT_RADIUS_M);
    expect(clampUiMarkingRadiusM(0.73)).toBe(0.75);

    expect(normalizeUiMarkingRollDeg(-45)).toBe(-45);
    expect(normalizeUiMarkingRollDeg(0)).toBe(0);
    expect(normalizeUiMarkingRollDeg(45)).toBe(45);
    expect(normalizeUiMarkingRollDeg(90)).toBe(0);
    expect(normalizeUiMarkingRollDeg(Number.NaN)).toBe(0);

    expect(formatUiMarkingSummary('glyph-star', 'spore-ink', 0.8, 45)).toBe(
      'Star · Spore Ink (Cave glow) · 0.80 m · +45°',
    );
    expect(formatUiMarkingSummary('handprint', 'ochre', 0.55, -45)).toBe(
      'Handprint · Ochre (Matte earth) · 0.55 m · -45°',
    );
  });

  it('normalizes untrusted world-markings details against arrays, -0, and non-finite metrics', () => {
    expect(Object.is(normalizeUiMarkingRollDeg(-0), 0)).toBe(true);
    expect(normalizeWorldMarkingsDetail(null)).toBeNull();
    expect(normalizeWorldMarkingsDetail([])).toBeNull();

    const clean = normalizeWorldMarkingsDetail({
      active: 1,
      toggleDialogNonce: Number.NaN,
      openDialogNonce: -0,
      counts: {
        ringCount: Number.NaN,
        maxRing: -0,
        cellCount: -0,
        maxCell: Number.POSITIVE_INFINITY,
        nearbyCount: -4,
      },
      canEraseNearest: 'yes',
      nearestLabel: 42,
      statusMessage: { kind: '__proto__', text: 'Placed', nonce: Number.NaN },
    });

    expect(clean?.active).toBe(true);
    expect(clean?.toggleDialogNonce).toBeUndefined();
    expect(Object.is(clean?.openDialogNonce, 0)).toBe(true);
    expect(clean?.counts).toEqual({
      ringCount: 0,
      maxRing: 1,
      cellCount: 0,
      maxCell: 32,
      nearbyCount: 0,
    });
    expect(clean?.canEraseNearest).toBeUndefined();
    expect(clean?.nearestLabel).toBeUndefined();
    expect(clean?.statusMessage).toEqual({ kind: 'info', text: 'Placed', nonce: undefined });
  });

  it('ships Clean View, #3053/#3088 HUD-yield & complete forced-colors hover/pressed/disabled CSS', () => {
    expect(WORLD_MARKINGS_CSS).not.toContain('!important');
    expect(WORLD_MARKINGS_CSS).toContain('body.aw-clean .aw-panel.aw-p-world-markings');
    expect(WORLD_MARKINGS_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-markings-dialog',
    );
    const fcBlock = WORLD_MARKINGS_CSS.slice(
      WORLD_MARKINGS_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-markings-stamp-btn:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-markings-pigment-btn[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('.aw-ui button.aw-markings-btn-secondary:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('blocks prototype-inherited fields, strips control chars & caps text, normalizes -0 status nonce, ships 5th Clean View & ignores IME keyCode 229 Escape', () => {
    const protoPayload = Object.create({
      active: true,
      toggleDialogNonce: 9,
      counts: { ringCount: 5, maxRing: 256, cellCount: 2, maxCell: 32 },
      canEraseNearest: true,
      nearestLabel: 'Proto Marking',
      statusMessage: { kind: 'error', text: 'Proto Error', nonce: 4 },
    });
    expect(normalizeWorldMarkingsDetail(protoPayload)).toEqual({
      active: false,
      toggleDialogNonce: undefined,
      openDialogNonce: undefined,
      counts: undefined,
      canEraseNearest: undefined,
      nearestLabel: undefined,
      statusMessage: undefined,
    });

    const cleaned = normalizeWorldMarkingsDetail({
      active: true,
      nearestLabel: `Handprint\u0007\u001b ${'Z'.repeat(MAX_WORLD_MARKINGS_TEXT_LEN + 30)}`,
      statusMessage: {
        kind: 'info',
        text: `Stamped\u0000\u009b ${'W'.repeat(MAX_WORLD_MARKINGS_TEXT_LEN + 30)}`,
        nonce: -0,
      },
    });
    expect(cleaned?.nearestLabel?.length).toBe(MAX_WORLD_MARKINGS_TEXT_LEN);
    expect(cleaned?.nearestLabel).not.toContain('\u0007');
    expect(cleaned?.statusMessage?.text.length).toBe(MAX_WORLD_MARKINGS_TEXT_LEN);
    expect(cleaned?.statusMessage?.text).not.toContain('\u0000');
    expect(Object.is(cleaned?.statusMessage?.nonce, 0)).toBe(true);

    const controlOnlyLabel = normalizeWorldMarkingsDetail({
      active: true,
      nearestLabel: '\u0000\u001b\u007f',
    });
    expect(controlOnlyLabel?.nearestLabel).toBeNull();

    expect(WORLD_MARKINGS_CSS).toContain('.aw-clean .aw-panel.aw-p-world-markings');

    // Verify keyCode === 229 IME composition guard does not close an open dialog on Escape.
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const makeEl = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const elListeners = new Map<string, Array<(ev: unknown) => void>>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        hidden: false,
        textContent: '',
        value: '',
        open: false,
        disabled: false,
        isConnected: true,
        style: {} as Record<string, string>,
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
          if (k === 'open') el.open = true;
        },
        removeAttribute: (k: string) => {
          attrs.delete(k);
          if (k === 'open') el.open = false;
        },
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          const list = elListeners.get(type) ?? [];
          list.push(fn);
          elListeners.set(type, list);
          if (tag === 'dialog') {
            const gList = listeners.get(type) ?? [];
            gList.push(fn);
            listeners.set(type, gList);
          }
        },
        removeEventListener: () => {},
        append: () => {},
        remove: () => {},
        closest: () => null,
        querySelector: () => null,
        showModal: () => {
          el.open = true;
        },
        close: () => {
          el.open = false;
        },
      };
      return el;
    };
    const target = new EventTarget();
    const stubDoc = {
      activeElement: null,
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
      createDocumentFragment: () => makeEl('fragment'),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    } as unknown as Document;

    const host = makeEl('div');
    host.ownerDocument = stubDoc;
    const origDocument = globalThis.document;
    globalThis.document = stubDoc;
    try {
      const handle = panel.mount({
        el: host as unknown as HTMLElement,
        api: {},
        toast: () => {},
      } as unknown as Parameters<typeof panel.mount>[0]);

      stubDoc.dispatchEvent(
        new CustomEvent(WORLD_MARKINGS_EVENT, {
          detail: { active: true, openDialogNonce: 1 },
        }),
      );
      let prevented = false;
      for (const fn of listeners.get('keydown') ?? []) {
        fn({
          code: 'Escape',
          isComposing: false,
          keyCode: 229,
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation: () => {},
        });
      }
      expect(prevented).toBe(false);

      for (const fn of listeners.get('keydown') ?? []) {
        fn({
          code: 'Escape',
          isComposing: false,
          keyCode: 27,
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation: () => {},
        });
      }
      expect(prevented).toBe(true);
      handle.destroy?.();
    } finally {
      globalThis.document = origDocument;
    }
  });
});
