// `light` or `dark`, as the board says, else as the system says.
export function currentTheme() {
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  if (scheme.includes('light') && scheme.includes('dark')) return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return scheme.includes('dark') ? 'dark' : 'light';
}

export function onTheme(fn) {
  addEventListener('theme', fn);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', fn);
}
