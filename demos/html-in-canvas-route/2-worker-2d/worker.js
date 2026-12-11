let ctx, log = [], n = 0, times = [], mode;
self.onmessage = (e) => { try {
  if (e.data.off) { mode = '2d'; ctx = e.data.off.getContext('2d'); self.postMessage('ready'); return; }
  if (e.data.img) { n++; try { const t0 = performance.now(); ctx.drawElementImage(e.data.img, 0, 0); times.push(performance.now() - t0); } catch (err) { if (log.length < 3) log.push(err.message); } return; }
  if (e.data.finish) { const px = Array.from(ctx.getImageData(10,10,1,1).data); const s = times.slice(5).sort((a,b)=>a-b);
    self.postMessage({ mode, received: n, drawn: times.length, median: s[s.length>>1], p95: s[Math.floor(s.length*.95)], pixel: px, log }); }
} catch (err) { log.push('top ' + err.message); if (e.data.finish) self.postMessage({ log }); } };
