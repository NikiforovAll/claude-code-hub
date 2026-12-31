// Runs before the modules: Excalidraw reads these when it loads.
window.EXCALIDRAW_ASSET_PATH = `${location.origin}/vendor/`;
window.EXCALIDRAW_EXPORT_SOURCE = 'claude-code-hub';
addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.type !== 'cck-show:tokens') return;
  for (const [k, v] of Object.entries(e.data.tokens)) if (k.startsWith('--')) document.documentElement.style.setProperty(k, v);
  dispatchEvent(new Event('theme'));
});
