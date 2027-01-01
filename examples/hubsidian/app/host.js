addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.type !== 'cck-show:tokens') return;
  for (const [k, v] of Object.entries(e.data.tokens)) if (k.startsWith('--')) document.documentElement.style.setProperty(k, v);
  dispatchEvent(new Event('theme'));
});
globalThis.CckAddon.keys({ own: 'slash, comma, period, Q, E, S, J, K, up and down arrow', scroll: '#main' });
