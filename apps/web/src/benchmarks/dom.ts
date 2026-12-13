// Safe DOM and accessible WAI-ARIA radiogroup helpers for `/benchmarks`.
// Strictly builds nodes with createElement / createElementNS / textContent — zero innerHTML.

export const SVG_NS = 'http://www.w3.org/2000/svg';

/** Creates an HTML element with optional class name, attributes, and text content. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts?: {
    readonly className?: string;
    readonly text?: string;
    readonly attrs?: Readonly<Record<string, string>>;
  },
  children?: readonly (Node | string)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts?.className) node.className = opts.className;
  if (opts?.text !== undefined) node.textContent = opts.text;
  if (opts?.attrs) {
    for (const [key, val] of Object.entries(opts.attrs)) {
      node.setAttribute(key, val);
    }
  }
  if (children) {
    for (const child of children) {
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
}

/** Creates an SVG element in the SVG namespace with attributes and optional text content. */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Readonly<Record<string, string | number>>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      node.setAttribute(key, String(val));
    }
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Creates a non-color-alone status badge (`pass`, `warn`, `over`, `unknown`). */
export function statusBadge(
  status: 'pass' | 'warn' | 'over' | 'unknown',
  label: string,
): HTMLSpanElement {
  const symbol =
    status === 'pass' ? '✓ ' : status === 'over' ? '▲ ' : status === 'warn' ? '! ' : '— ';
  return el('span', {
    className: 'bench-badge',
    text: `${symbol}${label}`,
    attrs: { 'data-status': status },
  });
}

interface RadioChoice<T extends string> {
  readonly value: T;
  readonly label: string;
}

/**
 * Builds an accessible WAI-ARIA `role="radiogroup"` chip row with `data-aw-kind="choice"`,
 * roving `tabindex`, and Arrow / Home / End keyboard navigation.
 */
export function createRadioGroup<T extends string>(opts: {
  readonly ariaLabel: string;
  readonly choices: readonly RadioChoice<T>[];
  readonly selected: T;
  readonly onChange: (value: T) => void;
}): HTMLDivElement {
  const group = el('div', {
    className: 'bench-control-group',
    attrs: { role: 'radiogroup', 'aria-label': opts.ariaLabel },
  });

  const buttons: HTMLButtonElement[] = [];

  const selectIndex = (index: number, focusButton: boolean): void => {
    const choice = opts.choices[index];
    if (!choice) return;
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      if (!btn) continue;
      const active = i === index;
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    }
    if (focusButton) buttons[index]?.focus();
    opts.onChange(choice.value);
  };

  for (let i = 0; i < opts.choices.length; i++) {
    const choice = opts.choices[i];
    if (!choice) continue;
    const isSelected = choice.value === opts.selected;
    const btn = el('button', {
      className: 'bench-chip',
      text: choice.label,
      attrs: {
        type: 'button',
        role: 'radio',
        'aria-checked': isSelected ? 'true' : 'false',
        'data-aw-kind': 'choice',
        'data-value': choice.value,
      },
    });
    btn.tabIndex = isSelected ? 0 : -1;
    btn.addEventListener('click', () => selectIndex(i, false));
    btn.addEventListener('keydown', (ev) => {
      const count = buttons.length;
      if (count === 0) return;
      let next = -1;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (i + 1) % count;
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (i - 1 + count) % count;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = count - 1;
      if (next >= 0) {
        ev.preventDefault();
        selectIndex(next, true);
      }
    });
    buttons.push(btn);
    group.append(btn);
  }

  return group;
}
