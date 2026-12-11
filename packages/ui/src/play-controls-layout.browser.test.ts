// Play controls together on the right (#4827, decision 2026-12-11): Walk / Fly / Craft sit
// under the Tools dock and a tool's panel opens directly beneath them, on screen and clear
// of every other panel, at 1440x900 and 1280x720.
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { DORMANT_PANEL_SPECS, EAGER_PANELS } from './lazy.ts';
import { mountFake } from './test-mount.ts';

const SIZES: readonly (readonly [number, number])[] = [
  [1440, 900],
  [1280, 720],
];
/** The panel each tool opens, with the height it has on the live page. */
const TOOL_PANELS: readonly (readonly [string, number])[] = [
  ['world-markings', 44],
  ['building', 261],
];

function fill(el: HTMLElement, minHeightPx: number, widthPx = 300): void {
  el.hidden = false;
  if (el.childElementCount > 0) return;
  const box = document.createElement('div');
  box.style.minHeight = `${minHeightPx}px`;
  box.style.width = `${widthPx}px`;
  box.textContent = el.dataset.panel ?? '';
  el.append(box);
}

function intersects(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5
  );
}

function visiblePanels(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.aw-area > *')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  });
}

/** The corner height reaches CSS through a ResizeObserver, which runs with the next frame. */
async function settle(): Promise<void> {
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}

async function mountAt(w: number, h: number) {
  await page.viewport(w, h);
  const m = mountFake();
  m.root.style.width = `${w}px`;
  m.root.style.height = `${h}px`;
  m.ui.flush();
  fill(m.panel('tool-dock'), 67, 330);
  fill(m.panel('mode'), 30, 310);
  fill(m.panel('time'), 120, 310);
  fill(m.panel('field-journal'), 30, 310);
  // mountFake shows the telemetry notice, which is the tall thing in the bottom right corner.
  expect(m.root.querySelector<HTMLElement>('.aw-bottom-right')?.offsetHeight).toBeGreaterThan(100);
  await settle();
  return m;
}

afterEach(async () => {
  await page.viewport(1280, 720);
});

describe('play controls together on the right (#4827)', () => {
  it('ships the tool panels in the right column, after Tools and Walk / Fly / Craft', () => {
    const order = (id: string): number | undefined =>
      [...EAGER_PANELS, ...DORMANT_PANEL_SPECS].find((p) => p.id === id && p.area === 'top-right')
        ?.order;
    const dock = order('tool-dock') ?? Number.NaN;
    const mode = order('mode') ?? Number.NaN;
    expect(mode).toBeGreaterThan(dock);
    for (const id of ['world-markings', 'building']) {
      expect(order(id), id).toBeGreaterThan(mode);
    }
  });

  for (const [w, h] of SIZES) {
    it(`puts Walk / Fly / Craft directly under the Tools dock at ${w}x${h}`, async () => {
      const { root, panel } = await mountAt(w, h);
      const dock = panel('tool-dock').getBoundingClientRect();
      const mode = panel('mode').getBoundingClientRect();
      expect(panel('mode').parentElement).toBe(root.querySelector('.aw-top-right'));
      expect(mode.top).toBeGreaterThanOrEqual(dock.bottom);
      expect(mode.top - dock.bottom).toBeLessThanOrEqual(12);
      expect(Math.abs(mode.right - dock.right)).toBeLessThanOrEqual(1);
    });

    for (const [id, height] of TOOL_PANELS) {
      it(`opens ${id} beneath the play controls, on screen and clear of other panels at ${w}x${h}`, async () => {
        const { root, panel } = await mountAt(w, h);
        const tool = panel(id);
        fill(tool, height);
        await settle();
        const mode = panel('mode').getBoundingClientRect();
        const rect = tool.getBoundingClientRect();

        expect(rect.top).toBeGreaterThanOrEqual(mode.bottom);
        expect(rect.top - mode.bottom).toBeLessThanOrEqual(12);
        expect(Math.abs(rect.right - mode.right)).toBeLessThanOrEqual(1);

        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(w);
        expect(rect.bottom).toBeLessThanOrEqual(h);
        // Still tall enough to use; anything cut off scrolls inside the panel.
        expect(rect.height).toBeGreaterThanOrEqual(Math.min(height, 120));
        if (tool.scrollHeight > tool.clientHeight + 1) {
          expect(getComputedStyle(tool).overflowY).toBe('auto');
        }

        for (const other of visiblePanels(root)) {
          if (other === tool) continue;
          expect(
            intersects(rect, other.getBoundingClientRect()),
            `${id} overlaps ${other.className}`,
          ).toBe(false);
        }
      });
    }

    it(`keeps Time and Journal in the left column at ${w}x${h}`, async () => {
      const { root, panel } = await mountAt(w, h);
      const left = root.querySelector('.aw-bottom-left');
      expect(panel('time').parentElement).toBe(left);
      expect(panel('field-journal').parentElement).toBe(left);
      expect(panel('time').getBoundingClientRect().right).toBeLessThan(w / 2);
    });
  }
});
