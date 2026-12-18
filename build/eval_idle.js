await new Promise((resolve) => {
  const t0 = Date.now();
  const timer = setInterval(() => {
    const m = window.__MONITOR__;
    if ((m && m.state.modelReady) || Date.now() - t0 > 25000) { clearInterval(timer); resolve(); }
  }, 150);
});
return {
  modelReady: !!(window.__MONITOR__ && window.__MONITOR__.state.modelReady),
  modelText: document.getElementById('modelText').textContent,
  camText: document.getElementById('camText').textContent,
  overlayVisible: !document.getElementById('overlay').classList.contains('hidden'),
  title: document.title
};
