// Field of view slider in the default ⚙ Options dialog (task launch-fov-in-options, #5896).
// #4857 added a 50-110° FOV setting (PR 5032), but only inside the off-by-default options
// drawer. This attaches the same setting to every `dialog.aw-opt-dialog` that lacks one, next
// to Look Sensitivity, reusing `arcward.options.v1` (`fovDeg`) so no new storage key appears.
import {
  CAMERA_FOV_CHANGE_EVENT,
  clampCameraFovDeg,
  DEFAULT_CAMERA_FOV_DEG,
  loadOptionsPreferences,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
  saveOptionsPreferences,
} from './storage.ts';

const FOV_OPTIONS_DIALOG_SELECTOR = 'dialog.aw-opt-dialog';
/** Marks the row this module adds, so it is never added twice. */
export const FOV_OPTIONS_ROW_ATTR = 'data-opt-fov-row';
/** The options drawer already has its own FOV slider; never add a second one there. */
const EXISTING_FOV_SELECTOR = `[data-opt-slider="fovDeg"], [${FOV_OPTIONS_ROW_ATTR}]`;
const DRAWER_DIALOG_ID = 'aw-options-drawer-dialog';

type FovStorage = Pick<Storage, 'getItem' | 'setItem'>;

interface FovOptionsApp {
  setFov?(fovDeg: number): void;
}

interface FovOptionsBootOptions {
  readonly app?: FovOptionsApp | null;
  readonly doc?: Document | null;
  readonly storage?: FovStorage | null;
}

interface FovRowHandle {
  readonly row: HTMLElement;
  sync(fovDeg: number): void;
  stop(): void;
}

function defaultStorage(): FovStorage | null {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/** Reads the saved FOV (degrees), or the default when absent or unreadable. */
function readFovDeg(storage: FovStorage | null): number {
  return loadOptionsPreferences(storage).fovDeg;
}

/** Writes `fovDeg` into `arcward.options.v1`, keeping every other key. Returns the clamped value. */
function writeFovDeg(storage: FovStorage | null, fovDeg: number): number {
  const clamped = clampCameraFovDeg(fovDeg);
  if (storage) {
    saveOptionsPreferences({ ...loadOptionsPreferences(storage), fovDeg: clamped }, storage);
  }
  return clamped;
}

let rowSeq = 0;

/** Builds the slider row (DOM APIs only) and inserts it after `after`, or appends to `host`. */
function mountFovRow(opts: {
  readonly doc: Document;
  readonly host: HTMLElement;
  readonly after?: Element | null;
  readonly initialDeg: number;
  readonly onChange: (fovDeg: number) => void;
}): FovRowHandle {
  const { doc } = opts;
  rowSeq += 1;
  const inputId = `aw-opt-fov-default-${rowSeq}`;

  const row = doc.createElement('div');
  row.className = 'aw-opt-slider-row';
  row.setAttribute(FOV_OPTIONS_ROW_ATTR, '');

  const head = doc.createElement('div');
  head.className = 'aw-opt-slider-head';
  const label = doc.createElement('label');
  label.className = 'aw-opt-label';
  label.htmlFor = inputId;
  label.textContent = 'Field of View';
  const value = doc.createElement('span');
  value.className = 'aw-opt-value';
  value.setAttribute('data-opt-fov-value', '');
  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.className = 'aw-opt-chip';
  reset.setAttribute('data-opt-fov-reset', '');
  reset.setAttribute('aria-label', `Reset Field of View to ${DEFAULT_CAMERA_FOV_DEG}°`);
  reset.textContent = 'Reset';
  head.append(label, value, reset);

  const input = doc.createElement('input');
  input.id = inputId;
  input.type = 'range';
  input.className = 'aw-opt-range';
  input.min = String(MIN_CAMERA_FOV_DEG);
  input.max = String(MAX_CAMERA_FOV_DEG);
  input.step = '1';
  input.setAttribute('aria-label', 'Field of View');
  row.append(head, input);

  const sync = (deg: number): void => {
    const clamped = clampCameraFovDeg(deg);
    input.value = String(clamped);
    value.textContent = `${clamped}°`;
    input.setAttribute('aria-valuetext', `${clamped} degrees`);
    reset.disabled = clamped === DEFAULT_CAMERA_FOV_DEG;
  };
  sync(opts.initialDeg);

  const onInput = (): void => {
    const n = Number(input.value);
    if (!Number.isFinite(n)) return;
    sync(n);
    opts.onChange(clampCameraFovDeg(n));
  };
  const onReset = (): void => {
    sync(DEFAULT_CAMERA_FOV_DEG);
    opts.onChange(DEFAULT_CAMERA_FOV_DEG);
  };
  input.addEventListener('input', onInput);
  reset.addEventListener('click', onReset);

  const after = opts.after;
  if (after && after.parentNode === opts.host) {
    opts.host.insertBefore(row, after.nextSibling);
  } else {
    opts.host.appendChild(row);
  }

  return {
    row,
    sync,
    stop() {
      input.removeEventListener('input', onInput);
      reset.removeEventListener('click', onReset);
      row.remove();
    },
  };
}

/** Where the row goes in one dialog: after Look Sensitivity in Controls, else a new section. */
function placeIn(
  doc: Document,
  dialog: Element,
): { host: HTMLElement; after: Element | null; section?: HTMLElement } {
  const controls = dialog.querySelector<HTMLElement>('section[data-opt-section="controls"]');
  if (controls) {
    const sensRow =
      Array.from(controls.querySelectorAll('.aw-opt-slider-row')).find((el) =>
        /look sensitivity/i.test(el.textContent ?? ''),
      ) ?? null;
    return { host: controls, after: sensRow };
  }
  const grid = dialog.querySelector<HTMLElement>('.aw-opt-grid') ?? (dialog as HTMLElement);
  const section = doc.createElement('section');
  section.className = 'aw-opt-section aw-opt-section-wide';
  section.setAttribute('data-opt-section', 'camera');
  const title = doc.createElement('h3');
  title.className = 'aw-opt-section-title';
  title.textContent = 'Camera';
  section.appendChild(title);
  grid.appendChild(section);
  return { host: section, after: null, section };
}

/**
 * Adds a Field of View slider to every Options dialog present now or added later that does
 * not already have one. Changes call `app.setFov`, save `fovDeg`, and announce
 * `arcward:camera-fov` so other FOV controls stay in step. Returns a stop function.
 */
export function attachFovOptions(opts: FovOptionsBootOptions = {}): () => void {
  const doc =
    opts.doc === undefined ? (typeof document === 'undefined' ? null : document) : opts.doc;
  if (!doc) return () => {};
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const app = opts.app ?? null;

  const handles = new Map<Element, { row: FovRowHandle; section?: HTMLElement }>();
  let stopped = false;
  let bodyObserver: MutationObserver | undefined;

  const announce = (fovDeg: number): void => {
    try {
      doc.dispatchEvent(new CustomEvent(CAMERA_FOV_CHANGE_EVENT, { detail: { fovDeg } }));
    } catch {
      // Partial document stubs in tests.
    }
  };

  const apply = (fovDeg: number): void => {
    const clamped = writeFovDeg(storage, fovDeg);
    try {
      app?.setFov?.(clamped);
    } catch {
      // A broken app hook must not break the Options dialog.
    }
    for (const h of handles.values()) h.row.sync(clamped);
    announce(clamped);
  };

  const tryMount = (dialog: Element): void => {
    if (stopped) return;
    const prev = handles.get(dialog);
    if (prev) {
      // Still in place: nothing to do. Dropped by a re-render: forget it and mount again.
      if (prev.row.row.isConnected) return;
      prev.row.stop();
      prev.section?.remove();
      handles.delete(dialog);
    }
    if (dialog.id === DRAWER_DIALOG_ID) return;
    // `@arcward/ui` Options boots an empty dialog shell and fills it on first open; wait for
    // that, or the row would land outside the grid (the body observer calls back on fill).
    if (dialog.childElementCount === 0) return;
    if (dialog.querySelector(EXISTING_FOV_SELECTOR)) return;
    const place = placeIn(doc, dialog);
    const row = mountFovRow({
      doc,
      host: place.host,
      after: place.after,
      initialDeg: readFovDeg(storage),
      onChange: apply,
    });
    handles.set(dialog, { row, section: place.section });
  };

  const scan = (): void => {
    for (const d of doc.querySelectorAll(FOV_OPTIONS_DIALOG_SELECTOR)) tryMount(d);
  };

  const onExternalChange = (ev: Event): void => {
    const deg = (ev as CustomEvent<{ fovDeg?: unknown }>).detail?.fovDeg;
    if (typeof deg !== 'number') return;
    for (const h of handles.values()) h.row.sync(deg);
  };

  scan();
  if (doc.body && typeof MutationObserver === 'function') {
    bodyObserver = new MutationObserver(scan);
    bodyObserver.observe(doc.body, { childList: true, subtree: true });
  }
  doc.addEventListener(CAMERA_FOV_CHANGE_EVENT, onExternalChange);

  return () => {
    if (stopped) return;
    stopped = true;
    bodyObserver?.disconnect();
    doc.removeEventListener(CAMERA_FOV_CHANGE_EVENT, onExternalChange);
    for (const h of handles.values()) {
      h.row.stop();
      h.section?.remove();
    }
    handles.clear();
  };
}
