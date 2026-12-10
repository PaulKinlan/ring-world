// Pure-Node accessibility CSS checks for `packages/ui/src/panels/touch-controls/panel.ts`.
import { describe, expect, it } from 'vitest';
import { TOUCH_CONTROLS_CSS } from './panel.ts';

describe('touch-controls/panel CSS hygiene', () => {
  it('includes zero-!important focus-visible, Clean View, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(TOUCH_CONTROLS_CSS).not.toContain('!important');
    expect(TOUCH_CONTROLS_CSS).toContain(':focus-visible');
    expect(TOUCH_CONTROLS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(TOUCH_CONTROLS_CSS).toContain('html.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('body.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = TOUCH_CONTROLS_CSS.slice(
      TOUCH_CONTROLS_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
