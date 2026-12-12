import type { WorldAddress } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  activateAndShareLiveLocation,
  buildLiveLocationLink,
  captureAndShareScreenshot,
  MAX_SHARE_FLAG_CHARS,
  MAX_SHARE_FLAGS,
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

  it('enforces v2 flag token/count bounds, prototype-safe views, control-char stripping & nullish deps/state', async () => {
    // Flag count cap, token length cap, and invalid flag token filtering.
    const dirtyFlags = [
      'bad flag\r\n',
      'a'.repeat(MAX_SHARE_FLAG_CHARS + 1),
      ...Array.from({ length: MAX_SHARE_FLAGS + 20 }, (_, i) => `Flag-${i}`),
    ];
    const bounded = buildLiveLocationLink(
      'https://arcward.app',
      makeAddress({ flags: dirtyFlags }),
    );
    expect(bounded.liveAddress.flags.length).toBe(MAX_SHARE_FLAGS);
    expect(bounded.liveAddress.flags).toContain('live-presence');
    expect(bounded.liveAddress.flags).toContain('shared-edits');
    expect(bounded.liveAddress.flags.every((f) => /^[a-z0-9-]+$/.test(f))).toBe(true);

    // Prototype-inherited flags or view coordinates are ignored cleanly.
    const protoAddr = Object.assign(Object.create({ flags: ['evil-proto'] }), {
      ring: 'amber-hollow',
      overrides: {},
    }) as WorldAddress;
    const protoBuilt = buildLiveLocationLink('https://arcward.app', protoAddr);
    expect(protoBuilt.liveAddress.flags).toEqual(['live-presence', 'shared-edits']);

    const protoViewApp = {
      address: makeAddress(),
      spec: { name: 'amber-hollow' },
      readCurrentView: () =>
        Object.create({ pos: { ts0: 0, s: 1, u: 0, h: 1 }, look: [0, 0], timeS: 10 }),
    } as unknown as App;
    const shareCalls: ShareData[] = [];
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const res = await captureAndShareScreenshot(
      protoViewApp,
      makeAddress({ ring: 'amber\r\n\u0007-hollow' }),
      {
        origin: 'https://arcward.app',
        capturePngBlob: async () => ({
          blob: pngBlob,
          filename: 'shot\r\n\u001b.png',
        }),
        downloadBlob: () => {},
        navigator: {
          share: async (data) => {
            shareCalls.push(data);
          },
        },
      },
    );
    expect(res.filename).toBe('shot.png');
    expect(shareCalls[0]?.title).toBe('Arcward — amber-hollow');

    // Nullish state/deps never throw in activateAndShareLiveLocation.
    const liveRes = await activateAndShareLiveLocation(
      makeFakeApp(makeAddress()),
      makeAddress(),
      null as never,
      {
        origin: 'https://arcward.app',
        activateLiveSync: async () => () => {},
        navigator: {},
      },
    );
    expect(liveRes.outcome).toBe('fallback');
    expect(liveRes.liveSyncActivated).toBe(true);
  });

  it('bypasses blocking native share under webdriver and falls back on stalled share promises (#5225)', async () => {
    const addr = makeAddress();
    const app = makeFakeApp(addr);
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const capturePngBlob = vi.fn(async () => ({
      blob: pngBlob,
      filename: 'arcward-amber-hollow.png',
    }));

    // 1. WebDriver session skips navigator.share and completes download + clipboard copy immediately.
    const webdriverShare = vi.fn(async () => new Promise<void>(() => {}));
    const downloadWd = vi.fn();
    const copyWd = vi.fn(async () => {});
    const resWdPhoto = await captureAndShareScreenshot(app, addr, {
      origin: 'https://arcward.app',
      capturePngBlob,
      downloadBlob: downloadWd,
      navigator: {
        webdriver: true,
        canShare: () => true,
        share: webdriverShare,
        clipboard: { writeText: copyWd },
      },
    });
    expect(resWdPhoto).toMatchObject({ outcome: 'downloaded', copiedUrl: true });
    expect(webdriverShare).not.toHaveBeenCalled();
    expect(downloadWd).toHaveBeenCalledOnce();
    expect(copyWd).toHaveBeenCalledOnce();

    const resWdLive = await activateAndShareLiveLocation(
      app,
      addr,
      { alreadyActivated: true, onActivated: () => {} },
      {
        origin: 'https://arcward.app',
        history: { replaceState: () => {} },
        activateLiveSync: async () => () => {},
        navigator: {
          webdriver: true,
          share: webdriverShare,
          clipboard: { writeText: copyWd },
        },
      },
    );
    expect(resWdLive.outcome).toBe('copied');
    expect(webdriverShare).not.toHaveBeenCalled();

    // 2. Non-webdriver stalled navigator.share falls back cleanly once shareTimeoutMs expires.
    const hangingShare = vi.fn(() => new Promise<void>(() => {}));
    const downloadTimeout = vi.fn();
    const copyTimeout = vi.fn(async () => {});
    const resTimedPhoto = await captureAndShareScreenshot(app, addr, {
      origin: 'https://arcward.app',
      capturePngBlob,
      downloadBlob: downloadTimeout,
      shareTimeoutMs: 20,
      navigator: {
        canShare: () => true,
        share: hangingShare,
        clipboard: { writeText: copyTimeout },
      },
    });
    expect(resTimedPhoto).toMatchObject({ outcome: 'downloaded', copiedUrl: true });
    expect(downloadTimeout).toHaveBeenCalledOnce();
    expect(copyTimeout).toHaveBeenCalledOnce();

    const resTimedLive = await activateAndShareLiveLocation(
      app,
      addr,
      { alreadyActivated: true, onActivated: () => {} },
      {
        origin: 'https://arcward.app',
        history: { replaceState: () => {} },
        activateLiveSync: async () => () => {},
        shareTimeoutMs: 20,
        navigator: {
          share: hangingShare,
          clipboard: { writeText: copyTimeout },
        },
      },
    );
    expect(resTimedLive.outcome).toBe('copied');
  });
});
