onmessage = () => {
  let x = 0;
  const work = () => {
    performance.mark('fixture.worker.start');
    for (let i = 0; i < 2e6; i++) x += Math.sqrt(i);
    performance.measure('fixture.worker.work', 'fixture.worker.start');
    setTimeout(work, 50);
  };
  work();
  return x;
};
