// Standalone DOM controller for the Ringworld & No Man's Sky Flight Showcase Launcher.
// Builds every node cleanly via `createElement` and `textContent` (safe DOM nodes only).
import {
  buildShowcaseUrl,
  RINGWORLD_SHOWCASE_PRESETS,
  SHOWCASE_MODIFIER_FLAGS,
  type ShowcasePreset,
  type ShowcaseTargetOrigin,
} from './presets.ts';

function el<K extends keyof HTMLElementTagNameMap>(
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

export interface ShowcaseUiHandle {
  stop(): void;
}

export function mountShowcaseLauncher(
  doc: Document,
  root: HTMLElement,
  defaultOrigin: ShowcaseTargetOrigin = 'https://arcward.app',
): ShowcaseUiHandle {
  let activeOrigin: ShowcaseTargetOrigin = defaultOrigin;
  const selectedExtras = new Set<string>();
  const cleanups: Array<() => void> = [];
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  const header = el(doc, 'header', 'showcase-panel');
  const title = el(
    doc,
    'h1',
    'showcase-title',
    'Arcward · Ringworld & No Man’s Sky Flight Showcase',
  );
  const subtitle = el(
    doc,
    'p',
    'showcase-sub',
    'Canonical @arcward/address one-click launchers for Niven Ringworld spectacles, No Man’s Sky starship flight passes, closed Option B cylinders, and Fist-of-God soaring.',
  );
  header.append(title, subtitle);

  const toolbar = el(doc, 'section', 'showcase-panel');
  toolbar.setAttribute('aria-label', 'Launch target and optional flight modifiers');

  const originRow = el(doc, 'div', 'showcase-row');
  const originLabel = el(doc, 'span', 'showcase-label', 'Launch target:');
  originRow.appendChild(originLabel);

  const origins: ReadonlyArray<{ label: string; value: ShowcaseTargetOrigin }> = [
    { label: 'Production (arcward.app)', value: 'https://arcward.app' },
    { label: 'Local Dev (localhost:5173)', value: 'http://localhost:5173' },
  ];
  const originButtons: Array<{ btn: HTMLButtonElement; value: ShowcaseTargetOrigin }> = [];

  const modRow = el(doc, 'div', 'showcase-row');
  const modLabel = el(doc, 'span', 'showcase-label', 'Append modifiers:');
  modRow.appendChild(modLabel);
  const modButtons: Array<{ btn: HTMLButtonElement; flag: string }> = [];

  const statusLine = el(doc, 'p', 'showcase-status', 'Ready — click Launch on any showcase card.');
  statusLine.setAttribute('aria-live', 'polite');

  const grid = el(doc, 'section', 'showcase-grid');
  grid.setAttribute('aria-label', 'Curated flight and megastructure presets');

  const cardBindings: Array<{
    preset: ShowcasePreset;
    launchLink: HTMLAnchorElement;
    urlCode: HTMLElement;
    copyBtn: HTMLButtonElement;
  }> = [];

  const refreshLinks = () => {
    for (const entry of originButtons) {
      entry.btn.setAttribute('aria-pressed', entry.value === activeOrigin ? 'true' : 'false');
    }
    for (const entry of modButtons) {
      entry.btn.setAttribute(
        'aria-pressed',
        selectedExtras.has(entry.flag) ? 'true' : 'false',
      );
    }
    for (const card of cardBindings) {
      const built = buildShowcaseUrl(card.preset, activeOrigin, selectedExtras);
      card.launchLink.href = built.href;
      card.urlCode.textContent = built.href;
    }
  };

  for (const item of origins) {
    const btn = el(doc, 'button', 'showcase-btn', item.label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', item.value === activeOrigin ? 'true' : 'false');
    const onClick = () => {
      activeOrigin = item.value;
      refreshLinks();
      statusLine.textContent = `Switched launch target to ${item.label}.`;
    };
    btn.addEventListener('click', onClick);
    cleanups.push(() => btn.removeEventListener('click', onClick));
    originButtons.push({ btn, value: item.value });
    originRow.appendChild(btn);
  }

  for (const mod of SHOWCASE_MODIFIER_FLAGS) {
    const btn = el(doc, 'button', 'showcase-chip', mod.label);
    btn.type = 'button';
    btn.title = mod.summary;
    btn.setAttribute('aria-pressed', 'false');
    const onClick = () => {
      if (selectedExtras.has(mod.flag)) selectedExtras.delete(mod.flag);
      else selectedExtras.add(mod.flag);
      refreshLinks();
      const action = selectedExtras.has(mod.flag) ? 'Added' : 'Removed';
      statusLine.textContent = `${action} +${mod.flag} across all showcase URLs.`;
    };
    btn.addEventListener('click', onClick);
    cleanups.push(() => btn.removeEventListener('click', onClick));
    modButtons.push({ btn, flag: mod.flag });
    modRow.appendChild(btn);
  }

  toolbar.append(originRow, modRow, statusLine);

  for (const preset of RINGWORLD_SHOWCASE_PRESETS) {
    const card = el(doc, 'article', 'showcase-card');

    const topMeta = el(doc, 'div', 'showcase-card-top');
    const cat = el(doc, 'span', 'showcase-category', preset.category);
    topMeta.appendChild(cat);
    for (const badgeText of preset.badges) {
      topMeta.appendChild(el(doc, 'span', 'showcase-badge', badgeText));
    }

    const cardTitle = el(doc, 'h2', 'showcase-card-title', preset.title);
    const cardSummary = el(doc, 'p', 'showcase-card-summary', preset.summary);

    const urlCode = el(doc, 'code', 'showcase-url');
    const actions = el(doc, 'div', 'showcase-actions');

    const launchLink = el(doc, 'a', 'showcase-launch', 'Launch Showcase');
    launchLink.target = '_blank';
    launchLink.rel = 'noopener noreferrer';

    const copyBtn = el(doc, 'button', 'showcase-btn', 'Copy URL');
    copyBtn.type = 'button';
    const onCopy = () => {
      const built = buildShowcaseUrl(preset, activeOrigin, selectedExtras);
      const nav = doc.defaultView?.navigator;
      if (nav?.clipboard?.writeText) {
        void nav.clipboard.writeText(built.href).then(
          () => {
            statusLine.textContent = `Copied canonical URL for ${preset.title}.`;
          },
          () => {
            statusLine.textContent = `Ready to copy: ${built.href}`;
          },
        );
      } else {
        statusLine.textContent = `Ready to copy: ${built.href}`;
      }
      copyBtn.textContent = 'Copied';
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyBtn.textContent = 'Copy URL';
      }, 1500);
    };
    copyBtn.addEventListener('click', onCopy);
    cleanups.push(() => copyBtn.removeEventListener('click', onCopy));

    actions.append(launchLink, copyBtn);
    card.append(topMeta, cardTitle, cardSummary);
    if (preset.hotkeys) {
      card.appendChild(el(doc, 'p', 'showcase-hotkeys', preset.hotkeys));
    }
    card.append(urlCode, actions);
    grid.appendChild(card);

    cardBindings.push({ preset, launchLink, urlCode, copyBtn });
  }

  refreshLinks();
  root.replaceChildren(header, toolbar, grid);

  return {
    stop() {
      if (copyTimer !== undefined) {
        clearTimeout(copyTimer);
        copyTimer = undefined;
      }
      for (const off of cleanups.splice(0)) off();
    },
  };
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    const defaultOrigin: ShowcaseTargetOrigin =
      document.location.hostname === 'localhost' || document.location.hostname === '127.0.0.1'
        ? 'http://localhost:5173'
        : 'https://arcward.app';
    mountShowcaseLauncher(document, root, defaultOrigin);
  }
}
