let device, ctx, ev = [], n = 0, times = [], tex, mode;
const note = s => ev.push(`${n}: ${s}`);
self.onmessage = async (e) => { try {
  if (e.data.hostOff) { mode = e.data.mode; const a = await navigator.gpu.requestAdapter(); device = await a.requestDevice();
    device.lost.then(i => note('lost: ' + i.message)); device.onuncapturederror = x => note('unc: ' + x.error.message);
    e.data.hostOff.getContext('webgpu');
    if (mode === 'configure-host') e.data.hostOff.getContext('webgpu').configure({ device, format: 'rgba8unorm' });
    ctx = e.data.mainOff.getContext('webgpu'); if (mode !== 'noconf') ctx.configure({ device, format: 'rgba8unorm' }); self.other = device.createTexture({ size: [800,600], format: 'rgba8unorm', usage: 0x1f });
    tex = device.createTexture({ size: [512,384], format: 'rgba8unorm', usage: 0x1f });
    self.postMessage('ready'); return; }
  if (e.data.img) { n++;
    try { const t0 = performance.now(); device.queue.drawElementImageToTexture({ source: e.data.img }, { texture: tex, size: { width: 512, height: 384 } }); times.push(performance.now() - t0); } catch (err) { if (ev.length < 4) note(err.message); }
    // render main frame: copy screen texture into main canvas (stands in for the quad pass)
    const enc = device.createCommandEncoder(); const cur = (mode === 'noconf' || mode === 'confonly') ? self.other : ctx.getCurrentTexture();
    enc.beginRenderPass({ colorAttachments: [{ view: cur.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.3,0,0,1] }] }).end();
    if (mode !== 'nocopy') enc.copyTextureToTexture({ texture: tex }, { texture: cur, origin: [100, 100] }, [512, 384]);
    device.queue.submit([enc.finish()]); return; }
  if (e.data.finish) { await device.queue.onSubmittedWorkDone();
    const buf = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: tex, origin: [10,10] }, { buffer: buf, bytesPerRow: 256 }, [1,1]); device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ); const pixel = Array.from(new Uint8Array(buf.getMappedRange()).slice(0,4));
    const s = times.slice(5).sort((a,b)=>a-b);
    self.postMessage({ mode, received: n, drawn: times.length, median: s[s.length>>1], p95: s[Math.floor(s.length*.95)], max: s.at(-1), pixel, ev }); }
} catch (err) { note('top ' + err.message); if (e.data.finish) self.postMessage({ ev }); } };
