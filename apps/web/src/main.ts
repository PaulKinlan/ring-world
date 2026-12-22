// The page entry (index.html). The walking skeleton starts the real page with the
// feature flags in ?flags= (src/skeleton/wire.ts); startApp does the boot.
import { stripBase, withBase } from './base-path.ts';
import { installBootChunkReloadHandler } from './skeleton/chunk-reload.ts';
import {
  needsOptInConfigurePreload,
  preloadOptInConfigureFlags,
} from './skeleton/flag-manifest.ts';
import { yieldAnimationFrame, yieldToMain } from './skeleton/frame-yield.ts';
import { startSkeleton } from './skeleton/wire.ts';

installBootChunkReloadHandler();

function scheduleBootHousekeeping(): void {
  void yieldAnimationFrame()
    .then(() => import('./skeleton/boot-deferred.ts'))
    .then(
      ({ runBootHousekeeping }) => runBootHousekeeping(),
      () => {},
    );
}

function bootPage(): void {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const message = document.getElementById('boot-message') as HTMLElement;
  startSkeleton({ canvas, message });
  scheduleBootHousekeeping();
}

/** A player who left a fire or a grove goes back to it from the front page (`day-thread`). */
async function comeHome(): Promise<void> {
  if (stripBase(location.pathname) !== '/' || !localStorage['arcward.day-thread.v1']) return;
  (await import('./day-thread/home.ts')).goHome();
}

function openPage(): void {
  if (needsOptInConfigurePreload(location.search)) {
    void preloadOptInConfigureFlags(location.search).finally(bootPage);
  } else {
    void yieldToMain().then(bootPage);
  }
}

// `?phone-report=1` on any ring link opens the phone report page at that place
// (task bench-phone-report): src/bench/phone/.
if (new URLSearchParams(location.search).get('gpu-trace') === '1') {
  void import('./gpu-trace/page.ts')
    .then(({ showTrace }) => showTrace())
    .catch(() => {
      const message = document.getElementById('boot-message');
      if (message) {
        message.hidden = false;
        message.textContent = 'WebGPU diagnostic page could not start.';
      }
    });
} else if (new URLSearchParams(location.search).has('phone-report')) {
  const address = `${stripBase(location.pathname)}${location.search}`;
  location.replace(withBase(`/bench/phone/?address=${encodeURIComponent(address)}`));
} else {
  void comeHome().then(openPage, openPage);
}
