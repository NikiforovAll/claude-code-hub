// The board's frame may refuse the Clipboard API. The text is then copied the old way, and the selection of the user comes back.
export async function copyText(text) {
  if (await navigator.clipboard?.writeText(text).then(() => true, () => false)) return true;
  const selection = getSelection();
  const before = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  const el = Object.assign(document.createElement('span'), { textContent: text });
  el.style.cssText = 'position:fixed;top:0;opacity:0;white-space:pre;user-select:text';
  document.body.append(el);
  selection.selectAllChildren(el);
  const done = document.execCommand('copy');
  el.remove();
  selection.removeAllRanges();
  if (before) selection.addRange(before);
  return done;
}
