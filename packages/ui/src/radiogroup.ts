// Shared WAI-ARIA `radiogroup` / `radio` controller for single-choice button rows (#4843).
// Provides `role="radiogroup"`, `role="radio"`, `aria-checked`, roving `tabindex`, arrow-key
// selection-follows-focus, Home/End wrapping, and optional HTML `focusgroup` progressive opt-in.
import { setAttr } from './dom.ts';

export interface RadioGroupOptions<T extends HTMLElement = HTMLButtonElement> {
  /** Radio buttons in visual/DOM order (must sit inside `row`). */
  readonly buttons: readonly T[];
  /** Accessible group label set when `row` does not already carry one. */
  readonly label?: string;
  /** Invoked when arrow/Home/End moves to a radio; defaults to `btn.click()`. */
  readonly onActivate?: (btn: T) => void;
}

export interface RadioGroupHandle<T extends HTMLElement = HTMLButtonElement> {
  /** Updates `aria-checked` and roving `tabindex` (`null` represents 0-of-N checked). */
  sync(active: T | null): void;
  /** Detaches the `keydown` listener (safe to call multiple times). */
  destroy(): void;
}

function isUsableRadio(btn: HTMLElement): boolean {
  return (
    !(btn as unknown as { disabled?: boolean }).disabled &&
    !btn.hidden &&
    btn.getAttribute('aria-disabled') !== 'true'
  );
}

/**
 * Wires a row of buttons as an accessible `role="radiogroup"` with `role="radio"` children,
 * `aria-checked`, roving `tabindex`, and Arrow / Home / End keyboard movement.
 */
export function wireRadioGroup<T extends HTMLElement = HTMLButtonElement>(
  row: HTMLElement,
  opts: RadioGroupOptions<T>,
): RadioGroupHandle<T> {
  const buttons = [...opts.buttons];
  let destroyed = false;

  row.setAttribute('role', 'radiogroup');
  if (
    opts.label &&
    row.getAttribute('aria-label') === null &&
    row.getAttribute('aria-labelledby') === null
  ) {
    row.setAttribute('aria-label', opts.label);
  }
  if ('focusgroup' in row || 'focusGroup' in row) {
    setAttr(row, 'focusgroup', 'radiogroup inline wrap');
  }

  for (const btn of buttons) {
    btn.setAttribute('role', 'radio');
    btn.removeAttribute?.('aria-pressed');
  }

  const sync = (active: T | null): void => {
    if (destroyed) return;
    const usable = buttons.filter(isUsableRadio);
    const activeDoc = row.ownerDocument;
    const focused =
      activeDoc && 'activeElement' in activeDoc
        ? (activeDoc.activeElement as Element | null)
        : null;

    let focusTarget: T | null = null;
    if (active && usable.includes(active)) {
      focusTarget = active;
    } else {
      const focusedUsable = usable.find((b) => b === focused) ?? null;
      focusTarget = focusedUsable ?? usable[0] ?? buttons[0] ?? null;
    }

    for (const btn of buttons) {
      setAttr(btn, 'aria-checked', btn === active ? 'true' : 'false');
      const nextTab = btn === focusTarget ? 0 : -1;
      if (btn.tabIndex !== nextTab) btn.tabIndex = nextTab;
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (destroyed || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;

    const target = ev.target as HTMLElement | null;
    const current = buttons.find((b) => b === target || (target ? b.contains(target) : false));
    if (!current) return;

    const usable = buttons.filter(isUsableRadio);
    if (usable.length === 0) return;

    const curIdx = usable.indexOf(current);
    let nextIdx = -1;
    switch (ev.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIdx = curIdx === -1 ? 0 : (curIdx + 1) % usable.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIdx = curIdx === -1 ? usable.length - 1 : (curIdx - 1 + usable.length) % usable.length;
        break;
      case 'Home':
        nextIdx = 0;
        break;
      case 'End':
        nextIdx = usable.length - 1;
        break;
      default:
        return;
    }

    ev.preventDefault();
    const next = usable[nextIdx];
    if (!next) return;

    for (const btn of buttons) {
      const nextTab = btn === next ? 0 : -1;
      if (btn.tabIndex !== nextTab) btn.tabIndex = nextTab;
    }
    next.focus();
    if (opts.onActivate) opts.onActivate(next);
    else next.click();

    // Preserve keyboard focus if an immediate click handler called blur() for pointer hygiene (#327).
    const doc = row.ownerDocument;
    if (doc && doc.activeElement !== next && isUsableRadio(next)) {
      next.focus();
    }
  };

  row.addEventListener('keydown', onKeyDown);
  sync(null);

  return {
    sync,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      row.removeEventListener?.('keydown', onKeyDown);
    },
  };
}
