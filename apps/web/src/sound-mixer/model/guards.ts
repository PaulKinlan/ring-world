// AudioDirector bridge syncing and collision-free keyboard guards for the sound mixer.
import { DEFAULT_MASTER_VOLUME } from '@arcward/audio';
import type { AudioA11yPreferences } from '../../audio/a11y-bridge.ts';
import { mixerBusGain, SOUND_MIXER_CHANNELS } from '../channels.ts';
import type { AudioDirectorBridgeLike, SoundMixerState } from './types.ts';

/** Pushes live mixer gains, mono fold-down, and mute state onto a loaded AudioDirector bridge. */
export function applyMixerToDirector(
  state: SoundMixerState,
  bridge: AudioDirectorBridgeLike | null | undefined,
  opts: { readonly syncMuted?: boolean; readonly a11y?: AudioA11yPreferences } = {},
): boolean {
  if (!bridge || typeof bridge !== 'object') return false;
  let applied = false;
  try {
    const dir = bridge.director;
    if (dir && typeof dir === 'object') {
      if (typeof dir.setMasterVolume === 'function') {
        dir.setMasterVolume(state.master * DEFAULT_MASTER_VOLUME);
        applied = true;
      }
      if (typeof dir.setCategoryGain === 'function') {
        for (const ch of SOUND_MIXER_CHANNELS) {
          if (ch.id === 'master') continue;
          for (const cat of ch.categories) {
            dir.setCategoryGain(cat, mixerBusGain(cat, state[ch.id], opts.a11y));
          }
        }
        applied = true;
      }
      if (typeof dir.setMono === 'function') {
        dir.setMono(state.mono);
        applied = true;
      }
    }
    const shouldSyncMute =
      opts.syncMuted !== false &&
      (typeof bridge.muted !== 'boolean' || bridge.muted !== state.muted);
    if (shouldSyncMute) {
      if (typeof bridge.setMuted === 'function') {
        bridge.setMuted(state.muted);
        applied = true;
      } else if (typeof dir?.setMuted === 'function') {
        dir.setMuted(state.muted);
        applied = true;
      }
    }
  } catch {
    // Isolate audio backend exceptions from UI state.
  }
  return applied;
}

interface GuardKeyLike {
  readonly code?: string;
  readonly key?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  readonly composedPath?: () => readonly unknown[];
}

interface GuardDocLike {
  readonly activeElement?: unknown;
  readonly documentElement?: { readonly classList?: { contains(c: string): boolean } };
  readonly body?: { readonly classList?: { contains(c: string): boolean } };
  readonly querySelector?: (selector: string) => unknown;
}

interface GuardContainerLike {
  readonly contains?: (node: never) => boolean;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

function isEditableTarget(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  try {
    const raw = el as {
      nodeType?: unknown;
      parentElement?: unknown;
      tagName?: unknown;
      type?: unknown;
      isContentEditable?: unknown;
      contentEditable?: unknown;
      getAttribute?: (name: string) => string | null;
    };
    const node =
      raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
        ? (raw.parentElement as typeof raw)
        : raw;

    if (node.isContentEditable === true) return true;
    if (node.isContentEditable !== false && typeof node.contentEditable === 'string') {
      const mode = node.contentEditable.trim().toLowerCase();
      if (mode === 'true' || mode === '' || mode === 'plaintext-only') return true;
    }

    if (typeof node.getAttribute === 'function') {
      const role = node.getAttribute('role');
      if (typeof role === 'string' && EDITABLE_ARIA_ROLES.has(role.trim().toLowerCase())) {
        return true;
      }
    }

    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    const inputType = typeof node.type === 'string' ? node.type.trim().toLowerCase() : 'text';
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  } catch {
    return false;
  }
}

function isEventFromEditableTarget(
  ev: GuardKeyLike,
  doc?: GuardDocLike | null,
  ownRoot?: GuardContainerLike | null,
): boolean {
  try {
    if (isEditableTarget(ev.target)) return true;
    if (typeof ev.composedPath === 'function') {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableTarget(path[i])) return true;
        }
      }
    }
  } catch {
    // Isolate throwing composedPath / target getters on minimal DOM stubs.
  }
  try {
    const active = doc?.activeElement;
    if (isEditableTarget(active)) {
      if (!ownRoot || typeof ownRoot.contains !== 'function') return true;
      try {
        if ((ownRoot.contains as (n: unknown) => boolean)(active)) return true;
      } catch {
        // Isolate throwing contains() on minimal DOM stubs.
      }
    }
  } catch {
    // Isolate throwing activeElement getters on minimal DOM stubs.
  }
  return false;
}

/** True when any native `<dialog open>` or visible `[aria-modal="true"]` modal is open. */
export function isSoundMixerModalOpen(doc?: GuardDocLike | null): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return (
      doc.querySelector('dialog[open]') != null ||
      doc.querySelector('[aria-modal="true"]:not([hidden])') != null
    );
  } catch {
    return false;
  }
}

/** True when Clean View (`html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`) is active. */
export function isSoundMixerCleanViewActive(doc?: GuardDocLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Tolerate stub documents.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Tolerate stub documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Tolerate stub documents.
    }
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+4` (`Digit4`) against bare `Digit4` (ring class switch),
 * `Shift+4`, other modifiers, IME (`isComposing || keyCode === 229`), repeat, editable inputs
 * (allowing non-text `<input type="range">` mixer sliders), open modals, and Clean View (#2707).
 */
export function shouldToggleSoundMixer(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Digit4') return false;

  if (isEventFromEditableTarget(ev, doc)) return false;
  if (isSoundMixerCleanViewActive(doc)) return false;
  if (isSoundMixerModalOpen(doc)) return false;
  return true;
}

/**
 * Guards capture-phase `Escape` against `defaultPrevented`, `repeat`, modifiers, IME
 * (`isComposing || keyCode === 229`), editable text controls (isolated to `ownRoot` when provided
 * so background inputs never trap Escape), open `<dialog>` / ARIA modals, and Clean View (#2707).
 */
export function shouldCloseSoundMixerOnEscape(
  ev: GuardKeyLike,
  doc?: GuardDocLike | null,
  ownRoot?: GuardContainerLike | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;

  if (isEventFromEditableTarget(ev, doc, ownRoot)) return false;
  if (isSoundMixerModalOpen(doc)) return false;
  if (isSoundMixerCleanViewActive(doc)) return false;
  return true;
}
