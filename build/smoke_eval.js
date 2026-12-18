await new Promise((resolve) => {
  const t0 = Date.now();
  const timer = setInterval(() => {
    if (window.__SMOKE_DONE__ || Date.now() - t0 > 30000) { clearInterval(timer); resolve(); }
  }, 150);
});
return {
  title: document.title,
  log: document.getElementById('log').textContent,
  netlog: window.__NETLOG__
};
