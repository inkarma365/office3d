function connectLive() {
  document.body.classList.add('live'); setSpeed(1); setModeLine();
  let ws;
  try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/s/' + O3D_SESSION + '/ws', officeAuth.protocols()); }
  catch (_) { startDemo(); return; }
  const fallback = setTimeout(() => { if (!live.everConnected) { try { ws.close(); } catch (_) {} explainLocked(); } }, 8000);
  live.ws = ws;
  ws.onopen = () => { live.connected = live.everConnected = true; clearTimeout(fallback); setModeLine(); };
  ws.onmessage = m => { let msg; try { msg = JSON.parse(m.data); } catch (_) { return; }
    if (msg.type === 'snapshot') { onSnapshot(msg); o3dOffice(msg.office); } else if (msg.type === 'office') o3dOffice(msg.office); else if (msg.type === 'event') onLiveEvent(msg.event, false);
    else if (msg.type === 'karma') catKarmaMessage(msg.event); };   // a separate type, so the robot code never sees it
  ws.onclose = () => {
    clearTimeout(fallback);
    if (!live.everConnected) { explainLocked(); setTimeout(connectLive, 5000); return; }
    live.connected = false; onDisconnect(); setModeLine(); setTimeout(connectLive, 2000);
  };
}

// A server that answers but refuses this browser's key: say how to open the office with it.
function explainLocked() {
  if (live.lockedSaid) return; live.lockedSaid = true;
  officeAuth.fetch('/api/s/' + O3D_SESSION + '/auth').then(r => { if (r.status === 401) o3dLocked(); }).catch(() => {});
}
