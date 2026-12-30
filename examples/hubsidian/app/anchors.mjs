import { wordsPattern } from '../plugin/plugins/hubsidian/lib/text.mjs';

// Text that a note hides from the reader must not go into a quote.
function isUnseen(el) {
  if (!el.matches('[style], [hidden], .keys')) return false;
  const { fontSize, color } = getComputedStyle(el);
  return !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || parseFloat(fontSize) < 5 || /^rgba\(.*, 0\)$|\/ 0\)$/.test(color);
}

// Finds a quote in the text of a note on the page. Spaces and line ends count as one space.
function textOf(container) {
  const nodes = [];
  const starts = [];
  let text = '';
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
    // Of a formula, only its TeX source counts.
    return node.matches('.properties, .notice, .diagram, .query, [data-note], .katex-html, .katex-mathml:not(.math *), semantics > :not(annotation)') || isUnseen(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });
  while (walker.nextNode()) {
    nodes.push(walker.currentNode);
    starts.push(text.length);
    text += walker.currentNode.data;
  }
  return { nodes, starts, text };
}

export const squash = (text) => text.replace(/\s+/g, ' ').trim();

const lineOf = (node) => Number((node.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest('[data-line]')?.dataset.line) || 0;

export function quoteOf(range, page) {
  const from = range.commonAncestorContainer;
  const container = (from.nodeType === Node.TEXT_NODE ? from.parentElement : from).closest('[data-note]');
  if (!container || !page.contains(container)) return null;
  const { nodes } = textOf(container);
  let quote = '';
  let first = null;
  for (const node of nodes) {
    if (!range.intersectsNode(node)) continue;
    const part = node.data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : undefined);
    if (part.trim()) first ??= node;
    quote += part;
  }
  return first && { note: container.dataset.note, quote: squash(quote), line: lineOf(first) };
}

// The ranges of `quotes`, each {quote, line}, in one container. Of equal texts, the one nearest to the line wins.
export function rangesIn(container, quotes) {
  const { nodes, starts, text } = textOf(container);
  const nodeAt = (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  return quotes.map(({ quote, line }) => {
    if (!quote) return null;
    const pattern = new RegExp(wordsPattern(quote), 'g');
    let best = null;
    for (let found = pattern.exec(text), n = 0; found && n < 500; found = pattern.exec(text), n++) {
      const away = Math.abs(lineOf(nodes[nodeAt(found.index)]) - line);
      if (!best || away < best.away) best = { away, start: found.index, end: found.index + found[0].length };
    }
    if (!best) return null;
    const range = new Range();
    const [a, b] = [nodeAt(best.start), nodeAt(best.end - 1)];
    range.setStart(nodes[a], best.start - starts[a]);
    range.setEnd(nodes[b], best.end - starts[b]);
    return range;
  });
}
