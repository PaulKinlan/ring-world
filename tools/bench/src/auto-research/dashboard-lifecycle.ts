// Client script and HTML panel fragments for WASM/JS lifecycle, residency & dist audit (#5636).
// Layer 8: zero external dependencies; uses safe DOM builders (`el`, `clearNode`) from dashboard shell.

export const LIFECYCLE_PANEL_HTML = `
    <section class="panel">
      <div class="panel-head">
        <h2>WASM / JS Lifecycle, Residency &amp; Dist Audit Scorecard</h2>
        <div id="lifecycle-badges" class="meta"></div>
      </div>
      <div id="lifecycle-cards" class="cards"></div>
      <div id="lifecycle-dist-meta" class="meta"></div>
      <table>
        <thead>
          <tr>
            <th>Module</th>
            <th>Residency &amp; Realms</th>
            <th class="num">Code</th>
            <th class="num">Desktop / Mobile RAM</th>
            <th class="num">Cold Boot</th>
            <th>SIMD Tier</th>
            <th class="num">Dist Occ</th>
            <th class="num">RAM/Code</th>
          </tr>
        </thead>
        <tbody id="lifecycle-body"></tbody>
      </table>
    </section>
`;

export const LIFECYCLE_CLIENT_SCRIPT = `
  function fmtMiB(bytes) {
    return (Number(bytes || 0) / (1024 * 1024)).toFixed(2) + ' MiB';
  }

  function appendLifecycleCard(parent, title, value, sub, tone) {
    const c = el('div', 'card ' + (tone || ''));
    c.appendChild(el('div', 'card-title', title));
    c.appendChild(el('div', 'card-value', value));
    c.appendChild(el('div', 'card-sub', sub));
    parent.appendChild(c);
  }

  function renderLifecycle() {
    const badges = document.getElementById('lifecycle-badges');
    const cards = document.getElementById('lifecycle-cards');
    const distMeta = document.getElementById('lifecycle-dist-meta');
    const tbody = document.getElementById('lifecycle-body');
    if (!badges || !cards || !distMeta || !tbody) return;
    clearNode(badges);
    clearNode(cards);
    clearNode(distMeta);
    clearNode(tbody);

    const lc = data.lifecycle;
    if (!lc) {
      badges.appendChild(el('span', 'pill', 'Lifecycle report omitted in snapshot'));
      const tr = el('tr');
      const td = el('td', 'kv-key', 'Run pnpm bench --lifecycle to populate module residency and dist/ audit metrics.');
      td.colSpan = 8;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    const relaxedViolations = Number(lc.relaxedSimdViolationCount || 0);
    badges.appendChild(el('span', relaxedViolations === 0 ? 'badge good' : 'badge bad',
      relaxedViolations === 0 ? '0 Relaxed SIMD violations' : relaxedViolations + ' Relaxed SIMD violations'));
    badges.appendChild(el('span', 'pill accent', 'Fixed-width v128: ' + Number(lc.fixedWidthSimdCount || 0)));
    badges.appendChild(el('span', Number(lc.unboundedMemoryCount || 0) === 0 ? 'pill' : 'badge warn',
      'Unbounded mem: ' + Number(lc.unboundedMemoryCount || 0)));

    appendLifecycleCard(cards, 'Repo WASM Modules', String(lc.totalWasmModules || 0),
      lc.totalRawWasmBytes + ' B raw (' + lc.totalGzipWasmBytes + ' B gz)', 'tone-good');
    appendLifecycleCard(cards, 'Desktop vs Mobile RAM',
      fmtMiB(lc.totalEstimatedResidentRamBytes) + ' / ' + fmtMiB(lc.totalEstimatedMobileResidentRamBytes),
      'Estimated worst-case linear memory across active realms',
      lc.totalEstimatedMobileResidentRamBytes <= 32 * 1024 * 1024 ? 'tone-good' : 'tone-warn');
    const dist = lc.distAudit || {};
    appendLifecycleCard(cards, 'Cold Compile + JS Parse',
      Number(lc.totalColdBootMs || 0).toFixed(2) + ' + ' + Number(dist.jsDistParseMs || 0).toFixed(2) + ' ms',
      'WASM cold compile/inst + dist/ V8 JS script parse', '');
    const dupFactor = Number(dist.wasmDistDuplicationFactor || 0);
    appendLifecycleCard(cards, 'Dist WASM Duplication',
      dist.available ? dupFactor.toFixed(2) + 'x' : 'n/a',
      dist.available
        ? (dist.totalEmbeddedWasmBlobs + ' blobs across ' + dist.totalJsChunks + ' JS chunks (' + Math.round(Number(dist.duplicatedWasmBase64Bytes || 0) / 1024) + ' KB wasted)')
        : 'Build @arcward/web to inspect dist/assets/*.js',
      !dist.available ? '' : dupFactor <= 1.05 ? 'tone-good' : 'tone-warn');

    if (dist.available) {
      distMeta.appendChild(el('span', 'pill', 'dist dir: ' + dist.distDir));
      distMeta.appendChild(el('span', 'pill', 'JS raw: ' + (Number(dist.totalJsRawBytes || 0) / 1024).toFixed(1) + ' KB'));
      distMeta.appendChild(el('span', 'pill', 'JS gzip: ' + (Number(dist.totalJsGzipBytes || 0) / 1024).toFixed(1) + ' KB'));
    }

    for (const m of lc.modules || []) {
      const tr = el('tr');
      const modTd = el('td');
      modTd.appendChild(el('div', 'mono', m.wasmPath));
      modTd.appendChild(el('div', 'kv-key', m.packageName));
      tr.appendChild(modTd);

      const realms = (m.threadRealms || []).join(', ') || 'none';
      tr.appendChild(el('td', '', m.residencyClass + ' (' + realms + ', D:' + m.threadFanOut + '/M:' + m.mobileThreadFanOut + ')'));
      tr.appendChild(el('td', 'num', m.binary.byteLength + ' B'));
      tr.appendChild(el('td', 'num', fmtMiB(m.estimatedResidentRamBytes) + ' / ' + fmtMiB(m.estimatedMobileResidentRamBytes)));
      tr.appendChild(el('td', 'num', Number(m.coldCost.coldTotalMs || 0).toFixed(2) + ' ms'));

      const simdTd = el('td');
      const tier = m.binary.simdTier || 'none';
      const hasRelaxed = Array.isArray(m.binary.relaxedSimdOpcodes) && m.binary.relaxedSimdOpcodes.length > 0;
      const simdTone = hasRelaxed ? 'bad' : tier === 'fixed-width-v128' ? 'good' : 'neutral';
      simdTd.appendChild(el('span', 'badge ' + simdTone, hasRelaxed ? 'RELAXED-SIMD' : tier));
      tr.appendChild(simdTd);

      tr.appendChild(el('td', 'num', String(m.distOccurrences || 0) + 'x'));
      tr.appendChild(el('td', 'num', Number(m.ramToCodeRatio || 0).toFixed(1) + 'x'));
      tbody.appendChild(tr);
    }
  }
`;
