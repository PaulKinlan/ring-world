// The page entry (index.html). The walking skeleton starts the real page with the
// feature flags in ?flags= (src/skeleton/wire.ts); startApp does the boot.
import { stripBase, withBase } from './base-path.ts';
import { publishBuildInfoToDocument } from './build-info.ts';
import { installBootChunkReloadHandler } from './skeleton/chunk-reload.ts';
import { reportCpuPerformance } from './skeleton/cpu-performance.ts';
import {
  needsOptInConfigurePreload,
  preloadOptInConfigureFlags,
} from './skeleton/flag-manifest.ts';
import { yieldToMain } from './skeleton/frame-yield.ts';
import { injectSpeculationRules } from './skeleton/speculation-rules.ts';
import { startSkeleton } from './skeleton/wire.ts';
import { registerServiceWorker } from './sw-register.ts';

installBootChunkReloadHandler();

function scheduleBootHousekeeping(): void {
  void yieldToMain().then(() => {
    publishBuildInfoToDocument(document);
    reportCpuPerformance();
    injectSpeculationRules();
    void registerServiceWorker();
  });
}

function bootPage(): void {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const message = document.getElementById('boot-message') as HTMLElement;
  startSkeleton({ canvas, message });
  scheduleBootHousekeeping();
}

// `?phone-report=1` on any ring link opens the phone report page at that place
// (task bench-phone-report): src/bench/phone/.
if (new URLSearchParams(location.search).has('phone-report')) {
  const address = `${stripBase(location.pathname)}${location.search}`;
  location.replace(withBase(`/bench/phone/?address=${encodeURIComponent(address)}`));
} else if (needsOptInConfigurePreload(location.search)) {
  void preloadOptInConfigureFlags(location.search).finally(bootPage);
} else {
  void yieldToMain().then(bootPage);
}
