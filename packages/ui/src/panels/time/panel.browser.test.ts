import { describe, expect, it } from 'vitest';
import { mountFake, slide } from '../../test-mount.ts';

function parts(el: HTMLElement) {
  const [speed, day] = [...el.querySelectorAll<HTMLInputElement>('input[type="range"]')];
  const outs = [...el.querySelectorAll('output')];
  return { pause: el.querySelector('button') as HTMLButtonElement, speed, day, outs } as {
    pause: HTMLButtonElement;
    speed: HTMLInputElement;
    day: HTMLInputElement;
    outs: HTMLOutputElement[];
  };
}

describe('time', () => {
  it('pauses and resumes at the speed it had', () => {
    const { panel, api, ui } = mountFake();
    const { pause, speed } = parts(panel('time'));
    slide(speed, 3);
    pause.click();
    ui.flush();
    expect(pause.getAttribute('aria-pressed')).toBe('true');
    expect(pause.textContent).toBe('Play');
    pause.click();
    expect(api.callsOf('setTimeScale')).toEqual([[1000], [0], [1000]]);
  });

  it('maps the speed slider to 1x..100,000x and shows it', () => {
    const { panel, api, ui } = mountFake();
    const { speed, outs } = parts(panel('time'));
    slide(speed, 5);
    slide(speed, 0);
    slide(speed, Math.log10(250));
    ui.flush();
    expect(api.callsOf('setTimeScale')).toEqual([[100_000], [1], [250]]);
    expect(outs[0]?.textContent).toBe('×250');
  });

  it('sets the time of day and shows game updates as a clock', () => {
    const { panel, api, ui } = mountFake();
    const { day, outs } = parts(panel('time'));
    slide(day, 0.5);
    expect(api.callsOf('setTimeOfDay')).toEqual([[0.5]]);
    ui.update({ dayFraction: 0.75 });
    ui.flush();
    expect(day.value).toBe('0.75');
    expect(outs[1]?.textContent).toBe('18:00');
  });

  it('resumes at a speed the game set, not the last slider move', () => {
    const { panel, api, ui } = mountFake();
    const { pause } = parts(panel('time'));
    ui.update({ timeScale: 1000 });
    pause.click();
    pause.click();
    expect(api.callsOf('setTimeScale')).toEqual([[0], [1000]]);
  });
});
