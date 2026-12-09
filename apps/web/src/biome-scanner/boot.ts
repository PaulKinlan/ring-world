// Runtime controller for `?flags=biome-scanner` (Ringworld Geological, Climate & Hydrology Field Visor).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  type BiomeFieldScan,
  formatFieldScanNote,
  loadScannedSectors,
  recordScannedSector,
  type ScannedSectorEntry,
  type StorageLike,
  saveScannedSectors,
  scanBiomeField,
  shouldIgnoreBiomeScannerHotkey,
} from './scanner.ts';
import { type BiomeScannerUi, createBiomeScannerUi } from './ui.ts';

export const BIOME_SCANNER_EVENT = 'arcward:biome-scanner';

export interface BiomeScannerSnapshot {
  readonly open: boolean;
  readonly scan: BiomeFieldScan | null;
  readonly log: readonly ScannedSectorEntry[];
}

export interface BiomeScannerController {
  readonly snapshot: BiomeScannerSnapshot;
  setOpen(open: boolean): void;
  toggle(): boolean;
  scanNow(): BiomeFieldScan | null;
  copyFieldNote(): Promise<string | null>;
  stop(): void;
}

export interface AttachBiomeScannerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: StorageLike | null;
  readonly copyText?: (text: string) => Promise<void>;
  readonly mountUi?: boolean;
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from field survey & cleanup.
  }
}

function readPose(app: App): { pos: RingPos; look: readonly [number, number]; timeS: number } {
  try {
    const live = app.readLiveView?.();
    const cur = app.readCurrentView?.();
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
    const look = live?.look ?? cur?.look ?? [0, 0];
    const timeS = cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    return { pos, look, timeS };
  } catch {
    return { pos: { ts0: 0, s: 0, u: 0, h: 2 }, look: [0, 0], timeS: 0 };
  }
}

/** Attaches the `?flags=biome-scanner` Field Visor & sector survey log cleanly to `app`. */
export function attachBiomeScanner(
  app: App,
  opts: AttachBiomeScannerOptions = {},
): BiomeScannerController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const mountUi = safeOpts.mountUi ?? true;

  let currentSpec: RingSpec | undefined = app?.spec;
  let open = false;
  let log: readonly ScannedSectorEntry[] = currentSpec
    ? loadScannedSectors(currentSpec.name, safeOpts.storage)
    : [];
  let latestScan: BiomeFieldScan | null = null;
  let stopped = false;
  let ui: BiomeScannerUi | null = null;

  const emitSnapshot = (): BiomeScannerSnapshot => {
    const snap: BiomeScannerSnapshot = { open, scan: latestScan, log };
    ui?.sync(snap);
    if (doc && typeof doc.dispatchEvent === 'function') {
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(new CustomEvent(BIOME_SCANNER_EVENT, { detail: snap }));
        } else {
          doc.dispatchEvent({ type: BIOME_SCANNER_EVENT, detail: snap } as unknown as Event);
        }
      } catch {
        // Isolate DOM listener throws.
      }
    }
    return snap;
  };

  const refreshPassiveReadout = (): void => {
    if (stopped || !currentSpec) return;
    try {
      const pose = readPose(app);
      latestScan = scanBiomeField(currentSpec, app.address, pose.pos, pose.look, pose.timeS);
      emitSnapshot();
    } catch {
      // Keep previous readout intact on transient invalid positions.
    }
  };

  const scanNow = (): BiomeFieldScan | null => {
    if (stopped || !currentSpec) return null;
    try {
      const pose = readPose(app);
      const scan = scanBiomeField(currentSpec, app.address, pose.pos, pose.look, pose.timeS);
      latestScan = scan;
      log = recordScannedSector(log, scan);
      saveScannedSectors(currentSpec.name, log, safeOpts.storage);
      emitSnapshot();
      ui?.setStatus(`Logged ${scan.sector} (${scan.zone})`);
      safeObsEvent('biome-scanner.scan', {
        sector: scan.sector,
        zone: scan.zone,
        surveyed: log.length,
      });
      return scan;
    } catch {
      return null;
    }
  };

  const copyFieldNote = async (): Promise<string | null> => {
    if (stopped || !latestScan) return null;
    const origin = typeof win?.location?.origin === 'string' ? win.location.origin : '';
    const note = formatFieldScanNote(latestScan, origin);
    const copyFn =
      safeOpts.copyText ??
      (typeof navigator !== 'undefined' && navigator.clipboard?.writeText
        ? (text: string) => navigator.clipboard.writeText(text)
        : undefined);
    if (typeof copyFn === 'function') {
      try {
        await copyFn(note);
        if (!stopped) ui?.setStatus(`Copied field note for ${latestScan.sector}`);
      } catch {
        if (!stopped) ui?.setStatus(`Surveyed ${latestScan.sector}`);
      }
    }
    return note;
  };

  if (mountUi && doc && typeof doc.createElement === 'function') {
    ui = createBiomeScannerUi(doc, {
      onToggleOpen: () => {
        if (stopped) return;
        open = !open;
        if (open) refreshPassiveReadout();
        else emitSnapshot();
      },
      onScanHere: () => {
        scanNow();
      },
      onCopyNote: () => {
        void copyFieldNote();
      },
    });
  }

  refreshPassiveReadout();

  const onKeyDown = (ev: Event): void => {
    if (stopped || !doc) return;
    const ke = ev as KeyboardEvent;
    if (shouldIgnoreBiomeScannerHotkey(ke, doc)) return;
    ke.preventDefault?.();
    open = !open;
    if (open) scanNow();
    else emitSnapshot();
  };
  win?.addEventListener?.('keydown', onKeyDown);

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next || !next.spec) return;
      currentSpec = next.spec;
      log = loadScannedSectors(next.spec.name, safeOpts.storage);
      latestScan = null;
      refreshPassiveReadout();
    });
  } catch {
    offRing = undefined;
  }

  return {
    get snapshot() {
      return { open, scan: latestScan, log };
    },
    setOpen(nextOpen: boolean) {
      if (stopped) return;
      open = Boolean(nextOpen);
      if (open) refreshPassiveReadout();
      else emitSnapshot();
    },
    toggle() {
      if (stopped) return open;
      open = !open;
      if (open) scanNow();
      else emitSnapshot();
      return open;
    },
    scanNow,
    copyFieldNote,
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        win?.removeEventListener?.('keydown', onKeyDown);
      } catch {
        // Ignore listener removal errors.
      }
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors.
      }
      ui?.dispose();
      ui = null;
    },
  };
}
