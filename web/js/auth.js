// True when built as a static web demo (e.g. GitHub Pages) with no local bridge or desktop server behind it.
const STATIC_WEB = !!document.querySelector('meta[name="agent-office-static"]');
// Office3D: /s/<id> is one client's office (its key comes in the link's #k=…); / is the lobby, where Nina welcomes visitors.
const O3D_SESSION = (/^\/s\/([A-Za-z0-9_-]{16,40})\/?$/.exec(location.pathname) || [])[1] || null;
const O3D_LOBBY = !O3D_SESSION && !STATIC_WEB;
// Always true: every page is served by the Office3D server, never by a local agent-office bridge. Code that checks it
// hides what a local bridge could do (open the visitor's own tools, show folders and checkouts).
const HOSTED_OFFICE = true;
// The office's key. It arrives once in the address, #k=… (the app's window, or the link the bridge prints) or a
// one-time #code=… (the app's "Open in browser"), is kept in this browser only, and leaves the address at once.
const officeAuth = (() => {
  const KEY = 'office3d:key:' + (O3D_SESSION || 'lobby'), hash = new URLSearchParams(location.hash.slice(1)), given = hash.get('k'), code = hash.get('code');
  let key = ''; try { key = localStorage.getItem(KEY) || ''; } catch (_) {}
  const keep = k => { key = k; try { localStorage.setItem(KEY, k); } catch (_) {} };
  if (given || code) history.replaceState(null, '', location.pathname + location.search);
  // A link pasted into an office tab that is already open changes only the fragment; start over to use it.
  addEventListener('hashchange', () => { if (/(^|&)(k|code)=/.test(location.hash.slice(1))) location.reload(); });
  if (given) keep(given);
  const ready = Promise.resolve();
  return {
    ready,
    fetch: (url, o = {}) => ready.then(() => fetch(url, { ...o, headers: key ? { ...o.headers, Authorization: 'Bearer ' + key } : o.headers })),
    protocols: () => key ? ['office3d', 'office3d.token.' + key] : ['office3d'],
    hasKey: () => !!key,
  };
})();
// Report page errors and the frame rate to the local server so they show up in its log (no-op on claude.ai or static web demo).
(() => {
  const report = data => { try { if (data.kind !== 'fps') console.warn('[office3d]', data); } catch (_) {} };
  addEventListener('error', e => report({ kind: 'error', message: e.message, at: `${e.filename}:${e.lineno}:${e.colno}` }));
  addEventListener('unhandledrejection', e => report({ kind: 'rejection', message: String(e.reason && e.reason.stack || e.reason) }));
  addEventListener('load', () => { let frames = 0; const t0 = performance.now(); const count = () => { frames++; if (performance.now() - t0 < 3000) requestAnimationFrame(count); else report({ kind: 'fps', fps: Math.round(frames / 3), webgl: !!document.createElement('canvas').getContext('webgl'), ua: navigator.userAgent }); }; requestAnimationFrame(count); });
})();
