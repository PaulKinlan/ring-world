import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';

describe('reticle', () => {
  it('stays hidden when not aiming and appears when aiming is active', () => {
    let aiming = false;
    const { panel } = mountFake({ isAiming: () => aiming });
    const el = panel('reticle');
    expect(el.hidden).toBe(true);
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(el).pointerEvents).toBe('none');

    // Simulate entering explore aim / pointer-lock.
    aiming = true;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(el.hidden).toBe(false);
    // Dual-tone contrast strokes: dark halo group and light foreground group.
    expect(el.querySelector('.aw-reticle-halo')).not.toBeNull();
    expect(el.querySelector('.aw-reticle-core')).not.toBeNull();

    // Leaving pointer-lock suppresses the reticle again.
    aiming = false;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(el.hidden).toBe(true);
  });

  it('excludes sky misses from hit highlight and syncs survey updates that arrived while hidden', async () => {
    let aiming = true;
    const { panel, ui } = mountFake({ isAiming: () => aiming });
    const el = panel('reticle');
    expect(el.hidden).toBe(false);

    // Survey hit highlights the reticle without adding focusable elements.
    ui.update({
      survey: { kind: 'arch', sector: 'kalo', material: 1, distanceM: 120_000 },
    });
    ui.flush();
    expect(el.classList.contains('aw-reticle-hit')).toBe(true);
    expect(el.querySelectorAll('button, input, select, [tabindex]').length).toBe(0);

    // Empty sky is a miss and must not keep the hit highlight active.
    ui.update({ survey: { kind: 'sky' } });
    ui.flush();
    expect(el.classList.contains('aw-reticle-hit')).toBe(false);

    // Ground hit turns highlight back on.
    ui.update({ survey: { kind: 'ground', sector: 'kalo', material: 2, distanceM: 42 } });
    ui.flush();
    expect(el.classList.contains('aw-reticle-hit')).toBe(true);

    // Hide reticle, flush a survey clear while hidden, then resume aiming -> no stale hit state.
    aiming = false;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(el.hidden).toBe(true);
    ui.update({ survey: { kind: 'sky' } });
    ui.flush();

    aiming = true;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(el.hidden).toBe(false);
    expect(el.classList.contains('aw-reticle-hit')).toBe(false);

    // Entering clean view (H) hides the area containing the reticle.
    await userEvent.keyboard('h');
    expect(el.closest('.aw-area')?.hasAttribute('hidden')).toBe(true);
    await userEvent.keyboard('h');
    expect(el.closest('.aw-area')?.hasAttribute('hidden')).toBe(false);
  });

  it('follows subscribeAiming for drag and touch look, with no pointerlockchange', () => {
    let aiming = false;
    let fire: ((a: boolean) => void) | undefined;
    let unsubscribed = false;
    const { panel, ui } = mountFake({
      isAiming: () => aiming,
      subscribeAiming: (fn) => {
        fire = fn;
        return () => {
          unsubscribed = true;
        };
      },
    });
    const el = panel('reticle');
    expect(el.hidden).toBe(true);
    aiming = true;
    fire?.(true);
    expect(el.hidden).toBe(false);
    aiming = false;
    fire?.(false);
    expect(el.hidden).toBe(true);
    ui.destroy();
    expect(unsubscribed).toBe(true);
  });
});
