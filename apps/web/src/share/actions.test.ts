import type { WorldAddress } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  activateAndShareLiveLocation,
  buildLiveLocationLink,
  captureAndShareScreenshot,
} from './actions.ts';
import { createShareActionsUiApi } from './api.ts';

function makeAddress(overrides: Partial<WorldAddress> = {}): WorldAddress {
  return {
    ring: 'amber-hollow',
    sector: 'kalo',
    x: 1.5,
    y: -2,
    t: 0.38,
    look: [90, 5],
    overrides: {},
    flags: [],
    ...overrides,
  };
}

function makeFakeApp(address: WorldAddress): App {
  return {
    address,
    spec: undefined,
    readCurrentView: () => null,
  } as unknown as App;
}

describe('bare-/ Share Screenshot & Live Location actions (#5323 Items #1 & #2)', () => {
  it('builds canonical /w/<ring>/... join URL preserving exact sector, coords, look, time & live flags', () => {
    const addr = makeAddress({ flags: ['hud'] });
    const built = buildLiveLocationLink('https://arcward.app', addr);
    expect(built.path).toBe(
      '/w/amber-hollow/kalo/1.5,-2?t=0.38&look=90,5&flags=hud,live-presence,shared-edits',
    );
    expect(built.url).toBe(
      'https://arcward.app/w/amber-hollow/kalo/1.5,-2?t=0.38&look=90,5&flags=hud,live-presence,shared-edits',
    );
    expect(built.liveAddress.shared).toBe(true);
    expect(built.liveAddress.flags).toContain('live-presence');
    expect(built.liveAddress.flags).toContain('shared-edits');
  });

  it('shares PNG via navigator.share({ files }) when supported, falling back to link share + download + copy cleanly', async () => {
    const addr = makeAddress();
    const app = makeFakeApp(addr);
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const capturePngBlob = vi.fn(async () => ({
      blob: pngBlob,
      filename: 'arcward-amber-hollow.png',
    }));
    const downloadBlob = vi.fn();

    // 1. Native file share supported (navigator.canShare({ files }) === true)
    const shareWithFiles = vi.fn(async () => {});
    const resFile = await captureAndShareScreenshot(app, addr, {
      origin: 'https://arcward.app',
      capturePngBlob,
      downloadBlob,
      navigator: {
        canShare: (data) => Boolean(data?.files && data.files.length === 1),
        share: shareWithFiles,
      },
    });
    expect(resFile.outcome).toBe('shared-file');
    expect(resFile.filename).toBe('arcward-amber-hollow.png');
    expect(shareWithFiles).toHaveBeenCalledOnce();
    expect(downloadBlob).not.toHaveBeenCalled();

    // 2. AbortError during file share cancels cleanly without triggering spurious download
    const abortErr = Object.assign(new Error('User dismissed'), { name: 'AbortError' });
    const resAbort = await captureAndShareScreenshot(app, addr, {
      origin: 'https://arcward.app',
      capturePngBlob,
      downloadBlob,
      navigator: {
        canShare: () => true,
        share: vi.fn(async () => {
          throw abortErr;
        }),
      },
    });
    expect(resAbort.outcome).toBe('cancelled');
    expect(downloadBlob).not.toHaveBeenCalled();

    // 3. canShare({ files }) === false -> downloads PNG + shares URL via navigator.share({ title, text, url })
    const shareLink = vi.fn(async () => {});
    const resLink = await captureAndShareScreenshot(app, addr, {
      origin: 'https://arcward.app',
      capturePngBlob,
      downloadBlob,
      navigator: {
        canShare: () => false,
        share: shareLink,
      },
    });
    expect(resLink.outcome).toBe('shared-link');
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    expect(shareLink).toHaveBeenCalledOnce();

    // 4. Desktop without navigator.share -> downloads PNG + copies URL to clipboard
    const writeText = vi.fn(async () => {});
    const resDownload = await captureAndShareScreenshot(app, addr, {
      origin: 'https://arcward.app',
      capturePngBlob,
      downloadBlob,
      navigator: {
        clipboard: { writeText },
      },
    });
    expect(resDownload).toMatchObject({
      outcome: 'downloaded',
      filename: 'arcward-amber-hollow.png',
      copiedUrl: true,
    });
    expect(downloadBlob).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenCalledWith(
      'https://arcward.app/r/amber-hollow/kalo/1.5,-2?t=0.38&look=90,5',
    );
  });

  it('activates /w/ live sync once, updates history in place, shares/copies join URL, and falls back when clipboard denies', async () => {
    const addr = makeAddress();
    const app = makeFakeApp(addr);
    const replaceState = vi.fn();
    const stopFn = vi.fn();
    const activateLiveSync = vi.fn(async () => stopFn);
    const onActivated = vi.fn();

    // 1. Native Web Share succeeds and activates live sync
    const share = vi.fn(async () => {});
    const resShared = await activateAndShareLiveLocation(
      app,
      addr,
      { alreadyActivated: false, onActivated },
      {
        origin: 'https://arcward.app',
        history: { replaceState },
        activateLiveSync,
        navigator: { share },
      },
    );
    expect(resShared).toEqual({
      outcome: 'shared',
      url: 'https://arcward.app/w/amber-hollow/kalo/1.5,-2?t=0.38&look=90,5&flags=live-presence,shared-edits',
      liveSyncActivated: true,
    });
    expect(replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/w/amber-hollow/kalo/1.5,-2?t=0.38&look=90,5&flags=live-presence,shared-edits',
    );
    expect(activateLiveSync).toHaveBeenCalledOnce();
    expect(onActivated).toHaveBeenCalledWith(stopFn);
    expect(app.address.shared).toBe(true);

    // 2. Subsequent click when alreadyActivated=true does not double-attach; copies URL cleanly
    const writeText = vi.fn(async () => {});
    const resCopied = await activateAndShareLiveLocation(
      app,
      app.address,
      { alreadyActivated: true, onActivated },
      {
        origin: 'https://arcward.app',
        history: { replaceState },
        activateLiveSync,
        navigator: { clipboard: { writeText } },
      },
    );
    expect(resCopied.outcome).toBe('copied');
    expect(resCopied.liveSyncActivated).toBe(true);
    expect(activateLiveSync).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(resShared.url);

    // 3. Clipboard denial returns outcome='fallback' so panel opens selectable link input
    const resFallback = await activateAndShareLiveLocation(
      app,
      app.address,
      { alreadyActivated: true, onActivated },
      {
        origin: 'https://arcward.app',
        history: { replaceState },
        activateLiveSync,
        navigator: {
          clipboard: {
            writeText: vi.fn(async () => {
              throw new Error('denied');
            }),
          },
        },
      },
    );
    expect(resFallback.outcome).toBe('fallback');
    expect(resFallback.url).toBe(resShared.url);

    // 4. Lazy bridge createShareActionsUiApi exposes both callbacks and cleans up cleanly
    const binding = createShareActionsUiApi(app);
    expect(typeof binding.api.shareScreenshot).toBe('function');
    expect(typeof binding.api.shareLiveLocation).toBe('function');
    binding.dispose();
  });

  it('hardens malformed/non-http origins, throwing canShare/downloadBlob, non-finite live views, and flag sanitization', async () => {
    // 1. Malformed or non-http(s) origin falls back cleanly to https://arcward.app instead of throwing TypeError.
    const addr = makeAddress({ flags: ['  hud  ', '', '   '] });
    const badOriginLink = buildLiveLocationLink('javascript:alert(1)', addr);
    expect(badOriginLink.url.startsWith('https://arcward.app/w/amber-hollow/')).toBe(true);
    expect(badOriginLink.liveAddress.flags).toEqual(['hud', 'live-presence', 'shared-edits']);
    const invalidUrlLink = buildLiveLocationLink('not a valid url', addr);
    expect(invalidUrlLink.url.startsWith('https://arcward.app/w/amber-hollow/')).toBe(true);

    // 2. Non-finite readCurrentView falls back safely to the provided address without throwing.
    const badViewApp = {
      address: makeAddress(),
      spec: { name: 'amber-hollow' },
      readCurrentView: () => ({
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        look: [Number.NaN, 0],
        timeS: Number.NaN,
      }),
    } as unknown as App;
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const writeText = vi.fn(async () => {});

    // 3. Throwing navigator.canShare and throwing downloadBlob never abort clipboard URL fallback.
    const res = await captureAndShareScreenshot(badViewApp, makeAddress(), {
      origin: 'not-an-origin',
      capturePngBlob: async () => ({ blob: pngBlob, filename: 'arcward-amber-hollow.png' }),
      downloadBlob: () => {
        throw new Error('download blocked');
      },
      navigator: {
        canShare: () => {
          throw new TypeError('canShare unsupported');
        },
        share: async () => {
          throw new Error('share unavailable');
        },
        clipboard: { writeText },
      },
    });
    expect(res).toEqual({
      outcome: 'downloaded',
      filename: 'arcward-amber-hollow.png',
      url: 'https://arcward.app/r/amber-hollow/kalo/1.5,-2?t=0.38&look=90,5',
      copiedUrl: true,
    });
    expect(writeText).toHaveBeenCalledWith(res.url);

    // 4. Disposed ShareActionsUiBinding never activates live sync on subsequent shareLiveLocation calls.
    const disposedApp = makeFakeApp(makeAddress());
    const binding = createShareActionsUiApi(disposedApp);
    binding.dispose();
    const afterDispose = await binding.api.shareLiveLocation?.(makeAddress());
    expect(afterDispose?.url.startsWith('https://arcward.app/w/amber-hollow/')).toBe(true);
  });
});
