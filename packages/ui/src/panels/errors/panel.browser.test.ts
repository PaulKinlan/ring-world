import type { ObsRecord } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { ERRORS_KEPT } from './panel.ts';

const err = (msg: string, th: ObsRecord['th'] = 'render'): ObsRecord => ({
  k: 'error',
  th,
  t: 1,
  msg,
});

describe('errors', () => {
  it('is empty and hidden until an error arrives', () => {
    const { panel } = mountFake({ dev: true });
    const el = panel('errors');
    expect(el.childElementCount).toBe(0);
    expect(getComputedStyle(el).display).toBe('none');
  });

  it('lists recent errors newest first, with their thread, and clears', () => {
    const { panel, ui } = mountFake({ dev: true });
    ui.sink.write([
      err('first'),
      { k: 'count', n: 'x', th: 'main', t: 1, v: 1 },
      err('second', 'sim'),
    ]);
    ui.flush();
    const el = panel('errors');
    expect(el.querySelector('h2')?.textContent).toBe('2 errors');
    expect([...el.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'simsecond',
      'renderfirst',
    ]);
    el.querySelector('button')?.click();
    ui.flush();
    expect(el.childElementCount).toBe(0);
  });

  it(`keeps the last ${ERRORS_KEPT} and counts all`, () => {
    const { panel, ui } = mountFake({ dev: true });
    ui.sink.write(Array.from({ length: 50 }, (_, i) => err(`e${i}`)));
    ui.flush();
    const el = panel('errors');
    expect(el.querySelectorAll('li').length).toBe(ERRORS_KEPT);
    expect(el.querySelector('h2')?.textContent).toBe('50 errors');
    expect(el.querySelector('li')?.textContent).toBe('rendere49');
  });

  it('shows a new error that arrives after Clear, before the next update', () => {
    const { panel, ui } = mountFake({ dev: true });
    ui.sink.write([err('old')]);
    ui.flush();
    const el = panel('errors');
    el.querySelector('button')?.click();
    ui.sink.write([err('new')]);
    ui.flush();
    expect([...el.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['rendernew']);
  });
});
