// Small readers of a note's text that the page needs too, without the YAML library.
import { splitWikilink } from './links.mjs';

const TAG_CHARS = String.raw`[^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^\x60{|}~\[\]\\\s]+`;
export const TAG = new RegExp(`(?<=^|\\s)#(${TAG_CHARS})`, 'gu');
export const isTag = (name) => /[^\d]/.test(name);

// The id of a block, `^id`, at the end of its text or on a line of its own.
export const BLOCK_ID = /(^|\s|\])\^([A-Za-z0-9-]{1,200})[ \t]*$/;

export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A text as an expression, with any white space between its words.
export const wordsPattern = (text) => text.split(/\s+/).map(escapeRegExp).join('\\s+');
export const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

const MARKERS = /^\s*(?:>\s*|#{1,6}\s+|[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+)+/;
export const plainLine = (line) => plainText(line.replace(MARKERS, ''));
export const plainText = (text) =>
  text
    .replace(/%%.*?%%/g, '')
    .replace(/\[\^[^\]\s]{1,200}\]/g, '')
    .replace(/!?\[\[([^[\]]{1,1000})\]\]/g, (_, inner) => splitWikilink(inner).text || inner)
    .replace(/!?\[([^[\]]{0,1000})\]\([^()\s]{0,1000}\)/g, '$1')
    .replace(/(\*\*|__|~~|==|`)/g, '')
    .replace(/(?<![\p{L}\p{N}\\])[*_](?=\S)|(?<=\S)[*_](?![\p{L}\p{N}])/gu, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .trim();

export function bodyOf({ text, bodyLine }) {
  let at = 0;
  for (let i = 1; i < bodyLine; i++) {
    at = text.indexOf('\n', at) + 1;
    if (!at) return '';
  }
  return text.slice(at);
}

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
