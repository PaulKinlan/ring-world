import type { WorldAddress } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { buildRing } from '../world.ts';
import { attachPostcardCapture } from './boot.ts';
import { mountPostcardOverlay, type PostcardOverlayHandle } from './overlay.ts';
import { readPostcardPngMetadata } from './png-meta.ts';

const ADDRESS: WorldAddress = {
  ring: 'amber-hollow',
  sector: 'basne-gen',
  x: 120,
  y: 340,
  t: 0.5097222,
  look: [180, 8],
  overrides: {},
  flags: ['postcard'],
};

function makePaintedCanvas(width: number, height: number, fill: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('missing 2d context');
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

async function readBottomCenterLuma(blob: Blob): Promise<number> {
  const bitmap = await createImageBitmap(blob);
  const probe = document.createElement('canvas');
  probe.width = bitmap.width;
  probe.height = bitmap.height;
  const ctx = probe.getContext('2d');
  if (!ctx) throw new Error('missing 2d context');
  ctx.drawImage(bitmap, 0, 0);
  const px = ctx.getImageData(Math.floor(bitmap.width / 2), bitmap.height - 6, 1, 1).data;
  bitmap.close();
  probe.width = 0;
  probe.height = 0;
  return 0.2126 * (px[0] ?? 0) + 0.7152 * (px[1] ?? 0) + 0.0722 * (px[2] ?? 0);
}

describe('postcard overlay (#251)', () => {
  const handles: PostcardOverlayHandle[] = [];
  const elements: HTMLElement[] = [];

  afterEach(() => {
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    while (handles.length > 0) handles.pop()?.dispose();
    while (elements.length > 0) elements.pop()?.remove();
  });

  it('captures captioned and clean 1x/2x PNGs and copies the share URL', async () => {
    const source = makePaintedCanvas(320, 180, '#d8e6f8');
    document.body.append(source);
    elements.push(source);

    const downloads: Array<{ filename: string; blob: Blob }> = [];
    const copied: string[] = [];
    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({
        address: ADDRESS,
        ringClass: 'great',
        dayFraction: (12 * 60 + 14) / (24 * 60),
        origin: 'https://arcward.app',
      }),
      provider: async () => {
        const bitmap = await createImageBitmap(source);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          via: 'provider',
          release: () => bitmap.close(),
        };
      },
      copyText: async (text) => {
        copied.push(text);
      },
      downloadBlob: (blob, filename) => {
        downloads.push({ blob, filename });
      },
    });
    handles.push(handle);

    const captioned = await handle.capture();
    expect(captioned).not.toBeNull();
    expect(captioned?.filename).toBe('arcward-amber-hollow-12-14.png');
    expect(captioned?.width).toBe(320);
    expect(captioned?.height).toBe(180);
    expect(captioned?.blob.type).toBe('image/png');
    expect(captioned?.clipboardCopied).toBe(true);
    expect(copied[0]).toMatch(/^https:\/\/arcward\.app\/r\/amber-hollow\/basne-gen/);
    expect(downloads).toHaveLength(1);
    const captionedBottomLuma = captioned ? await readBottomCenterLuma(captioned.blob) : 255;

    // Open popover, disable caption stamp, enable 2x export scaling.
    const pill = handle.element.querySelector<HTMLButtonElement>('.aw-postcard-pill');
    pill?.click();
    const boxes = handle.element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const captionBox = boxes.item(0);
    const scaleBox = boxes.item(1);
    captionBox.checked = false;
    captionBox.dispatchEvent(new Event('change'));
    scaleBox.checked = true;

    const clean2x = await handle.capture();
    expect(clean2x?.width).toBe(640);
    expect(clean2x?.height).toBe(360);
    const cleanBottomLuma = clean2x ? await readBottomCenterLuma(clean2x.blob) : 0;
    // The dark caption scrim visibly lowers luminance near the bottom edge when enabled.
    expect(captionedBottomLuma).toBeLessThan(cleanBottomLuma - 80);

    // Both captioned and clean uncaptioned PNGs embed Arcward-URL & Source tEXt chunks (#175).
    const captionedMeta = captioned
      ? readPostcardPngMetadata(new Uint8Array(await captioned.blob.arrayBuffer()))
      : null;
    expect(captionedMeta?.url).toBe(captioned?.url);
    expect(captionedMeta?.source).toBe(captioned?.url);
    expect(captionedMeta?.software).toBe('Arcward');
    expect(captionedMeta?.title).toBe('amber-hollow');
    expect(captionedMeta?.description).toBe('Great Ring · basne-gen · 12:14');

    const cleanMeta = clean2x
      ? readPostcardPngMetadata(new Uint8Array(await clean2x.blob.arrayBuffer()))
      : null;
    expect(cleanMeta?.url).toBe(clean2x?.url);
    expect(cleanMeta?.source).toBe(clean2x?.url);
    expect(cleanMeta?.software).toBe('Arcward');
    expect(cleanMeta?.title).toBeUndefined();
    expect(cleanMeta?.description).toBe('Great Ring · basne-gen · 12:14');
  });

  it('reveals fallback link box when clipboard refuses and suppresses P inside text inputs', async () => {
    const source = makePaintedCanvas(160, 90, '#446688');
    const textInput = document.createElement('input');
    textInput.type = 'text';
    document.body.append(source, textInput);
    elements.push(source, textInput);

    let captures = 0;
    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
      provider: async () => {
        captures += 1;
        const bitmap = await createImageBitmap(source);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          via: 'provider',
          release: () => bitmap.close(),
        };
      },
      copyText: async () => {
        throw new Error('clipboard denied');
      },
      downloadBlob: () => {},
    });
    handles.push(handle);

    textInput.focus();
    textInput.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(captures).toBe(0);

    // Open modal <dialog open> also blocks KeyP (#175).
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    elements.push(dlg);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(captures).toBe(0);
    dlg.remove();

    const res = await handle.capture();
    expect(captures).toBe(1);
    expect(res?.clipboardCopied).toBe(false);
    const fallback = handle.element.querySelector<HTMLInputElement>('.aw-postcard-link');
    expect(fallback?.hidden).toBe(false);
    expect(fallback?.value).toMatch(/^https:\/\/arcward\.app\/r\/amber-hollow/);

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    const popover = handle.element.querySelector<HTMLElement>('.aw-postcard-popover');
    expect(popover?.hidden).toBe(true);
  });

  it('hides chrome whenever #arcward-ui enters clean view (.aw-clean)', async () => {
    const source = makePaintedCanvas(120, 80, '#223344');
    const uiMount = document.createElement('div');
    uiMount.id = 'arcward-ui';
    const uiInner = document.createElement('div');
    uiInner.className = 'aw-ui';
    uiMount.append(uiInner);
    document.body.append(source, uiMount);
    elements.push(source, uiMount);

    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
    });
    handles.push(handle);

    expect(handle.element.hidden).toBe(false);
    uiInner.classList.add('aw-clean');
    await Promise.resolve();
    expect(handle.element.hidden).toBe(true);
    uiInner.classList.remove('aw-clean');
    await Promise.resolve();
    expect(handle.element.hidden).toBe(false);
  });

  it('draws nativeScale: 2 provider output 1:1 without double-scaling to 4x', async () => {
    const base = makePaintedCanvas(160, 90, '#224466');
    const hiRes = makePaintedCanvas(320, 180, '#88aacc');
    document.body.append(base);
    elements.push(base);

    const seenScales: Array<number | undefined> = [];
    const handle = mountPostcardOverlay({
      canvas: base,
      nativeScaleCapture: true,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
      provider: async (req) => {
        seenScales.push(req?.scale);
        const bitmap = await createImageBitmap(req?.scale === 2 ? hiRes : base);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          via: 'provider',
          nativeScale: req?.scale === 2 ? 2 : 1,
          release: () => bitmap.close(),
        };
      },
      copyText: async () => {},
      downloadBlob: () => {},
    });
    handles.push(handle);

    const boxes = handle.element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    boxes.item(1).checked = true;
    const res = await handle.capture();
    expect(seenScales).toEqual([2]);
    expect(res?.width).toBe(320);
    expect(res?.height).toBe(180);
  });

  it('does not leak toast object URLs or reopen UI when disposed while clipboard copy is pending', async () => {
    const source = makePaintedCanvas(160, 90, '#336699');
    let resolveCopy!: () => void;
    const copyPending = new Promise<void>((resolve) => {
      resolveCopy = resolve;
    });
    const downloads: Blob[] = [];
    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
      provider: async () => {
        const bitmap = await createImageBitmap(source);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          via: 'provider',
          release: () => bitmap.close(),
        };
      },
      downloadBlob: (blob) => downloads.push(blob),
      copyText: () => copyPending,
    });
    handles.push(handle);

    const capturePromise = handle.capture();
    // Wait until download ran and capture is parked awaiting copyText.
    while (downloads.length === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const toast = handle.element.querySelector('.aw-postcard-toast') as HTMLElement;
    const thumb = handle.element.querySelector('.aw-postcard-thumb') as HTMLImageElement;
    handle.dispose();
    resolveCopy();
    const res = await capturePromise;

    expect(res).toBeNull();
    expect(toast.hidden).toBe(true);
    expect(thumb.getAttribute('src')).toBeNull();
  });

  it('reads app.spec dynamically in attachPostcardCapture after a ring switch', () => {
    const canvas = makePaintedCanvas(160, 90, '#224466');
    canvas.id = 'game';
    document.body.append(canvas);
    elements.push(canvas);

    const first = buildRing('amber-hollow', { ringClass: 'great' }).spec;
    const second = buildRing('bishop-vista', { ringClass: 'bishop' }).spec;
    const fakeApp = {
      spec: first,
      address: { ...ADDRESS, ring: 'amber-hollow' },
      sim: undefined,
      exitPointerLock() {},
      readLiveView: () => null,
    } as unknown as App;

    const detach = attachPostcardCapture(fakeApp);
    try {
      const host = document.querySelector('[data-aw-postcard="true"]') as HTMLElement;
      const pill = host.querySelector('.aw-postcard-pill') as HTMLButtonElement;
      const preview = host.querySelector('.aw-postcard-preview-line') as HTMLElement;
      pill.click();
      expect(preview.textContent).toContain('Great Ring');

      // Switch active ring on app and re-open popover: caption must reflect the new spec.
      pill.click();
      (fakeApp as { spec: typeof second }).spec = second;
      (fakeApp as { address: WorldAddress }).address = { ...ADDRESS, ring: 'bishop-vista' };
      pill.click();
      expect(preview.textContent).toContain('Bishop Ring');
      expect(preview.textContent).toContain('bishop-vista');
    } finally {
      detach();
    }
  });

  it('ignores KeyP while a modal dialog is open (#836)', async () => {
    const source = makePaintedCanvas(160, 90, '#224466');
    const dialog = document.createElement('dialog');
    document.body.append(source, dialog);
    elements.push(source, dialog);

    let captures = 0;
    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
      provider: async () => {
        captures++;
        const bitmap = await createImageBitmap(source);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          via: 'provider',
          release: () => bitmap.close(),
        };
      },
      copyText: async () => {},
      downloadBlob: () => {},
    });
    handles.push(handle);

    dialog.showModal();
    try {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
      expect(captures).toBe(0);
    } finally {
      dialog.close();
    }
  });

  it('aligns the Postcard pill to the left of a wide Share | Saved pill without overlap (#936)', async () => {
    await page.viewport(1280, 720);
    const uiWrap = document.createElement('div');
    uiWrap.id = 'arcward-ui';
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const sharePanel = document.createElement('section');
    sharePanel.className = 'aw-panel aw-p-share';
    sharePanel.style.position = 'fixed';
    sharePanel.style.top = '12px';
    sharePanel.style.right = '12px';
    sharePanel.style.width = '180px';
    sharePanel.style.height = '34px';
    sharePanel.textContent = 'Share | Saved';
    uiRoot.append(sharePanel);
    uiWrap.append(uiRoot);
    document.body.append(uiWrap);
    elements.push(uiWrap);

    const source = makePaintedCanvas(320, 180, '#223344');
    document.body.append(source);
    elements.push(source);

    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({
        address: ADDRESS,
        ringClass: 'great',
        dayFraction: 0.5,
        origin: 'https://arcward.app',
      }),
    });
    handles.push(handle);

    const shareRect = sharePanel.getBoundingClientRect();
    const pillRect = handle.element
      .querySelector<HTMLElement>('.aw-postcard-pill')
      ?.getBoundingClientRect();
    expect(pillRect).toBeTruthy();
    expect(pillRect?.right ?? 9999).toBeLessThanOrEqual(shareRect.left - 4);
  });

  it('guards Escape against open modal dialogs and respects defaultPrevented on Escape and KeyP (#985)', async () => {
    const source = makePaintedCanvas(160, 90, '#224466');
    const dialog = document.createElement('dialog');
    const dialogBtn = document.createElement('button');
    dialogBtn.textContent = 'Keep focus';
    dialog.append(dialogBtn);
    document.body.append(source, dialog);
    elements.push(source, dialog);

    let captures = 0;
    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
      provider: async () => {
        captures++;
        const bitmap = await createImageBitmap(source);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          via: 'provider',
          release: () => bitmap.close(),
        };
      },
      copyText: async () => {},
      downloadBlob: () => {},
    });
    handles.push(handle);

    const pill = handle.element.querySelector('.aw-postcard-pill') as HTMLButtonElement;
    const popover = handle.element.querySelector('.aw-postcard-popover') as HTMLElement;
    pill.click();
    expect(popover.hidden).toBe(false);

    // 1. Open modal dialog: Escape must not close popover, preventDefault, or steal focus to pill.
    dialog.showModal();
    dialogBtn.focus();
    try {
      const escInModal = new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        cancelable: true,
        bubbles: true,
      });
      dialog.dispatchEvent(escInModal);
      expect(escInModal.defaultPrevented).toBe(false);
      expect(popover.hidden).toBe(false);
      expect(document.activeElement).toBe(dialogBtn);
    } finally {
      dialog.close();
    }

    // 2. defaultPrevented Escape must not close the popover.
    const preventedEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    preventedEsc.preventDefault();
    document.dispatchEvent(preventedEsc);
    expect(popover.hidden).toBe(false);

    // 3. defaultPrevented KeyP must not trigger a capture.
    const preventedP = new KeyboardEvent('keydown', {
      key: 'p',
      code: 'KeyP',
      cancelable: true,
      bubbles: true,
    });
    preventedP.preventDefault();
    document.dispatchEvent(preventedP);
    await new Promise((r) => setTimeout(r, 0));
    expect(captures).toBe(0);

    // 4. Normal Escape with no modal dialog closes the popover and restores focus to pill.
    const normalEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    document.dispatchEvent(normalEsc);
    expect(normalEsc.defaultPrevented).toBe(true);
    expect(popover.hidden).toBe(true);
    expect(document.activeElement).toBe(pill);
  });

  it('clears stale lastView on ring switch and ref-counts the shared postcard stylesheet (#1995)', async () => {
    const canvas = makePaintedCanvas(160, 90, '#224466');
    canvas.id = 'game';
    document.body.append(canvas);
    elements.push(canvas);

    const first = buildRing('amber-hollow', { ringClass: 'great' }).spec;
    const second = buildRing('bishop-vista', { ringClass: 'bishop' }).spec;
    const viewListeners = new Set<
      (m: {
        pos: { ts0: number; s: number; u: number; h: number };
        look: [number, number];
        timeS: number;
      }) => void
    >();
    const ringListeners = new Set<() => void>();

    const fakeApp = {
      spec: first,
      address: { ...ADDRESS, ring: 'amber-hollow', t: 0.25 },
      sim: {
        on(type: string, fn: (m: never) => void) {
          if (type === 'view') viewListeners.add(fn as never);
          return () => {
            viewListeners.delete(fn as never);
          };
        },
      },
      onRingChange(fn: () => void) {
        ringListeners.add(fn);
        return () => {
          ringListeners.delete(fn);
        };
      },
      exitPointerLock() {},
      readLiveView: () => null,
    } as unknown as App;

    const detachA = attachPostcardCapture(fakeApp);
    const secondHandle = mountPostcardOverlay({
      canvas,
      readCaptionInput: () => ({ address: ADDRESS, origin: 'https://arcward.app' }),
    });
    handles.push(secondHandle);
    try {
      // Emit a view at noon on ring A, then switch to ring B (whose address time is 0.25 = 06:00).
      for (const fn of viewListeners) {
        fn({
          pos: { ts0: 100, s: 10, u: 0, h: 40 },
          look: [0, 0],
          timeS: 43_200,
        });
      }
      (fakeApp as { spec: typeof second }).spec = second;
      (fakeApp as { address: WorldAddress }).address = {
        ring: 'bishop-vista',
        t: 0.25,
        overrides: {},
        flags: ['postcard'],
      };
      for (const fn of ringListeners) fn();

      const host = document.querySelector('[data-aw-postcard="true"]') as HTMLElement;
      const pill = host.querySelector('.aw-postcard-pill') as HTMLButtonElement;
      const preview = host.querySelector('.aw-postcard-preview-line') as HTMLElement;
      pill.click();
      // Stale lastView from ring A must be cleared so caption uses ring B's address (06:00, no stale amber-hollow sector).
      expect(preview.textContent).toContain('bishop-vista');
      expect(preview.textContent).toContain('06:00');
      expect(preview.textContent).not.toContain('basne-gen');
    } finally {
      detachA();
    }
    // Style element must remain mounted while secondHandle is still active!
    expect(document.getElementById('aw-postcard-style')).not.toBeNull();
    secondHandle.dispose();
    handles.pop();
    expect(document.getElementById('aw-postcard-style')).toBeNull();
  });

  it('clears all 4 live .aw-top-right panels (Share, Help, Options, Tool Dock), Compass, captions & toasts at 1440×900 and 390×844 mobile, and respects body.aw-clean + aria-modal Escape guards', async () => {
    const rectsOverlap = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

    await page.viewport(1440, 900);
    const uiWrap = document.createElement('div');
    uiWrap.id = 'arcward-ui';
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';

    const sharePanel = document.createElement('section');
    sharePanel.className = 'aw-panel aw-p-share';
    sharePanel.setAttribute('data-panel', 'share');
    sharePanel.style.cssText = 'position:fixed;top:12px;right:12px;width:360px;height:38px;';
    sharePanel.textContent = 'Share | Photo | Live | Saved';

    const helpPanel = document.createElement('section');
    helpPanel.className = 'aw-panel aw-p-help';
    helpPanel.setAttribute('data-panel', 'help');
    helpPanel.style.cssText = 'position:fixed;top:58px;right:12px;width:96px;height:38px;';
    helpPanel.textContent = '? Help';

    const optionsPanel = document.createElement('section');
    optionsPanel.className = 'aw-panel aw-p-options';
    optionsPanel.setAttribute('data-panel', 'options');
    optionsPanel.style.cssText = 'position:fixed;top:104px;right:12px;width:118px;height:38px;';
    optionsPanel.textContent = '⚙ Options';

    const toolDockPanel = document.createElement('section');
    toolDockPanel.className = 'aw-panel aw-p-tool-dock';
    toolDockPanel.setAttribute('data-panel', 'tool-dock');
    toolDockPanel.style.cssText = 'position:fixed;top:150px;right:12px;width:220px;height:40px;';
    toolDockPanel.textContent = 'Tools · Dig | Draw | Build';

    const compassPanel = document.createElement('section');
    compassPanel.className = 'aw-panel aw-p-compass';
    compassPanel.setAttribute('data-panel', 'compass');
    compassPanel.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:320px;height:36px;';
    compassPanel.textContent = 'N 0° · Spinward';

    const captionsPanel = document.createElement('section');
    captionsPanel.className = 'aw-p-audio-captions';
    captionsPanel.style.cssText =
      'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);width:320px;height:64px;';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capPill.textContent = '[Surf] Coastal surf';
    captionsPanel.append(capPill);

    const toastEl = document.createElement('div');
    toastEl.className = 'aw-toast aw-show';
    toastEl.style.cssText =
      'position:fixed;bottom:152px;left:50%;transform:translateX(-50%);width:220px;height:34px;';
    toastEl.textContent = 'Saved viewpoint';

    uiRoot.append(
      sharePanel,
      helpPanel,
      optionsPanel,
      toolDockPanel,
      compassPanel,
      captionsPanel,
      toastEl,
    );
    uiWrap.append(uiRoot);
    const source = makePaintedCanvas(320, 180, '#223344');
    document.body.append(uiWrap, source);
    elements.push(uiWrap, source);

    const handle = mountPostcardOverlay({
      canvas: source,
      readCaptionInput: () => ({
        address: ADDRESS,
        ringClass: 'orbital',
        generator: 'bioluminescent-fjords-v1',
        optionBStrip: 'Land Strip 1/3',
        dayFraction: 0.5,
        origin: 'https://arcward.app',
      }),
    });
    handles.push(handle);

    const pill = handle.element.querySelector<HTMLButtonElement>(
      '.aw-postcard-pill',
    ) as HTMLButtonElement;
    const popover = handle.element.querySelector<HTMLElement>(
      '.aw-postcard-popover',
    ) as HTMLElement;
    pill.click();
    expect(popover.hidden).toBe(false);
    expect(handle.element.querySelector('.aw-postcard-preview-line')?.textContent).toContain(
      'Bioluminescent Fjords',
    );

    // Wide Share + all 4 live `.aw-top-right` panels: drops cleanly to top: 204px with 0 px overlap.
    expect(window.getComputedStyle(handle.element).top).toBe('204px');
    const pillRect1440 = pill.getBoundingClientRect();
    const popRect1440 = popover.getBoundingClientRect();
    for (const panel of [sharePanel, helpPanel, optionsPanel, toolDockPanel, compassPanel]) {
      expect(rectsOverlap(pillRect1440, panel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(popRect1440, panel.getBoundingClientRect())).toBe(false);
    }
    expect(rectsOverlap(popRect1440, captionsPanel.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(popRect1440, toastEl.getBoundingClientRect())).toBe(false);

    // Co-mounted `.aw-ac-host` yields further to 248px; hiding `.aw-top-right` panels steps down 204 -> 156 -> 108 -> 60px.
    const acHost = document.createElement('div');
    acHost.className = 'aw-ac-host';
    document.body.append(acHost);
    elements.push(acHost);
    expect(window.getComputedStyle(handle.element).top).toBe('248px');
    acHost.remove();
    toolDockPanel.hidden = true;
    expect(window.getComputedStyle(handle.element).top).toBe('156px');
    optionsPanel.hidden = true;
    expect(window.getComputedStyle(handle.element).top).toBe('108px');
    helpPanel.hidden = true;
    expect(window.getComputedStyle(handle.element).top).toBe('60px');
    helpPanel.hidden = false;
    optionsPanel.hidden = false;
    toolDockPanel.hidden = false;

    // Compact Share (180px) + wider Tool Dock (260px): syncPosition places pill & open popover clear of the widest panel and Compass.
    sharePanel.style.width = '180px';
    toolDockPanel.style.width = '260px';
    window.dispatchEvent(new Event('resize'));
    const besidePillRect = pill.getBoundingClientRect();
    const besidePopRect = popover.getBoundingClientRect();
    for (const panel of [sharePanel, helpPanel, optionsPanel, toolDockPanel, compassPanel]) {
      expect(rectsOverlap(besidePillRect, panel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(besidePopRect, panel.getBoundingClientRect())).toBe(false);
    }
    sharePanel.style.width = '360px';
    toolDockPanel.style.width = '220px';

    // Mobile 390×844: pill & open full-width popover (`width > 340px`) stay strictly on-screen at
    // top: 204px with 0 px overlap vs all 4 live `.aw-top-right` panels + captions + toast!
    await page.viewport(390, 844);
    window.dispatchEvent(new Event('resize'));
    expect(window.getComputedStyle(handle.element).top).toBe('204px');
    const pillRect390 = pill.getBoundingClientRect();
    const popRect390 = popover.getBoundingClientRect();
    expect(pillRect390.left).toBeGreaterThanOrEqual(0);
    expect(pillRect390.right).toBeLessThanOrEqual(390.5);
    expect(popRect390.left).toBeGreaterThanOrEqual(0);
    expect(popRect390.right).toBeLessThanOrEqual(390.5);
    expect(popRect390.width).toBeGreaterThan(340);
    expect(popRect390.bottom).toBeLessThanOrEqual(844.5);
    for (const panel of [sharePanel, helpPanel, optionsPanel, toolDockPanel]) {
      expect(rectsOverlap(pillRect390, panel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(popRect390, panel.getBoundingClientRect())).toBe(false);
    }
    expect(rectsOverlap(popRect390, captionsPanel.getBoundingClientRect())).toBe(false);
    expect(rectsOverlap(popRect390, toastEl.getBoundingClientRect())).toBe(false);

    toolDockPanel.hidden = true;
    optionsPanel.hidden = true;
    helpPanel.hidden = true;
    expect(window.getComputedStyle(handle.element).top).toBe('60px');
    helpPanel.hidden = false;
    optionsPanel.hidden = false;
    toolDockPanel.hidden = false;
    await page.viewport(1440, 900);

    // body.aw-clean hides host cleanly via 4-selector Clean View CSS
    document.body.classList.add('aw-clean');
    expect(window.getComputedStyle(handle.element).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Foreign [aria-modal="true"] blocks Escape from closing popover
    const ariaModal = document.createElement('div');
    ariaModal.setAttribute('aria-modal', 'true');
    document.body.append(ariaModal);
    elements.push(ariaModal);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(popover.hidden).toBe(false);
    ariaModal.remove();

    // Modified Escape (Ctrl+Escape) does not close popover; clean Escape does
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Escape', ctrlKey: true, bubbles: true }),
    );
    expect(popover.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(popover.hidden).toBe(true);
  });
});
