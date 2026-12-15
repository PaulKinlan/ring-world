// Task mobile-shell (#378). The shell on a real Chromium page, with the phone's viewport,
// screen, wake lock and full screen faked so each can be refused. Real touch gestures on an
// emulated 844x390 phone are checked by tools in the log (docs/log/2026-12-08-mobile-shell.md).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptSharedAudioGestureContext } from '../audio/gesture-unlock.ts';
import mobileFlag, { wantsMobileShell } from '../flags/mobile-shell.ts';
import {
  installMobileShell,
  isCoarsePointer,
  MOBILE_VIEWPORT,
  type MobileShell,
  type MobileWindow,
  PORTRAIT_HINT,
  START_LABEL,
} from './shell.ts';

class FakeViewport extends EventTarget {
  width: number;
  height: number;
  offsetLeft = 0;
  offsetTop = 0;
  constructor(width: number, height: number) {
    super();
    this.width = width;
    this.height = height;
  }
  set(w: number, h: number): void {
    this.width = w;
    this.height = h;
    this.dispatchEvent(new Event('resize'));
  }
}

class FakeSentinel extends EventTarget {
  released = false;
  async release(): Promise<void> {
    this.released = true;
  }
}

interface Phone {
  win: MobileWindow;
  vv: FakeViewport;
  orientation: EventTarget & { lock: ReturnType<typeof vi.fn> };
  wakeRequest: ReturnType<typeof vi.fn>;
  sentinels: FakeSentinel[];
}

function fakePhone(
  opts: { lock?: 'ok' | 'refuse' | 'none'; wake?: 'ok' | 'refuse' | 'none' } = {},
): Phone {
  const target = new EventTarget();
  const vv = new FakeViewport(844, 390);
  const orientation = Object.assign(new EventTarget(), {
    type: 'landscape-primary',
    lock: vi.fn(async () => {
      if (opts.lock === 'refuse') throw new DOMException('no', 'NotSupportedError');
    }),
  });
  const sentinels: FakeSentinel[] = [];
  const wakeRequest = vi.fn(async () => {
    if (opts.wake === 'refuse') throw new DOMException('no', 'NotAllowedError');
    const s = new FakeSentinel();
    sentinels.push(s);
    return s;
  });
  const win = Object.assign(target, {
    visualViewport: vv,
    screen: { orientation: opts.lock === 'none' ? undefined : orientation },
    navigator: opts.wake === 'none' ? {} : { wakeLock: { request: wakeRequest } },
    innerWidth: 844,
    innerHeight: 390,
    matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
  }) as unknown as MobileWindow;
  return { win, vv, orientation, wakeRequest, sentinels };
}

let canvas: HTMLCanvasElement;
let shell: MobileShell | undefined;
let events: Array<[string, Record<string, unknown>]>;
const report = (name: string, data: Record<string, unknown>) => {
  events.push([name, data]);
};
const originalFullscreen = document.documentElement.requestFullscreen;

function fullscreen(result: 'ok' | 'refuse'): void {
  document.documentElement.requestFullscreen = vi.fn(async () => {
    if (result === 'refuse') throw new TypeError('Permissions check failed');
  });
}

beforeEach(() => {
  events = [];
  canvas = document.createElement('canvas');
  canvas.id = 'game-test';
  canvas.style.width = '100vw';
  canvas.style.height = '100vh';
  document.body.append(canvas);
  fullscreen('ok');
});

afterEach(() => {
  shell?.dispose();
  shell = undefined;
  canvas.remove();
  document.documentElement.requestFullscreen = originalFullscreen;
});

function startButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('.aw-mobile-start');
}

describe('mobile shell', () => {
  it('stops scroll, zoom, selection, callouts and tap highlights', () => {
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    expect(document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content).toBe(
      MOBILE_VIEWPORT,
    );
    const html = getComputedStyle(document.documentElement);
    expect(html.overscrollBehaviorY).toBe('none');
    expect(html.userSelect).toBe('none');
    expect(html.touchAction).toBe('manipulation');
    expect(getComputedStyle(canvas).touchAction).toBe('none');
    // Long press, double tap and two-finger moves are cancelled.
    const ctx = new MouseEvent('contextmenu', { cancelable: true, bubbles: true });
    canvas.dispatchEvent(ctx);
    expect(ctx.defaultPrevented).toBe(true);
    const dbl = new MouseEvent('dblclick', { cancelable: true, bubbles: true });
    canvas.dispatchEvent(dbl);
    expect(dbl.defaultPrevented).toBe(true);
    const t1 = new Touch({ identifier: 1, target: canvas, clientX: 10, clientY: 10 });
    const t2 = new Touch({ identifier: 2, target: canvas, clientX: 90, clientY: 90 });
    const pinch = new TouchEvent('touchmove', {
      touches: [t1, t2],
      cancelable: true,
      bubbles: true,
    });
    canvas.dispatchEvent(pinch);
    expect(pinch.defaultPrevented).toBe(true);
    const swipe = new TouchEvent('touchmove', { touches: [t1], cancelable: true, bubbles: true });
    canvas.dispatchEvent(swipe);
    expect(swipe.defaultPrevented).toBe(true);
  });

  it('keeps the canvas the size of the visual viewport, one resize per change', async () => {
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    expect(canvas.style.width).toBe('844px');
    expect(canvas.style.height).toBe('390px');
    const sizes: string[] = [];
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) sizes.push(`${e.contentRect.width}x${e.contentRect.height}`);
    });
    ro.observe(canvas);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    sizes.length = 0;
    // Rotate to portrait: the browser fires several events for one rotation.
    phone.vv.set(390, 844);
    phone.win.dispatchEvent(new Event('resize'));
    phone.orientation.dispatchEvent(new Event('change'));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(canvas.style.width).toBe('390px');
    expect(canvas.style.height).toBe('844px');
    expect(sizes).toEqual(['390x844']);
    ro.disconnect();
  });

  it('shows a small portrait hint, not a wall', () => {
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    const hint = document.querySelector<HTMLElement>('.aw-mobile-hint');
    expect(hint?.hidden).toBe(true);
    phone.vv.set(390, 844);
    expect(hint?.hidden).toBe(false);
    expect(hint?.textContent).toContain(PORTRAIT_HINT);
    expect(getComputedStyle(hint as HTMLElement).pointerEvents).toBe('none');
    const dismiss = hint?.querySelector<HTMLButtonElement>('.aw-mobile-hint-dismiss');
    expect(dismiss).not.toBeNull();
    expect(getComputedStyle(dismiss as HTMLButtonElement).pointerEvents).toBe('auto');
    dismiss?.click();
    expect(hint?.hidden).toBe(true);
    expect(getComputedStyle(hint as HTMLElement).display).toBe('none');
  });

  it('auto-fades the portrait hint only after Start is dismissed and hides .aw-mobile-start in Clean View (#6551)', async () => {
    vi.useFakeTimers();
    try {
      const phone = fakePhone();
      shell = installMobileShell(document, {
        canvas,
        win: phone.win,
        report,
        portraitHintHideMs: 200,
      });
      const start = startButton() as HTMLButtonElement;
      const hint = document.querySelector<HTMLElement>('.aw-mobile-hint') as HTMLElement;
      phone.vv.set(390, 844);

      // Clean View hides .aw-mobile-start across html.aw-clean and body.aw-clean.
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(start).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(start).display).toBe('none');
      document.body.classList.remove('aw-clean');

      // While .aw-mobile-start is still visible, the portrait hint does not auto-hide.
      vi.advanceTimersByTime(1_000);
      expect(hint.hidden).toBe(false);

      // Dismissing Start begins the auto-fade timer and dispatches arcward:mobile-start-dismissed.
      let dismissedEvents = 0;
      const onDismissed = () => {
        dismissedEvents += 1;
      };
      document.addEventListener('arcward:mobile-start-dismissed', onDismissed);
      try {
        start.click();
        expect(dismissedEvents).toBe(1);
        vi.advanceTimersByTime(150);
        expect(hint.hidden).toBe(false);
        vi.advanceTimersByTime(300);
        expect(hint.hidden).toBe(true);
      } finally {
        document.removeEventListener('arcward:mobile-start-dismissed', onDismissed);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the portrait hint clear of the top-left fullscreen button, top-right Menu button, and .aw-phone-top (#1154)', async () => {
    fullscreen('refuse');
    const phone = fakePhone();
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui aw-phone';
    const menuBtn = document.createElement('button');
    menuBtn.className = 'aw-menu-btn';
    menuBtn.textContent = '≡ Menu';
    Object.assign(menuBtn.style, {
      position: 'fixed',
      top: '8px',
      right: '8px',
      width: '94px',
      height: '48px',
    });
    const phoneTop = document.createElement('div');
    phoneTop.className = 'aw-phone-top';
    Object.assign(phoneTop.style, {
      position: 'fixed',
      top: '68px',
      left: '16px',
      right: '16px',
      height: '40px',
    });
    uiRoot.append(menuBtn, phoneTop);
    document.body.append(uiRoot);
    try {
      shell = installMobileShell(document, { canvas, win: phone.win, report });
      startButton()?.click();
      await shell.start();
      phone.vv.set(390, 844);
      const hint = document.querySelector<HTMLElement>('.aw-mobile-hint');
      const full = document.querySelector<HTMLElement>('.aw-mobile-full');
      expect(hint?.hidden).toBe(false);
      expect(full?.hidden).toBe(false);
      const hintRect = (hint as HTMLElement).getBoundingClientRect();
      const fullRect = (full as HTMLElement).getBoundingClientRect();
      const menuRect = menuBtn.getBoundingClientRect();
      const topRect = phoneTop.getBoundingClientRect();
      const style = getComputedStyle(hint as HTMLElement);
      expect(style.whiteSpace).toBe('normal');
      expect(style.textAlign).toBe('center');
      // Strictly between .aw-mobile-full (top-left) and .aw-menu-btn (top-right), above .aw-phone-top.
      expect(hintRect.left).toBeGreaterThanOrEqual(fullRect.right);
      expect(hintRect.right).toBeLessThanOrEqual(menuRect.left);
      expect(hintRect.bottom).toBeLessThanOrEqual(topRect.top);
      expect(hintRect.height).toBeGreaterThan(0);
    } finally {
      uiRoot.remove();
    }
  });

  it('one tap asks for full screen, landscape, sound and a wake lock', async () => {
    const phone = fakePhone();
    const startAudio = vi.fn();
    shell = installMobileShell(document, { canvas, win: phone.win, report, startAudio });
    const button = startButton();
    expect(button?.textContent).toBe(START_LABEL);
    button?.click();
    expect(startButton()).toBeNull();
    const r = await shell.start();
    expect(r).toEqual({ fullscreen: 'ok', orientation: 'ok', wakeLock: 'ok', audio: 'ok' });
    expect(document.documentElement.requestFullscreen).toHaveBeenCalledOnce();
    expect(phone.orientation.lock).toHaveBeenCalledWith('landscape');
    expect(startAudio).toHaveBeenCalledOnce();
    expect(phone.wakeRequest).toHaveBeenCalledOnce();
    expect(events.filter(([n]) => n === 'mobile.refused')).toEqual([]);
  });

  for (const what of ['fullscreen', 'orientation', 'wakeLock'] as const) {
    it(`a refused ${what} leaves the game running and logs one event`, async () => {
      if (what === 'fullscreen') fullscreen('refuse');
      const phone = fakePhone({
        lock: what === 'orientation' ? 'refuse' : 'ok',
        wake: what === 'wakeLock' ? 'refuse' : 'ok',
      });
      shell = installMobileShell(document, { canvas, win: phone.win, report });
      startButton()?.click();
      const r = await shell.start();
      expect(r[what]).toBe('refused');
      const refused = events.filter(([n]) => n === 'mobile.refused');
      expect(refused).toEqual([['mobile.refused', { feature: what, result: 'refused' }]]);
      // Nothing is left in the way of play.
      expect(startButton()).toBeNull();
      expect(canvas.isConnected).toBe(true);
      if (what === 'fullscreen') {
        // No lock without full screen; that is not a second refusal.
        expect(r.orientation).toBe('skipped');
      }
    });
  }

  it('takes the wake lock again when the page comes back', async () => {
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    await shell.start();
    expect(phone.wakeRequest).toHaveBeenCalledTimes(1);
    // The browser drops the lock when the page is hidden.
    (phone.sentinels[0] as FakeSentinel).released = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(phone.wakeRequest).toHaveBeenCalledTimes(2);
  });

  it('offers full screen again after a refusal, without a reload', async () => {
    fullscreen('refuse');
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    startButton()?.click();
    await shell.start();
    const full = document.querySelector<HTMLButtonElement>('.aw-mobile-full');
    expect(full?.hidden).toBe(false);
  });

  it('holds one wake lock however often start runs, and lets go of a late one', async () => {
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    await Promise.all([shell.start(), shell.start()]);
    await shell.start();
    expect(phone.wakeRequest).toHaveBeenCalledTimes(1);
    shell.dispose();
    expect(phone.sentinels[0]?.released).toBe(true);

    // A request still in flight at dispose is released when it arrives.
    let resolve: (s: FakeSentinel) => void = () => {};
    const late = new FakeSentinel();
    phone.wakeRequest.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    const started = shell.start();
    shell.dispose();
    shell = undefined;
    resolve(late);
    expect((await started).wakeLock).toBe('skipped');
    expect(late.released).toBe(true);
  });

  it('puts the page back as it was on dispose', () => {
    const before = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content;
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    shell.dispose();
    shell = undefined;
    expect(document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content).toBe(before);
    expect(document.getElementById('aw-mobile-shell')).toBeNull();
    expect(startButton()).toBeNull();
    expect(canvas.style.width).toBe('100vw');
    expect(getComputedStyle(canvas).touchAction).toBe('auto');
  });

  it('ignores non-finite viewport dimensions and sanitises non-finite offsets (#613)', () => {
    const phone = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone.win, report });
    expect(canvas.style.width).toBe('844px');
    expect(canvas.style.height).toBe('390px');
    phone.vv.set(Number.NaN, Number.POSITIVE_INFINITY);
    expect(canvas.style.width).toBe('844px');
    expect(canvas.style.height).toBe('390px');
    phone.vv.offsetLeft = Number.NaN;
    phone.vv.offsetTop = Number.POSITIVE_INFINITY;
    phone.vv.set(700, 350);
    expect(canvas.style.left).toBe('0px');
    expect(canvas.style.top).toBe('0px');
    expect(canvas.style.width).toBe('700px');
    expect(canvas.style.height).toBe('350px');
  });

  it('awaits async startAudio rejections and reports consistent audio status (#613)', async () => {
    const phone = fakePhone();
    const startAudio = vi.fn(() => Promise.reject(new Error('audio blocked')));
    shell = installMobileShell(document, { canvas, win: phone.win, report, startAudio });
    const r = await shell.start();
    expect(r.audio).toBe('refused');
    expect(events.filter(([n]) => n === 'mobile.refused')).toEqual([
      ['mobile.refused', { feature: 'audio', result: 'refused' }],
    ]);
    expect(events.find(([n]) => n === 'mobile.started')?.[1]).toMatchObject({ audio: 'refused' });
  });

  it('guards start() and visibilitychange re-acquire against dispose() races (#613)', async () => {
    // Calling start() after dispose() does nothing and emits no events.
    const phone1 = fakePhone();
    const startAudio = vi.fn();
    const afterDispose = installMobileShell(document, {
      canvas,
      win: phone1.win,
      report,
      startAudio,
    });
    afterDispose.dispose();
    events = [];
    const skipped = await afterDispose.start();
    expect(skipped).toEqual({
      fullscreen: 'skipped',
      orientation: 'skipped',
      wakeLock: 'skipped',
      audio: 'skipped',
    });
    expect(startAudio).not.toHaveBeenCalled();
    expect(phone1.orientation.lock).not.toHaveBeenCalled();
    expect(phone1.wakeRequest).not.toHaveBeenCalled();
    expect(events).toEqual([]);

    // Disposing while requestFullscreen is in flight skips orientation.lock and telemetry.
    let resolveFs: () => void = () => {};
    document.documentElement.requestFullscreen = vi.fn(
      () => new Promise<void>((r) => (resolveFs = r)),
    );
    const phone2 = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone2.win, report });
    events = [];
    const inflight = shell.start();
    shell.dispose();
    shell = undefined;
    resolveFs();
    const midResult = await inflight;
    expect(midResult.orientation).toBe('skipped');
    expect(phone2.orientation.lock).not.toHaveBeenCalled();
    expect(events).toEqual([]);

    // Disposing while visibilitychange wakeLock re-acquire is in flight suppresses mobile.refused.
    fullscreen('ok');
    let resolveReacquire: (s: FakeSentinel) => void = () => {};
    const phone3 = fakePhone();
    shell = installMobileShell(document, { canvas, win: phone3.win, report });
    await shell.start();
    (phone3.sentinels[0] as FakeSentinel).released = true;
    const lateSentinel = new FakeSentinel();
    phone3.wakeRequest.mockImplementationOnce(() => new Promise((r) => (resolveReacquire = r)));
    events = [];
    document.dispatchEvent(new Event('visibilitychange'));
    shell.dispose();
    shell = undefined;
    resolveReacquire(lateSentinel);
    await Promise.resolve();
    await Promise.resolve();
    expect(lateSentinel.released).toBe(true);
    expect(events).toEqual([]);
  });

  it('survives sync throws/non-thenables in fullscreen/orientation/wakeLock, nullish matchMedia, ref-counted CSS & throwing dispose (#2064)', async () => {
    // 1. isCoarsePointer nullish / null-return / throwing matchMedia
    expect(isCoarsePointer(null)).toBe(false);
    expect(isCoarsePointer({ matchMedia: () => null as unknown as { matches: boolean } })).toBe(
      false,
    );
    expect(
      isCoarsePointer({
        matchMedia: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe(false);

    // 2. Sync throws in requestFullscreen / orientation.lock / wakeLock.request + throwing report
    const phone = fakePhone();
    const syncThrowFs = vi
      .spyOn(document.documentElement, 'requestFullscreen')
      .mockImplementation(() => {
        throw new Error('sync fs error');
      });
    phone.wakeRequest.mockImplementationOnce(() => {
      throw new Error('sync wake error');
    });
    const badShell = installMobileShell(document, {
      canvas,
      win: phone.win,
      report: () => {
        throw new Error('telemetry failure');
      },
    });
    const res1 = await badShell.start();
    expect(res1.fullscreen).toBe('refused');
    expect(res1.wakeLock).toBe('refused');

    // Sync throw in orientation.lock must NOT permanently wedge starting
    syncThrowFs.mockImplementationOnce(() => Promise.resolve());
    phone.orientation.lock.mockImplementationOnce(() => {
      throw new Error('sync orientation error');
    });
    const res2 = await badShell.start();
    expect(res2.fullscreen).toBe('ok');
    expect(res2.orientation).toBe('refused');

    // 3. Ref-counted #aw-mobile-shell style: second shell survives disposal of first
    const secondCanvas = document.createElement('canvas');
    document.body.append(secondCanvas);
    const secondShell = installMobileShell(document, { canvas: secondCanvas, win: phone.win });
    expect(document.querySelectorAll('#aw-mobile-shell')).toHaveLength(1);
    badShell.dispose();
    expect(document.getElementById('aw-mobile-shell')).not.toBeNull();
    secondShell.dispose();
    expect(document.getElementById('aw-mobile-shell')).toBeNull();
    secondCanvas.remove();
    syncThrowFs.mockRestore();
  });
});

describe('mobile-shell flag', () => {
  it('is on for coarse pointers or when forced, off with no-mobile-shell', () => {
    const coarse = { matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }) };
    const fine = { matchMedia: () => ({ matches: false }) };
    expect(wantsMobileShell('', coarse)).toBe(true);
    expect(wantsMobileShell('', fine)).toBe(false);
    expect(wantsMobileShell('?flags=mobile-shell', fine)).toBe(true);
    expect(wantsMobileShell('?flags=no-mobile-shell', coarse)).toBe(false);
  });

  it('leaves a desktop (fine pointer) page untouched', () => {
    // Headless Chromium has a fine primary pointer, like a desktop.
    expect(matchMedia('(pointer: coarse)').matches).toBe(false);
    const message = document.createElement('div');
    const opts = {
      canvas,
      message,
      location: { pathname: '/r/test', search: '', hash: '' },
    };
    mobileFlag.configure?.(opts);
    expect(document.getElementById('aw-mobile-shell')).toBeNull();
    expect(startButton()).toBeNull();
    expect(canvas.style.width).toBe('100vw');
  });

  it('skips install when WebGPU is unavailable and returns configure cleanup (#613)', () => {
    const message = document.createElement('div');
    const noGpuOff = mobileFlag.configure?.({
      canvas,
      message,
      hasWebGPU: false,
      location: { pathname: '/r/test', search: '?flags=mobile-shell', hash: '' },
    });
    expect(noGpuOff).toBeUndefined();
    expect(document.getElementById('aw-mobile-shell')).toBeNull();
    expect(startButton()).toBeNull();

    const off = mobileFlag.configure?.({
      canvas,
      message,
      hasWebGPU: true,
      location: { pathname: '/r/test', search: '?flags=mobile-shell', hash: '' },
    });
    expect(typeof off).toBe('function');
    expect(document.getElementById('aw-mobile-shell')).not.toBeNull();
    off?.();
    expect(document.getElementById('aw-mobile-shell')).toBeNull();
    expect(startButton()).toBeNull();
  });

  it('?flags=mobile-shell forces it on a desktop', () => {
    const message = document.createElement('div');
    mobileFlag.configure?.({
      canvas,
      message,
      location: { pathname: '/r/test', search: '?flags=mobile-shell', hash: '' },
    });
    expect(document.getElementById('aw-mobile-shell')).not.toBeNull();
    expect(startButton()).not.toBeNull();
    // apply hands back the off switch.
    const off = mobileFlag.apply?.({} as never);
    off?.();
    expect(document.getElementById('aw-mobile-shell')).toBeNull();
  });

  it('resumes an existing suspended shared AudioContext on Start without creating one eagerly or blocking (#6551)', () => {
    const resume = vi.fn(() => new Promise<void>(() => {}));
    const fakeCtx = {
      state: 'suspended',
      resume,
      close: vi.fn(async () => {}),
    } as unknown as AudioContext;
    const release = adoptSharedAudioGestureContext(fakeCtx);
    const off = mobileFlag.configure?.({
      canvas,
      message: document.createElement('div'),
      hasWebGPU: true,
      location: { pathname: '/r/test', search: '?flags=mobile-shell', hash: '' },
    });
    try {
      // Non-bubbling click isolates mobile-shell's own startAudio callback from the window gesture hub.
      startButton()?.dispatchEvent(new MouseEvent('click', { bubbles: false }));
      expect(resume).toHaveBeenCalledOnce();
    } finally {
      off?.();
      release?.();
    }
  });
});
