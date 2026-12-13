// Safe DOM & SVG element builders using `textContent` and `createElementNS` exclusively.

const SVG_NS = 'http://www.w3.org/2000/svg';

export function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Readonly<Record<string, string | number>>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

export function clearChildren(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function statusBadge(
  doc: Document,
  status: 'ok' | 'warn' | 'over' | 'info',
  label: string,
): HTMLElement {
  const badge = el(doc, 'span', 'aw-bench-badge', label);
  badge.dataset.status = status;
  return badge;
}

export function createKpiCard(
  doc: Document,
  title: string,
  value: string,
  detail: string,
  status: 'ok' | 'warn' | 'over' | 'info',
  statusLabel: string,
): HTMLElement {
  const card = el(doc, 'article', 'aw-bench-kpi');
  const head = el(doc, 'div', 'aw-bench-kpi-head');
  head.append(el(doc, 'h3', 'aw-bench-kpi-title', title), statusBadge(doc, status, statusLabel));
  card.append(
    head,
    el(doc, 'p', 'aw-bench-kpi-value', value),
    el(doc, 'p', 'aw-bench-kpi-detail', detail),
  );
  return card;
}
