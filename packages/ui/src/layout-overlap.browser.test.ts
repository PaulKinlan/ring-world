import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { defaultCraftTelemetry } from './panels/craft/format.ts';
import { TOOL_DOCK_EVENT } from './panels/tool-dock/types.ts';
import { mountFake } from './test-mount.ts';
import { fakeState } from './testing.ts';

describe('HUD layout non-overlap invariants (#936)', () => {
  it('keeps expanded Performance HUD from overlapping Craft instruments and Privacy pill at 1280x720', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake({
      initial: fakeState({
        craft: {
          ...defaultCraftTelemetry('flycycle', false),
          mounted: true,
          speedMps: 35,
          velS: 35,
          altAglM: 1.8,
          energy: 0.9,
          airDensity: 1.18,
          effectiveG: 0.74,
        },
      }),
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
      telemetry: true,
    });

    // Open Perf HUD and populate many GPU passes + render phases so content exceeds 720px height.
    ui.toggleHud(true);
    const now = Date.now();
    ui.sink.write(
      [
        'gpu.sky',
        'gpu.atmosphere',
        'gpu.terrain',
        'gpu.water',
        'gpu.waterfalls',
        'gpu.trees',
        'gpu.groundcover',
        'gpu.clouds',
        'gpu.craft',
        'gpu.reflections',
        'gpu.tonemap',
        'render.encode',
        'render.read',
        'render.submit',
        'render.uniforms',
      ].map((name) => ({
        k: 'hist' as const,
        n: name,
        th: 'render' as const,
        t: now,
        count: 60,
        p50: 0.8,
        p95: 1.2,
        p99: 1.5,
        max: 2.0,
      })),
    );
    ui.flush();

    const perfEl = panel('perf-hud');
    const craftEl = panel('craft');
    const bottomRight = root.querySelector<HTMLElement>('.aw-bottom-right');
    expect(perfEl.hidden).toBe(false);
    expect(craftEl.hidden).toBe(false);
    expect(bottomRight).toBeTruthy();
    // The right column is capped above the bottom right corner one frame after it changes (#4827).
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

    const perfRect = perfEl.getBoundingClientRect();
    const brRect = bottomRight?.getBoundingClientRect();
    expect(brRect).toBeTruthy();
    expect(getComputedStyle(perfEl).overflowY).toBe('auto');
    expect(perfRect.bottom).toBeLessThanOrEqual((brRect?.top ?? 0) + 1);
  });

  it('keeps active Craft, Fly, lock instructions and expanded Privacy separate (#6894)', async () => {
    const { root, panel, ui } = mountFake({
      initial: fakeState({ mode: 'fly', craft: defaultCraftTelemetry('ship', false) }),
      setCraftTier: () => {},
      telemetry: true,
    });
    document.dispatchEvent(
      new CustomEvent(TOOL_DOCK_EVENT, { detail: { active: true, items: [] } }),
    );
    ui.flush();
    const privacy =
      panel('telemetry-notice').querySelector<HTMLButtonElement>('.aw-privacy-trigger');
    if (privacy?.getAttribute('aria-expanded') !== 'true') privacy?.click();
    const hint = root.querySelector<HTMLElement>('.aw-lock-hint');
    root.style.cssText = 'position:fixed;inset:0';
    if (!hint) throw new Error('Missing lock hint');
    hint.hidden = false;
    hint.classList.add('aw-show');
    for (const [w, h] of [
      [768, 432],
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.viewport(w, h);
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      const items = [
        panel('craft'),
        panel('mode'),
        panel('telemetry-notice'),
        panel('tool-dock'),
        hint,
      ];
      for (const [i, el] of items.entries()) {
        const a = el.getBoundingClientRect();
        expect.soft(a.height, el.className).toBeGreaterThan(0);
        for (const other of items.slice(i + 1)) {
          const b = other.getBoundingClientRect();
          expect
            .soft(
              a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
              `${w}: ${el.className} / ${other.className}`,
            )
            .toBe(true);
        }
      }
    }
  });

  it('positions pointer-lock hint below the Compass without overlap', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake();
    ui.flush();

    const compass = panel('compass');
    const lockHint = root.querySelector<HTMLElement>('.aw-lock-hint');
    expect(compass.hidden).toBe(false);
    expect(lockHint).toBeTruthy();
    if (lockHint) {
      lockHint.hidden = false;
      lockHint.classList.add('aw-show');
    }

    const cRect = compass.getBoundingClientRect();
    const hRect = lockHint?.getBoundingClientRect();
    expect(hRect).toBeTruthy();
    expect(hRect?.top ?? 0).toBeGreaterThanOrEqual(cRect.bottom - 1);
  });

  it('shifts bottom-center toast above audio-captions panel when captions are visible', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake();
    ui.flush();

    const captions = panel('audio-captions');
    const toast = root.querySelector<HTMLElement>('.aw-toast');
    expect(toast).toBeTruthy();

    captions.hidden = false;
    const toggle = document.createElement('button');
    toggle.className = 'aw-cap-toggle';
    toggle.textContent = 'Captions: On';
    captions.append(toggle);

    if (toast) {
      toast.textContent = 'Craft: Flycycle';
      toast.classList.add('aw-show');
    }

    const capRect = captions.getBoundingClientRect();
    const toastRect = toast?.getBoundingClientRect();
    expect(toastRect).toBeTruthy();
    expect(toastRect?.bottom ?? 9999).toBeLessThanOrEqual(capRect.top + 1);

    // Adding 1 and 2 live directional caption pills (.aw-cap-pill) must lift .aw-toast cleanly
    // above the taller caption stack (#3053), and hiding pills drops it back.
    const list = document.createElement('ul');
    list.className = 'aw-cap-list';
    const pill1 = document.createElement('li');
    pill1.className = 'aw-cap-pill';
    pill1.textContent = 'AHEAD · Shadow-edge stillness';
    const pill2 = document.createElement('li');
    pill2.className = 'aw-cap-pill';
    pill2.textContent = 'LEFT · Canyon wind echo';
    list.append(pill1);
    captions.prepend(list);

    const cap1Rect = captions.getBoundingClientRect();
    const toast1Rect = toast?.getBoundingClientRect();
    expect(toast1Rect?.bottom ?? 9999).toBeLessThanOrEqual(cap1Rect.top + 1);

    list.append(pill2);
    const cap2Rect = captions.getBoundingClientRect();
    const toast2Rect = toast?.getBoundingClientRect();
    expect(toast2Rect?.bottom ?? 9999).toBeLessThanOrEqual(cap2Rect.top + 1);

    pill1.hidden = true;
    pill2.hidden = true;
    expect(getComputedStyle(toast as HTMLElement).bottom).toBe('72px');
  });

  it('keeps stacked M2 bottom-left action panels clear of top-left controls-hint at 1280x720 (#1259)', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake();
    ui.flush();

    // Activate every in-flow M2 bottom-left action panel simultaneously alongside expanded
    // ring-picker and controls-hint (matching the full M2 combined-flags stack).
    const controlsHint = panel('controls-hint');
    controlsHint.hidden = false;
    for (const id of [
      'time',
      'mode',
      'thermals',
      'cairns',
      'artifacts',
      'echo-stones',
      'world-markings',
    ]) {
      const el = panel(id);
      el.hidden = false;
      if (el.childElementCount === 0) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = id;
        el.append(btn);
      }
    }

    const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
    const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
    expect(topLeft).toBeTruthy();
    expect(bottomLeft).toBeTruthy();
    if (!topLeft || !bottomLeft) return;

    const tlRect = topLeft.getBoundingClientRect();
    const blRect = bottomLeft.getBoundingClientRect();
    const hintRect = controlsHint.getBoundingClientRect();

    expect(getComputedStyle(bottomLeft).overflowY).toBe('auto');
    expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top);
    expect(hintRect.bottom).toBeLessThanOrEqual(blRect.top);
  });

  it('keeps expanded Performance HUD clear of Atlas, Cruise/Lock (.aw-iv2-pill), Privacy and Tools dock (.aw-p-tool-dock) at 1440x900', async () => {
    await page.viewport(1440, 900);
    const { root, panel, ui } = mountFake({ telemetry: true });
    root.style.width = '1440px';
    root.style.height = '900px';

    // Show Tools dock in top-right, Atlas in bottom-right, and mount .aw-iv2-pill (Cruise | Lock)
    // inside .aw-bottom-right alongside Privacy card (exact living-explore right-rail stack).
    const toolDock = panel('tool-dock');
    toolDock.hidden = false;
    if (toolDock.childElementCount === 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Tools /';
      btn.style.height = '38px';
      toolDock.append(btn);
    }

    const atlasEl = panel('atlas');
    atlasEl.hidden = false;
    if (atlasEl.childElementCount === 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Atlas 0 J';
      btn.style.height = '40px';
      atlasEl.append(btn);
    }

    const bottomRight = root.querySelector<HTMLElement>('.aw-bottom-right');
    expect(bottomRight).toBeTruthy();
    const iv2Pill = document.createElement('div');
    iv2Pill.className = 'aw-iv2-pill';
    iv2Pill.style.height = '44px';
    iv2Pill.style.flex = '0 0 auto';
    iv2Pill.textContent = 'Cruise (V) | Lock (L)';
    const privacyPanel = bottomRight?.querySelector('[data-panel="telemetry-notice"]');
    if (privacyPanel) {
      bottomRight?.insertBefore(iv2Pill, privacyPanel);
    } else {
      bottomRight?.append(iv2Pill);
    }

    ui.toggleHud(true);
    const now = Date.now();
    ui.sink.write(
      [
        'gpu.airglow',
        'gpu.alpine',
        'gpu.ambient',
        'gpu.anticrepuscular',
        'gpu.arch',
        'gpu.atmo-hifi',
        'gpu.atmosphere',
        'gpu.clouds',
        'gpu.contact',
        'gpu.groundcover',
        'gpu.reflections',
        'gpu.shadows',
        'gpu.sky',
        'gpu.terrain',
        'gpu.tonemap',
        'gpu.trees',
        'gpu.water',
        'gpu.waterfalls',
      ].map((name) => ({
        k: 'hist' as const,
        n: name,
        th: 'render' as const,
        t: now,
        count: 60,
        p50: 0.4,
        p95: 0.8,
        p99: 1.0,
        max: 1.2,
      })),
    );
    ui.flush();

    const perfEl = panel('perf-hud');
    const perfRect = perfEl.getBoundingClientRect();
    const brRect = bottomRight?.getBoundingClientRect();
    const atlasRect = atlasEl.getBoundingClientRect();
    expect(brRect).toBeTruthy();
    expect(getComputedStyle(perfEl).overflowY).toBe('auto');
    expect(perfRect.bottom).toBeLessThanOrEqual((brRect?.top ?? 0) + 1);
    expect(perfRect.bottom).toBeLessThanOrEqual(atlasRect.top + 1);
  });

  it('compacts and scrolls bottom-left rail cleanly when Time, Weather, Caves HUD, Survival, Pack and Gear stack at 1440x900 (#3346)', async () => {
    await page.viewport(1440, 900);
    const { root, panel, ui } = mountFake();
    root.style.width = '1440px';
    root.style.height = '900px';
    ui.flush();

    const controlsHint = panel('controls-hint');
    controlsHint.hidden = false;

    const stackSpecs: ReadonlyArray<readonly [string, number]> = [
      ['time', 110],
      ['weather-hud', 150],
      ['caves-hud', 96],
      ['survival', 142],
      ['inventory', 30],
      ['gear', 120],
    ];
    for (const [id, minHeightPx] of stackSpecs) {
      const el = panel(id);
      el.hidden = false;
      const collapseBtn = el.querySelector<HTMLButtonElement>('button.aw-collapse');
      if (collapseBtn?.getAttribute('aria-expanded') === 'false') collapseBtn.click();
      if (el.childElementCount === 0) {
        const box = document.createElement('div');
        box.style.minHeight = `${minHeightPx}px`;
        box.textContent = id;
        el.append(box);
      }
    }

    const uiEl = root.querySelector<HTMLElement>('.aw-ui');
    const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
    const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
    expect(uiEl).toBeTruthy();
    expect(topLeft).toBeTruthy();
    expect(bottomLeft).toBeTruthy();
    if (!uiEl || !topLeft || !bottomLeft) return;

    const tlRect = topLeft.getBoundingClientRect();
    const blRect = bottomLeft.getBoundingClientRect();
    const blStyle = getComputedStyle(bottomLeft);

    expect(blStyle.overflowY).toBe('auto');
    expect(blStyle.pointerEvents).toBe('auto');
    expect(blStyle.rowGap).toBe('5px');
    expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top + 1);
    expect(blRect.bottom).toBeLessThanOrEqual(900);
    expect(bottomLeft.scrollHeight).toBeGreaterThan(bottomLeft.clientHeight);

    // Scroll to the bottom of the rail so the final card (`gear`) is reachable inside the viewport.
    bottomLeft.scrollTop = bottomLeft.scrollHeight;
    const lastRect = panel('gear').getBoundingClientRect();
    expect(lastRect.bottom).toBeLessThanOrEqual(blRect.bottom + 1);

    // Pointer-lock mode releases pointer events on the rail cleanly.
    uiEl.classList.add('aw-locked');
    expect(getComputedStyle(bottomLeft).pointerEvents).toBe('none');
    uiEl.classList.remove('aw-locked');

    // Hiding every bottom-left panel restores pointer-events: none so the canvas stays clickable.
    for (const [id] of stackSpecs) panel(id).hidden = true;
    expect(getComputedStyle(bottomLeft).pointerEvents).toBe('none');
  });

  it('prevents flex-shrink crushing on non-.aw-panel docked tools (such as the ecology HUD) and excludes fixed audio-captions from bottom-left rail gating', async () => {
    await page.viewport(1440, 900);
    try {
      const { root, panel, ui } = mountFake();
      root.style.width = '1440px';
      root.style.height = '900px';
      ui.flush();

      const controlsHint = panel('controls-hint');
      controlsHint.hidden = false;

      const captions = panel('audio-captions');
      captions.hidden = false;
      if (captions.childElementCount === 0) {
        const capBtn = document.createElement('button');
        capBtn.type = 'button';
        capBtn.textContent = 'Captions: On';
        captions.append(capBtn);
      }

      const inFlowPanels: ReadonlyArray<readonly [string, number]> = [
        ['time', 120],
        // Walk / Fly / Craft and the tool panels live in the right column since #4827.
        ['field-journal', 40],
        ['weather-hud', 44],
        ['gear', 260],
      ];
      for (const [id, minHeightPx] of inFlowPanels) {
        const el = panel(id);
        el.hidden = false;
        if (el.childElementCount === 0) {
          const box = document.createElement('div');
          box.style.minHeight = `${minHeightPx}px`;
          box.textContent = id;
          el.append(box);
        }
      }

      const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
      const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
      expect(topLeft).toBeTruthy();
      expect(bottomLeft).toBeTruthy();
      if (!topLeft || !bottomLeft) return;

      // Append a non-.aw-panel docked tool matching `.aw-digging-hud` (or `.aw-eco-hud`).
      const digHud = document.createElement('section');
      digHud.className = 'aw-digging-hud';
      digHud.style.minHeight = '220px';
      digHud.textContent = 'Terrain Digging';
      bottomLeft.append(digHud);

      const tlRect = topLeft.getBoundingClientRect();
      const blRect = bottomLeft.getBoundingClientRect();
      const blStyle = getComputedStyle(bottomLeft);
      const digStyle = getComputedStyle(digHud);

      expect(digStyle.flexShrink).toBe('0');
      expect(blStyle.overflowX).toBe('hidden');
      expect(blStyle.overflowY).toBe('auto');
      expect(blStyle.rowGap).toBe('5px');
      expect(blStyle.pointerEvents).toBe('auto');
      expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top + 1);
      expect(blRect.bottom).toBeLessThanOrEqual(900);
      expect(bottomLeft.scrollHeight).toBeGreaterThan(bottomLeft.clientHeight);

      // Scrolling to the bottom brings the uncrushed docked tool cleanly inside the viewport.
      bottomLeft.scrollTop = bottomLeft.scrollHeight;
      const digRect = digHud.getBoundingClientRect();
      expect(digRect.height).toBeGreaterThanOrEqual(220);
      expect(digRect.bottom).toBeLessThanOrEqual(blRect.bottom + 1);

      // Hiding all .aw-panel cards while leaving only the non-.aw-panel tool keeps scrolling interactive.
      for (const [id] of inFlowPanels) panel(id).hidden = true;
      expect(getComputedStyle(bottomLeft).pointerEvents).toBe('auto');

      // Hiding the non-.aw-panel tool too leaves only fixed bottom-center audio-captions -> rail releases pointer-events.
      digHud.hidden = true;
      expect(getComputedStyle(bottomLeft).pointerEvents).toBe('none');

      // Mobile <= 640px preserves (0,3,0) specificity for .aw-panel max-width: 100% over .aw-panel.aw-p-telemetry-notice.
      await page.viewport(390, 844);
      root.style.width = '390px';
      root.style.height = '844px';
      const privacy = panel('telemetry-notice');
      privacy.hidden = false;
      expect(getComputedStyle(privacy).maxWidth).toBe('100%');
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });

  it('keeps expanded Performance HUD clear of Privacy when Saved Vistas drawer opens in Share at 1440x900', async () => {
    window.localStorage.clear();
    await page.viewport(1440, 900);
    try {
      const { root, panel, ui } = mountFake({ telemetry: true });
      root.style.width = '1440px';
      root.style.height = '900px';

      const toolDock = panel('tool-dock');
      toolDock.hidden = false;
      if (toolDock.childElementCount === 0) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Tools /';
        btn.style.height = '38px';
        toolDock.append(btn);
      }

      ui.toggleHud(true);
      const now = Date.now();
      ui.sink.write(
        [
          'gpu.ambient',
          'gpu.atmo-hifi',
          'gpu.clouds',
          'gpu.contact',
          'gpu.post',
          'gpu.prepass',
          'gpu.reflections',
          'gpu.resolve',
          'gpu.shadows',
          'gpu.terrain',
          'gpu.tonemap',
          'gpu.water',
        ].map((name) => ({
          k: 'hist' as const,
          n: name,
          th: 'render' as const,
          t: now,
          count: 60,
          p50: 0.4,
          p95: 0.8,
          p99: 1.0,
          max: 1.2,
        })),
      );
      ui.flush();

      // Open Saved Vistas drawer and save two vistas so the top-right share card expands.
      const bmToggle = root.querySelector<HTMLButtonElement>('[data-panel="share"] .aw-bm-toggle');
      const bmSave = root.querySelector<HTMLButtonElement>('[data-panel="share"] .aw-bm-save');
      expect(bmToggle).not.toBeNull();
      expect(bmSave).not.toBeNull();
      bmToggle?.click();
      bmSave?.click();
      ui.update({ dayFraction: 0.62 });
      ui.flush();
      bmSave?.click();

      const perfEl = panel('perf-hud');
      const privacyEl = panel('telemetry-notice');
      const perfRect = perfEl.getBoundingClientRect();
      const privacyRect = privacyEl.getBoundingClientRect();
      expect(getComputedStyle(perfEl).overflowY).toBe('auto');
      expect(perfRect.bottom).toBeLessThanOrEqual(privacyRect.top + 1);
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });

  it('keeps Perf HUD Copy JSON and High/Low tier buttons visible and clickable in Fly mode alongside Telemetry Notice (#5225)', async () => {
    window.localStorage.clear();
    const cases = [
      { width: 1280, height: 720, openPrivacyCard: true },
      { width: 1280, height: 720, openPrivacyCard: false },
      { width: 1440, height: 900, openPrivacyCard: true },
    ];
    try {
      for (const { width, height, openPrivacyCard } of cases) {
        window.localStorage.clear();
        await page.viewport(width, height);
        const { root, panel, ui } = mountFake({
          dev: true,
          telemetry: true,
          setQuality: () => {},
        });
        root.style.width = `${width}px`;
        root.style.height = `${height}px`;

        const toolDock = panel('tool-dock');
        toolDock.hidden = false;
        if (toolDock.childElementCount === 0) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = 'Tools /';
          btn.style.height = '38px';
          toolDock.append(btn);
        }

        const modeEl = panel('mode');
        const craftBar = document.createElement('div');
        craftBar.className = 'aw-bare-craft-bar';
        craftBar.style.cssText = 'display:flex;gap:4px;min-height:48px;';
        const suitBtn = document.createElement('button');
        suitBtn.type = 'button';
        suitBtn.textContent = 'Suit';
        craftBar.append(suitBtn);
        modeEl.append(craftBar);

        ui.update({ mode: 'fly' });
        ui.toggleHud(true);
        const now = Date.now();
        ui.sink.write(
          [
            'gpu.ambient',
            'gpu.clouds',
            'gpu.post',
            'gpu.prepass',
            'gpu.shadows',
            'gpu.terrain',
            'gpu.tonemap',
            'gpu.water',
          ].map((name) => ({
            k: 'hist' as const,
            n: name,
            th: 'render' as const,
            t: now,
            count: 60,
            p50: 0.4,
            p95: 0.8,
            p99: 1.0,
            max: 1.2,
          })),
        );
        ui.flush();

        const privacyEl = panel('telemetry-notice');
        const card = privacyEl.querySelector<HTMLElement>('.aw-privacy-card');
        if (openPrivacyCard) {
          if (card?.hidden) {
            privacyEl.querySelector<HTMLButtonElement>('.aw-privacy-trigger')?.click();
          }
          expect(card?.hidden).toBe(false);
        } else {
          if (card && !card.hidden) {
            privacyEl.querySelector<HTMLButtonElement>('[data-action="dismiss"]')?.click();
          }
          expect(card?.hidden).toBe(true);
        }
        ui.flush();
        await new Promise((r) => setTimeout(r, 40));

        const perfEl = panel('perf-hud');
        const modeRect = modeEl.getBoundingClientRect();
        const perfRect = perfEl.getBoundingClientRect();
        const privacyRect = privacyEl.getBoundingClientRect();
        expect(getComputedStyle(perfEl).overflowY).toBe('auto');
        expect(modeRect.bottom).toBeLessThanOrEqual(perfRect.top + 1);
        expect(perfRect.bottom).toBeLessThanOrEqual(privacyRect.top + 1);

        for (const sel of ['.aw-hud-copy', '[data-quality="high"]', '[data-quality="low"]']) {
          const btn = perfEl.querySelector<HTMLButtonElement>(sel);
          expect(btn, `${width}x${height} missing ${sel}`).not.toBeNull();
          if (!btn) continue;
          const r = btn.getBoundingClientRect();
          expect(r.height).toBeGreaterThan(16);
          expect(r.top).toBeGreaterThanOrEqual(perfRect.top - 1);
          expect(r.bottom).toBeLessThanOrEqual(perfRect.bottom + 1);
          const hit = document.elementFromPoint(
            Math.round(r.left + r.width / 2),
            Math.round(r.top + r.height / 2),
          );
          expect(hit === btn || btn.contains(hit)).toBe(true);
        }
        ui.destroy();
        root.remove();
      }
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });

  it('wraps compact launcher pills and keeps left column non-overlapping at 1280x720 with ring-of-the-day (#4980)', async () => {
    window.localStorage.clear();
    await page.viewport(1280, 720);
    try {
      const { root, panel, ui } = mountFake();
      root.style.width = '1280px';
      root.style.height = '720px';
      ui.flush();

      const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
      const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
      const controlsHint = panel('controls-hint');
      expect(topLeft && bottomLeft && controlsHint).toBeTruthy();
      if (!topLeft || !bottomLeft || !controlsHint) return;

      controlsHint.hidden = false;

      // Simulate #4970 TODAY'S RING card inside .aw-top-left after .aw-p-ring-picker.
      const rotd = document.createElement('section');
      rotd.className = 'aw-rotd';
      rotd.style.height = '108px';
      rotd.style.pointerEvents = 'auto';
      rotd.textContent = "Today's Ring";
      panel('ring-picker').after(rotd);

      // Activate time + all 6 single-pill launcher bars (cairns, artifacts, echo-stones,
      // fauna-guide, field-journal, flag-hub) with realistic hidden <style>/<dialog>/card children.
      panel('time').hidden = false;
      const pillSpecs = [
        ['cairns', 'Trail Cairns 0', true],
        ['artifacts', 'Artifacts 0/3 J', true],
        ['echo-stones', 'Echo-Stones 0/6 · F', true],
        ['fauna-guide', 'Fauna Guide 0/4', false],
        ['field-journal', 'Field Journal 0 · L', false],
        ['flag-hub', 'Flags (75)', false],
      ] as const;

      for (const [id, label, withHiddenCard] of pillSpecs) {
        const el = panel(id);
        el.hidden = false;
        el.replaceChildren();
        const styleEl = document.createElement('style');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        const bar = document.createElement('div');
        bar.append(btn);
        const dialog = document.createElement('dialog');
        el.append(styleEl, bar, dialog);
        if (withHiddenCard) {
          const arrival = document.createElement('div');
          arrival.hidden = true;
          arrival.textContent = 'Nearby';
          el.append(arrival);
        }
      }

      // Let ResizeObserver publish --aw-tl-h before checking final geometry.
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

      const tlRect = topLeft.getBoundingClientRect();
      const blRect = bottomLeft.getBoundingClientRect();
      const hintRect = controlsHint.getBoundingClientRect();
      const rotdRect = rotd.getBoundingClientRect();
      const timeRect = panel('time').getBoundingClientRect();
      const flagRect = panel('flag-hub').getBoundingClientRect();
      const cairnRect = panel('cairns').getBoundingClientRect();
      const artifactRect = panel('artifacts').getBoundingClientRect();

      expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top);
      expect(rotdRect.bottom).toBeLessThanOrEqual(blRect.top);
      expect(hintRect.bottom).toBeLessThanOrEqual(blRect.top);
      expect(timeRect.top).toBeGreaterThanOrEqual(blRect.top - 1);
      expect(blRect.bottom).toBeLessThanOrEqual(720);
      expect(flagRect.bottom).toBeLessThanOrEqual(720);
      expect(bottomLeft.scrollHeight).toBeLessThanOrEqual(bottomLeft.clientHeight + 1);
      // Single-pill launcher bars share a horizontal row rather than each claiming a whole row.
      expect(artifactRect.left).toBeGreaterThan(cairnRect.left);
      expect(Math.abs(artifactRect.top - cairnRect.top)).toBeLessThanOrEqual(4);

      // Opening an in-panel notification expands that panel back to a full row cleanly.
      const arrival = panel('cairns').querySelector<HTMLElement>('div[hidden]');
      expect(arrival).not.toBeNull();
      if (arrival) arrival.hidden = false;
      expect(panel('cairns').getBoundingClientRect().width).toBeGreaterThan(artifactRect.width);
      expect(topLeft.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        bottomLeft.getBoundingClientRect().top,
      );
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });

  it('caps and scrolls an overloaded top-left column above bottom-left at 1280x720 (#4980)', async () => {
    window.localStorage.clear();
    await page.viewport(1280, 720);
    try {
      const { root, panel, ui } = mountFake();
      root.style.width = '1280px';
      root.style.height = '720px';
      ui.flush();

      const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
      const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
      expect(topLeft && bottomLeft).toBeTruthy();
      if (!topLeft || !bottomLeft) return;

      panel('controls-hint').hidden = false;
      panel('time').hidden = false;

      // Simulate Tour + Orrery + Today's Ring pushing top-left well past 720px.
      const filler = document.createElement('section');
      filler.className = 'aw-panel aw-rotd';
      filler.style.height = '420px';
      filler.textContent = 'Tall left card';
      panel('ring-picker').after(filler);

      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

      const tlRect = topLeft.getBoundingClientRect();
      const blRect = bottomLeft.getBoundingClientRect();
      expect(getComputedStyle(topLeft).overflowY).toBe('auto');
      expect(topLeft.scrollHeight).toBeGreaterThan(topLeft.clientHeight);
      expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top);
      expect(blRect.bottom).toBeLessThanOrEqual(720);
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });

  for (const [w, h] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    it(`docks the five modal launcher pills out of bottom-left without overlapping Time or controls hint at ${w}x${h} (#5006)`, async () => {
      window.localStorage.clear();
      await page.viewport(w, h);
      try {
        const { root, panel, ui } = mountFake();
        root.style.width = `${w}px`;
        root.style.height = `${h}px`;
        ui.flush();

        const toolDock = panel('tool-dock');
        toolDock.hidden = false;
        const dockBtn = document.createElement('button');
        dockBtn.type = 'button';
        dockBtn.textContent = 'Tools /';
        dockBtn.style.height = '34px';
        toolDock.append(dockBtn);

        const controlsHint = panel('controls-hint');
        controlsHint.hidden = false;
        const timePanel = panel('time');
        timePanel.hidden = false;

        for (const id of [
          'cairns',
          'artifacts',
          'echo-stones',
          'fauna-guide',
          'field-journal',
          'flag-hub',
        ]) {
          const el = panel(id);
          el.hidden = false;
          el.replaceChildren();
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = id;
          el.append(btn);
        }

        const fiveDocked = [
          ['a11y-settings', 'aw-a11y-open', 'aw-a11y-dialog'],
          ['gear', 'aw-gear-open', 'aw-gear-dialog'],
          ['script-decoder', 'aw-decoder-open', 'aw-decoder-dialog'],
          ['transit-ride', 'aw-transit-open', 'aw-transit-dialog'],
          ['universe-chart', 'aw-uchart-open', 'aw-uchart-dialog'],
        ] as const;

        const dockedDialogs = new Map<string, HTMLDialogElement>();
        const dockedButtons = new Map<string, HTMLButtonElement>();
        for (const [id, openCls, dialogCls] of fiveDocked) {
          const el = panel(id);
          el.hidden = false;
          el.replaceChildren();
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = openCls;
          btn.textContent = id;
          const dlg = document.createElement('dialog');
          dlg.className = dialogCls;
          dlg.style.width = '320px';
          dlg.style.height = '220px';
          dlg.textContent = `${id} dialog`;
          el.append(btn, dlg);
          dockedButtons.set(id, btn);
          dockedDialogs.set(id, dlg);
          if (id === 'transit-ride') {
            const rideCard = document.createElement('div');
            rideCard.className = 'aw-transit-ride-card';
            rideCard.hidden = true;
            rideCard.textContent = 'Tube Cruise';
            el.append(rideCard);
          }
        }

        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        );

        const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
        const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
        expect(topLeft && bottomLeft).toBeTruthy();
        if (!topLeft || !bottomLeft) return;

        const tlRect = topLeft.getBoundingClientRect();
        const blRect = bottomLeft.getBoundingClientRect();
        const hintRect = controlsHint.getBoundingClientRect();
        const timeRect = timePanel.getBoundingClientRect();

        expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top);
        expect(hintRect.bottom).toBeLessThanOrEqual(timeRect.top);
        expect(blRect.bottom).toBeLessThanOrEqual(h + 1);
        for (const [id] of fiveDocked) {
          const r = panel(id).getBoundingClientRect();
          expect(r.width, `${id} resting width`).toBe(0);
          expect(r.height, `${id} resting height`).toBe(0);
        }

        // Opening one docked dialog renders it in top-layer while leaving its collapsed pill hidden.
        const gearDlg = dockedDialogs.get('gear');
        gearDlg?.showModal();
        const gearDlgRect = gearDlg?.getBoundingClientRect();
        expect(gearDlg?.open).toBe(true);
        expect(gearDlgRect?.width).toBeGreaterThan(100);
        expect(gearDlgRect?.height).toBeGreaterThan(100);
        expect(dockedButtons.get('gear')?.getBoundingClientRect().height).toBe(0);
        gearDlg?.close();

        // Active transit ride card appears cleanly without pushing into controls-hint.
        const rideCard = panel('transit-ride').querySelector<HTMLElement>('.aw-transit-ride-card');
        expect(rideCard).not.toBeNull();
        if (rideCard) rideCard.hidden = false;
        expect(panel('transit-ride').getBoundingClientRect().height).toBeGreaterThan(0);
        expect(dockedButtons.get('transit-ride')?.getBoundingClientRect().height).toBe(0);
        expect(controlsHint.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          bottomLeft.getBoundingClientRect().top,
        );
      } finally {
        window.localStorage.clear();
        await page.viewport(1280, 720);
      }
    });
  }

  it('keeps synchronous top-left controls-hint + ring-picker clear of bottom-left rail under wider/taller fallback font metrics (#5525)', async () => {
    await page.viewport(1440, 900);
    const { root, panel, ui } = mountFake();
    root.style.width = '1440px';
    root.style.height = '900px';

    // Simulate Linux headless sans-serif fallback metrics (wider glyph advance / taller line box)
    // forcing wrap/taller text before ResizeObserver publishes --aw-tl-h.
    const metricStyle = document.createElement('style');
    metricStyle.textContent = `
      .aw-ui {
        font-family: "Liberation Sans", "DejaVu Sans", sans-serif;
        letter-spacing: 0.03em;
      }
    `;
    root.append(metricStyle);
    ui.flush();

    panel('controls-hint').hidden = false;
    for (const [id, minHeightPx] of [
      ['time', 120],
      ['field-journal', 40],
      ['weather-hud', 44],
      ['gear', 260],
    ] as const) {
      const el = panel(id);
      el.hidden = false;
      if (el.childElementCount === 0) {
        const box = document.createElement('div');
        box.style.minHeight = `${minHeightPx}px`;
        box.textContent = id;
        el.append(box);
      }
    }

    const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
    const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
    expect(topLeft && bottomLeft).toBeTruthy();
    if (!topLeft || !bottomLeft) return;

    const tlRect = topLeft.getBoundingClientRect();
    const blRect = bottomLeft.getBoundingClientRect();
    expect(tlRect.bottom).toBeLessThanOrEqual(blRect.top + 1);
    expect(tlRect.bottom).toBeLessThanOrEqual(185);

    // Even when forced onto 3 lines by wider monospace fallback glyphs + taller line box,
    // --aw-lh-controls fallback clearance keeps synchronous blRect.top cleanly below topLeft.
    metricStyle.textContent = `
      .aw-ui {
        font-family: "Courier New", monospace;
        letter-spacing: 0.04em;
      }
      .aw-p-controls-hint .aw-hint-text {
        line-height: 1.45;
      }
    `;
    const forcedTl = topLeft.getBoundingClientRect();
    const forcedBl = bottomLeft.getBoundingClientRect();
    expect(forcedTl.bottom).toBeLessThanOrEqual(forcedBl.top + 1);
  });

  it('keeps bottom-left encounter card + time + expanded privacy card inside 390x844 mobile viewport with tall top rails (#6781)', async () => {
    window.localStorage.clear();
    await page.viewport(390, 844);
    try {
      const { root, panel, ui } = mountFake({ dev: false, telemetry: true, gpc: false });
      root.style.cssText = 'position:fixed;inset:0;width:390px;height:844px';

      // Tall top-left/top-right content (> 460px unconstrained) that previously pushed bottom rows off-screen.
      panel('ring-picker').hidden = false;
      const tallTop = document.createElement('section');
      tallTop.className = 'aw-panel';
      tallTop.style.minHeight = '420px';
      tallTop.textContent = 'tall-top-rail';
      root.querySelector('.aw-top-right')?.append(tallTop);

      const bottomLeft = root.querySelector<HTMLElement>('.aw-bottom-left');
      expect(bottomLeft).not.toBeNull();
      const timePanel = panel('time');
      timePanel.hidden = false;

      const encounterCard = document.createElement('section');
      encounterCard.className = 'aw-panel';
      encounterCard.dataset.role = 'test-encounter-card';
      encounterCard.style.minHeight = '176px';
      encounterCard.textContent = 'Encounter card with action buttons';
      bottomLeft?.insertBefore(encounterCard, timePanel);

      ui.flush();
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

      const privacyEl = panel('telemetry-notice');
      const card = privacyEl.querySelector<HTMLElement>('.aw-privacy-card');
      expect(card?.hidden).toBe(false);

      const topLeftRect = root.querySelector<HTMLElement>('.aw-top-left')?.getBoundingClientRect();
      const topRightRect = root
        .querySelector<HTMLElement>('.aw-top-right')
        ?.getBoundingClientRect();
      const privacyRect = privacyEl.getBoundingClientRect();
      const encounterRect = encounterCard.getBoundingClientRect();
      const timeRect = timePanel.getBoundingClientRect();

      expect(topLeftRect && topRightRect).toBeTruthy();
      expect(getComputedStyle(encounterCard).flexShrink).toBe('0');
      expect(getComputedStyle(privacyEl).flexShrink).toBe('0');
      expect(privacyRect.bottom).toBeLessThanOrEqual(encounterRect.top + 1);
      expect(encounterRect.bottom).toBeLessThanOrEqual(844);
      expect(timeRect.bottom).toBeLessThanOrEqual(844);
      expect(topRightRect?.bottom ?? 9999).toBeLessThanOrEqual(privacyRect.top + 1);
      expect(topLeftRect?.bottom ?? 9999).toBeLessThanOrEqual(privacyRect.top + 1);

      // Oversized > 260 px bottom-left stack (320 px encounter card + time) stays symmetrically
      // capped so bottom-left scrolls internally without overflowing upward into bottom-right.
      encounterCard.style.minHeight = '320px';
      ui.flush();
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

      const blRect = bottomLeft?.getBoundingClientRect();
      const tallPrivacyRect = privacyEl.getBoundingClientRect();
      const tallTopRightRect = root
        .querySelector<HTMLElement>('.aw-top-right')
        ?.getBoundingClientRect();
      const tallTopLeftRect = root
        .querySelector<HTMLElement>('.aw-top-left')
        ?.getBoundingClientRect();
      expect(blRect).toBeTruthy();
      expect(getComputedStyle(bottomLeft as HTMLElement).overflowY).toBe('auto');
      expect(blRect?.height ?? 9999).toBeLessThanOrEqual(261);
      expect(blRect?.bottom ?? 9999).toBeLessThanOrEqual(844);
      expect(tallPrivacyRect.bottom).toBeLessThanOrEqual((blRect?.top ?? 0) + 1);
      expect(tallTopRightRect?.bottom ?? 9999).toBeLessThanOrEqual(tallPrivacyRect.top + 1);
      expect(tallTopLeftRect?.bottom ?? 9999).toBeLessThanOrEqual(tallPrivacyRect.top + 1);

      ui.destroy();
      root.remove();
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });

  it('keeps top-left and top-right rails clear of the 50dvw centerline on narrow viewports (#6823)', async () => {
    window.localStorage.clear();
    try {
      for (const [w, h] of [
        [390, 844],
        [480, 800],
      ] as const) {
        await page.viewport(w, h);
        const { root, panel, ui } = mountFake({ dev: false });
        root.style.cssText = `position:fixed;inset:0;width:${w}px;height:${h}px`;
        panel('ring-picker').hidden = false;
        panel('controls-hint').hidden = false;
        panel('share').hidden = false;
        panel('time').hidden = false;
        ui.flush();
        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        );

        const topLeft = root.querySelector<HTMLElement>('.aw-top-left');
        const topRight = root.querySelector<HTMLElement>('.aw-top-right');
        expect(topLeft && topRight).toBeTruthy();
        const tlRect = (topLeft as HTMLElement).getBoundingClientRect();
        const trRect = (topRight as HTMLElement).getBoundingClientRect();
        expect(tlRect.right, `top-left stays left of center at ${w}x${h}`).toBeLessThanOrEqual(
          w * 0.5 - 2,
        );
        expect(trRect.left, `top-right stays right of center at ${w}x${h}`).toBeGreaterThanOrEqual(
          w * 0.5 + 2,
        );

        ui.destroy();
        root.remove();
      }
    } finally {
      window.localStorage.clear();
      await page.viewport(1280, 720);
    }
  });
});
