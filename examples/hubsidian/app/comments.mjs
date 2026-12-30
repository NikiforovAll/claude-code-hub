import { noteName } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { plural } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { containersOf, quoteOf, rangesIn } from './anchors.mjs';
import { root } from './api.mjs';
import { esc } from './markdown.mjs';
import { keys, read, write } from './storage.mjs';
import { threadsOf } from './threads.mjs';

const $ = (id) => document.getElementById(id);
const DRAFT_DAYS = 30;
const MAX_ITEMS = 50;
const MAX_PUSH = 60_000;
const MAX_QUOTE = 2000;

// `openNote(path, line)` shows a note. `headingAt(path, line)` gives the heading above a line.
export function setUpComments({ openNote, headingAt, toNote }) {
  const addon = globalThis.CckAddon.connect();
  const page = $('note');
  let state = null;
  let threads = [];
  // Not sent yet: {<id>: {note, heading, quote, line, text}}, and {<request>: {answer: true, thread, text}} for an answer.
  let drafts = {};
  let offline = false;
  let sending = false;
  let result = '';
  let current = null;
  let showDone = false;
  let marks = [];
  let picked = null;
  let pickedRange = null;

  const store = () => `hubsidian:${state.sessionId}:${state.record.addedAt}:${root}`;
  for (const key of keys('localStorage', 'hubsidian:')) {
    if (!(Date.now() - read('localStorage', key)?.at < DRAFT_DAYS * 864e5)) write('localStorage', key, null);
  }
  const written = () => Object.entries(drafts).filter(([, d]) => d.text.trim());
  const fresh = () => Object.entries(drafts).filter(([, d]) => !d.answer);
  function save() {
    const kept = written();
    const saved = write('localStorage', store(), kept.length ? { at: Date.now(), drafts: Object.fromEntries(kept) } : null);
    if (!saved && kept.length) result = 'The browser cannot keep this. Send it before you close the page';
  }

  const unsent = () => state.record.pushes.findLast((p) => !p.delivered);

  function items() {
    let size = 0;
    return written()
      .map(([id, { answer, thread, text, ...about }]) => (answer ? { action: 'answer', request: id, data: { comment: thread, text: text.trim() } } : { action: 'comment', data: { id, ...about, comment: text.trim() } }))
      .slice(0, MAX_ITEMS)
      .filter((i) => (size += new Blob([JSON.stringify(i)]).size + 1) <= MAX_PUSH);
  }

  const isDone = (t) => t.state === 'done' && !drafts[t.request];
  const LABEL = { sent: 'sent', reply: 'replied', done: 'done' };

  const editor = (id, label) => `<textarea data-key="text-${esc(id)}" data-draft="${esc(id)}" maxlength="4000" aria-label="${label}" placeholder="${label}"></textarea>`;
  const quote = ({ note, heading, quote: text }) => `<button class="quote" data-key="go"><span class="muted">${esc(note ? noteName(note) : 'Unknown comment')}${heading ? ` › ${esc(heading)}` : ''}</span>${text ? `<q>${esc(text)}</q>` : ''}</button>`;
  const card = (id, kind, inner) => `<li class="card ${kind}" data-card="${esc(id)}" aria-current="${id === current}">${inner}</li>`;

  function draftCard([id, d]) {
    return card(id, 'draft', `<span class="state">not sent</span>${quote(d)}${editor(id, 'Your comment')}<div class="acts"><button class="text" data-key="remove">Remove</button></div>`);
  }

  function threadCard(t) {
    const entries = t.entries.map((e) => `<p class="entry ${e.by}">${e.by === 'agent' ? `<b>${e.state === 'done' ? 'Done' : 'Agent'}</b> ` : ''}${esc(e.text)}</p>`).join('');
    const answer = drafts[t.request];
    const reply = answer ? `${editor(t.request, 'Your answer')}<div class="acts"><button class="text" data-key="remove-answer">Remove</button></div>` : t.request ? '<div class="acts"><button class="text strong" data-key="answer">Answer</button></div>' : '';
    return card(t.id, t.state, `<span class="state">${LABEL[t.state]}</span>${quote(t)}${entries}${reply}`);
  }

  function drawList() {
    const panel = $('comments');
    const active = panel.contains(document.activeElement) ? document.activeElement : null;
    const kept = active && { card: active.closest('[data-card]')?.dataset.card, key: active.dataset.key, at: active.selectionStart };
    const cards = fresh();
    const open = threads.filter((t) => !isDone(t));
    const done = threads.filter(isDone);
    panel.innerHTML = `<div class="panel-head"><h2>Comments</h2><button class="text" data-key="note">Comment on this note</button></div>
      ${cards.length + threads.length ? '' : '<p class="muted">Select text in the note to comment on it.</p>'}
      <ul>${cards.map(draftCard).join('')}${open.map(threadCard).join('')}</ul>
      ${done.length ? `<button class="text fold" data-key="fold" aria-expanded="${showDone}">${showDone ? 'Hide' : 'Show'} ${done.length} done</button>` : ''}
      ${showDone ? `<ul>${done.map(threadCard).join('')}</ul>` : ''}`;
    for (const box of panel.querySelectorAll('textarea')) box.value = drafts[box.dataset.draft].text;
    if (!kept) return;
    const next = (kept.card ? panel.querySelector(`[data-card="${CSS.escape(kept.card)}"]`) : panel)?.querySelector(`[data-key="${CSS.escape(kept.key ?? '')}"]`);
    next?.focus({ preventScroll: true });
    if (next?.matches('textarea')) next.setSelectionRange(kept.at, kept.at);
  }

  function drawFoot() {
    const count = items().length;
    const retry = !count && unsent();
    $('foot').hidden = !(count || retry || sending || result);
    $('send').hidden = !(count || retry);
    $('send').textContent = retry ? 'Try again' : `Send ${plural(count, 'comment')}`;
    $('send').disabled = sending || offline;
    $('state').textContent = sending ? 'Sending…' : offline ? 'The board is not available' : result || (retry ? 'Saved, but no session took it yet' : '');
    const total = threads.filter((t) => !isDone(t)).length + fresh().length;
    $('toggle').hidden = false;
    $('count').textContent = total || '';
    $('toggle').setAttribute('aria-label', total ? `Comments ${total}` : 'Comments');
  }

  function show(open) {
    $('comments').hidden = !open;
    $('toggle').setAttribute('aria-expanded', open);
  }

  // The marks in the text. A done comment has none.
  function mark() {
    marks = [];
    const all = [...fresh().map(([id, d]) => ({ id, ...d })), ...threads.filter((t) => !isDone(t) && t.note)];
    for (const [note, list] of Map.groupBy(all, (c) => c.note)) {
      for (const container of containersOf(page, note)) rangesIn(container, list).forEach((range, i) => range && marks.push({ id: list[i].id, range }));
    }
    CSS.highlights.set('comment', new Highlight(...marks.map((m) => m.range)));
    CSS.highlights.set('comment-current', new Highlight(...marks.filter((m) => m.id === current).map((m) => m.range)));
  }

  function draw() {
    if (!state) return;
    drawList();
    drawFoot();
    mark();
  }

  function select(id, { focus = false } = {}) {
    current = id;
    show(true);
    draw();
    const el = $('comments').querySelector(`[data-card="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
    if (focus) el?.querySelector('textarea')?.focus();
  }

  function start({ note, quote: text, line }) {
    for (const [id, d] of fresh()) if (!d.text.trim()) delete drafts[id];
    const id = `c${crypto.randomUUID().slice(0, 8)}`;
    drafts[id] = { note, heading: headingAt(note, line), quote: text.slice(0, MAX_QUOTE), line, text: '' };
    result = '';
    select(id, { focus: true });
  }

  async function send() {
    const out = items();
    const failed = unsent();
    sending = true;
    drawFoot();
    const r = out.length ? await addon.push(out) : await addon.deliver(failed.id);
    sending = false;
    if (r.ok) for (const { action, request, data } of out) {
      const [id, text] = action === 'answer' ? [request, data.text] : [data.id, data.comment];
      if (drafts[id]?.text.trim() === text) delete drafts[id];
    }
    save();
    result = !r.ok ? `Not sent: ${r.errors.map((e) => `${e.at} ${e.message}`.trim()).join('; ')}` : r.delivered ? (r.delivered === 'terminal' ? 'In the terminal: press Enter there to send it' : 'Sent') : '';
    draw();
  }

  function hideAdd() {
    picked = pickedRange = null;
    $('add').hidden = true;
  }
  function offerAdd() {
    const selection = getSelection();
    if (!state || offline || selection.isCollapsed || page.querySelector('.source') || !page.contains(selection.anchorNode)) return hideAdd();
    pickedRange = selection.getRangeAt(0);
    picked = quoteOf(pickedRange, page);
    if (!picked) return hideAdd();
    placeAdd();
  }
  function placeAdd() {
    const rects = pickedRange.getClientRects();
    const box = rects[rects.length - 1] ?? pickedRange.getBoundingClientRect();
    const main = $('main').getBoundingClientRect();
    const add = $('add');
    add.hidden = false;
    add.style.left = `${Math.max(main.left + 8, Math.min(box.right, main.right - add.offsetWidth - 12))}px`;
    add.style.top = `${Math.max(main.top + 8, Math.min(box.bottom + 6, main.bottom - add.offsetHeight - 8))}px`;
  }
  let offering = 0;
  document.addEventListener('selectionchange', () => {
    cancelAnimationFrame(offering);
    offering = requestAnimationFrame(offerAdd);
  });
  $('main').addEventListener('scroll', () => picked && placeAdd(), { passive: true });

  $('add').addEventListener('mousedown', (e) => e.preventDefault());
  $('add').addEventListener('click', () => {
    const about = picked;
    getSelection().removeAllRanges();
    hideAdd();
    if (about) start(about);
  });
  $('toggle').addEventListener('click', () => show($('comments').hidden));
  $('send').addEventListener('click', send);

  page.addEventListener('click', (e) => {
    if (e.target.closest('a, button, summary') || !getSelection().isCollapsed) return;
    const hit = marks.find((m) => [...m.range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    if (hit) select(hit.id);
  });

  $('comments').addEventListener('click', async (e) => {
    const { key } = e.target.closest('button')?.dataset ?? {};
    const id = e.target.closest('[data-card]')?.dataset.card;
    const thread = threads.find((t) => t.id === id);
    if (key === 'fold') showDone = !showDone;
    else if (key === 'note') return page.dataset.note && start({ note: page.dataset.note, quote: '', line: 0 });
    else if (key === 'remove') delete drafts[id];
    else if (key === 'remove-answer') delete drafts[thread.request];
    else if (key === 'answer') {
      drafts[thread.request] = { answer: true, thread: id, text: '' };
      return select(id, { focus: true });
    } else if (key === 'go') {
      const { note, line } = thread ?? drafts[id];
      current = id;
      if (note && !marks.some((m) => m.id === id)) await openNote(note, line);
      draw();
      marks.find((m) => m.id === id)?.range.startContainer.parentElement.scrollIntoView({ block: 'center' });
      return;
    } else return;
    save();
    draw();
  });
  $('comments').addEventListener('input', (e) => {
    const { draft } = e.target.dataset;
    if (!drafts[draft]) return;
    drafts[draft].text = e.target.value;
    result = '';
    save();
    drawFoot();
  });
  $('comments').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !$('send').disabled && items().length) send();
    if (e.key === 'Escape') toNote();
  });

  addon.onState((next) => {
    const same = state && next.sessionId === state.sessionId && next.record.addedAt === state.record.addedAt;
    if (same && next.record.rev === state.record.rev) return;
    state = next;
    threads = threadsOf(next.record);
    if (!same) {
      drafts = read('localStorage', store())?.drafts ?? {};
      result = '';
      current = null;
      show(threads.some((t) => !isDone(t)) || written().length > 0);
    }
    for (const [id, d] of Object.entries(drafts)) if (d.answer && !threads.some((t) => t.request === id)) delete drafts[id];
    draw();
  });
  addon.onAvailable((yes) => {
    offline = !yes;
    if (state) drawFoot();
  });

  return { mark: () => state && mark() };
}
