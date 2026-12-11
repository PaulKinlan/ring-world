let device, ctx, c2d, hostOff, ev = [], n = 0, tDraw = [], tCopy = [], tex;
const note = s => ev.push(`${n}: ${s}`);
self.onmessage = async (e) => { try {
  if (e.data.hostOff) { const a = await navigator.gpu.requestAdapter(); device = await a.requestDevice();
    device.lost.then(i => note('lost: ' + i.message)); device.onuncapturederror = x => note('unc: ' + x.error.message);
    hostOff = e.data.hostOff; c2d = hostOff.getContext('2d');
    ctx = e.data.mainOff.getContext('webgpu'); ctx.configure({ device, format: 'rgba8unorm' });
    tex = device.createTexture({ size: [512,384], format: 'rgba8unorm', usage: 0x1f });
    self.postMessage('ready'); return; }
  if (e.data.img) { n++;
    try { const t0 = performance.now(); c2d.fillStyle = "#112233"; c2d.fillRect(0,0,512,384); const t1 = performance.now();
      device.queue.copyExternalImageToTexture({ source: hostOff }, { texture: tex }, [512, 384]); const t2 = performance.now();
      tDraw.push(t1 - t0); tCopy.push(t2 - t1); } catch (err) { if (ev.length < 4) note(err.message); }
    const enc = device.createCommandEncoder(); const cur = ctx.getCurrentTexture();
    enc.beginRenderPass({ colorAttachments: [{ view: cur.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.3,0,0,1] }] }).end();
    enc.copyTextureToTexture({ texture: tex }, { texture: cur, origin: [100, 100] }, [512, 384]);
    device.queue.submit([enc.finish()]); return; }
  if (e.data.finish) { await device.queue.onSubmittedWorkDone();
    const buf = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: tex, origin: [10,10] }, { buffer: buf, bytesPerRow: 256 }, [1,1]); device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ); const pixel = Array.from(new Uint8Array(buf.getMappedRange()).slice(0,4));
    const st = a => { const s = a.slice(5).sort((x,y)=>x-y); return { n: a.length, median: s[s.length>>1], p95: s[Math.floor(s.length*.95)], max: s.at(-1) }; };
    self.postMessage({ received: n, draw2d: st(tDraw), copyExternal: st(tCopy), pixel, ev }); }
} catch (err) { note('top ' + err.message); if (e.data.finish) self.postMessage({ ev }); } };
