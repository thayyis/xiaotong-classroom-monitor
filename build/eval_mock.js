await new Promise(r => setTimeout(r, 300));
const M = window.__MONITOR__;
M.mockFrame();
M.mockAlert('down');
M.mockAlert('look');
M.mockAlert('whisper');
await new Promise(r => setTimeout(r, 500));
return {
  events: M.state.events.length,
  counts: M.state.counts,
  tracks: M.state.tracks.size,
  banner: document.getElementById('bannerTitle').textContent,
  listItems: document.querySelectorAll('.alert-item').length,
  canvasW: document.getElementById('view').width,
  statTracks: document.getElementById('statTracks').textContent,
  statCheat: document.getElementById('statCheat').textContent,
  statLook: document.getElementById('statLook').textContent,
  statNormal: document.getElementById('statNormal').textContent,
  overlayHidden: document.getElementById('overlay').classList.contains('hidden')
};
