import { noteName } from '../plugin/plugins/hubsidian/lib/links.mjs';
import { esc, plural } from '../plugin/plugins/hubsidian/lib/text.mjs';
import { quoteOf, rangesIn } from './anchors.mjs';
import { post, root } from './api.mjs';
import { addon } from './board.mjs';
import { keys, read, write } from './storage.mjs';
import { commentsIn, isToAnswer, MAX_IDS, splitByVault, threadsOf } from './threads.mjs';
import { vaultId, vaultName } from './vault-path.mjs';

const $ = (id) => document.getElementById(id);
const DRAFT_DAYS = 30;
// The board takes 50 in one send, and the first is the vault.
const MAX_COMMENTS = 49;
const MAX_PUSH = 60_000;
const MAX_QUOTE = 2000;
const LONG = 300;
const MAX_OTHERS = 3;
const SEND_KEY = /Mac/.test(navigator.platform) ? '⌘ Enter' : 'Ctrl+Enter';

// `openNote(path, line)` shows a note. `headingAt(path, line)` gives the heading above a line. `hasNote(path)` tells if the vault has it.
export function setUpComments({ openNote, headingAt, toNote, hasNote }) {
  const page = $('note');
  let state = null;
  let threads = [];
  let elsewhere = [];
  // Not sent yet: {<id>: {note, heading, quote, line, text}}, and {<request>: {answer: true, thread, text}} for an answer.
  let drafts = {};
  let offline = false;
  let sending = false;
  let result = '';
  let current = null;
  // The open folds, `done` and `resolved`.
  const unfolded = new Set();
  // The delete button that the user clicked once, as {card, ids}. A second click deletes these comments.
  let armed = null;
  let showOthers = false;
  let marks = [];
  // The list is about this note. `placed` has the comments whose words are on the page, and `lost` the notes that are not in
  // the vault but whose comments the user asked for.
  let here = null;
  let placed = new Set();
  let lost = new Set();
  let drawn = '';
  let picked = null;
  // The card that had the focus when it was sent. It takes the focus back when the board shows it as sent.
  let refocus = null;
  let pickedRange = null;

  const stores = () => `hubsidian:${state.sessionId}:${state.record.addedAt}:`;
  const store = () => stores() + vaultId(root);
  for (const key of keys('localStorage', 'hubsidian:')) {
    if (!(Date.now() - read('localStorage', key)?.at < DRAFT_DAYS * 864e5)) write('localStorage', key, null);
  }
  const withText = (list) => Object.entries(list).filter(([, d]) => d.text.trim());
  const written = () => withText(drafts);
  // The comments that drafts belong to.
  const idsOf = (list) => list.map(([id, d]) => d.thread ?? id);
  // The unsent comments of this session in other vaults, as [id, vault].
  const otherDrafts = () => keys('localStorage', stores()).filter((key) => key !== store()).flatMap((key) => {
    const saved = read('localStorage', key);
    return idsOf(withText(saved?.drafts ?? {})).map((id) => [id, saved?.vault ?? key.slice(stores().length)]);
  });
  const isShown = (id, note = '') => note === here || id === current || placed.has(id) || lost.has(note);
  const fresh = () => Object.entries(drafts).filter(([, d]) => !d.answer);
  const freshHere = () => fresh().filter(([id, d]) => isShown(id, d.note));
  const threadsHere = () => threads.filter((t) => isShown(t.id, t.note));
  const isSendable = ([id, d]) => {
    if (!d.answer) return isShown(id, d.note);
    const thread = threads.find((t) => t.id === d.thread);
    return !!thread && !thread.resolved && isShown(thread.id, thread.note);
  };
  function save() {
    const kept = written();
    const saved = write('localStorage', store(), kept.length ? { at: Date.now(), vault: root, drafts: Object.fromEntries(kept) } : null);
    if (!saved && kept.length) result = 'The browser cannot keep this. Send it before you close the page';
    tellDrafts();
  }

  // The number on the tab counts the drafts too, and only this page has them. So the record gets the ids of the comments
  // with unsent text: when one gets its first text or loses its last, never at each key. `known` is what the record has when
  // the page opens it. Other changes of the record write nothing, or two windows would go on correcting each other.
  let told = '';
  function tellDrafts(known) {
    const mine = idsOf(written());
    if (!known && mine.join() === told) return;
    told = mine.join();
    const ids = [...new Set([...mine, ...otherDrafts().map(([id]) => id)])].slice(0, MAX_IDS);
    if (known && ids.length === known.length && ids.every((id) => known.includes(id))) return;
    post('drafts', { session: state.sessionId, addedAt: state.record.addedAt, ids }).catch(() => {});
  }

  const isIn = (list, id) => !!state.record.data?.[list]?.includes(id);
  const isResolved = (id) => isIn('resolved', id);
  const isAway = (id) => isResolved(id) || isIn('deleted', id);
  const unsent = () => state.record.pushes.findLast((p) => !p.delivered && !commentsIn(p).every(isAway));

  function items(only) {
    let size = 0;
    return written()
      .filter((entry) => isSendable(entry) && (!only || entry[0] === only))
      .map(([id, { answer, thread, text, ...about }]) => (answer ? { action: 'answer', request: id, data: { comment: thread, text: text.trim() } } : { action: 'comment', data: { id, ...about, comment: text.trim() } }))
      .slice(0, MAX_COMMENTS)
      .filter((i) => (size += new Blob([JSON.stringify(i)]).size + 1) <= MAX_PUSH);
  }

  const isDone = (t) => !t.resolved && t.state === 'done' && !drafts[t.request];
  const isOpen = (t) => !t.resolved && !isDone(t);
  const doneHere = () => threadsHere().filter(isDone);
  const resolvedHere = () => threadsHere().filter((t) => t.resolved);
  const LABEL = { sent: 'Sent', waiting: 'Waiting', reply: 'Replied', done: 'Done' };

  const editor = (id, label) => `<textarea data-key="text-${esc(id)}" data-draft="${esc(id)}" maxlength="4000" aria-label="${label}" placeholder="${label}"></textarea>`;
  const placeOf = ({ note, heading }) => (!note ? 'Unknown comment' : note === here && heading ? heading : [noteName(note), heading].filter(Boolean).join(' › '));
  const about = ({ quote: text, ...where }, state) => `<button class="about" data-key="go"><span class="from"><span class="place">${esc(placeOf(where))}</span><span class="state">${state}</span></span>${text ? `<q>${esc(text)}</q>` : ''}</button><p class="gone" hidden></p>`;
  const quiet = (key, label, title) => `<button class="text quiet" data-key="${key}" title="${title}">${label}</button>`;
  const SEND = `<button class="text strong" data-key="send">Send<kbd>${SEND_KEY}</kbd></button>`;
  const RESOLVE = quiet('resolve', 'Resolve', 'This comment needs nothing more. You can reopen it');
  const acts = (...buttons) => `<div class="acts">${buttons.join('')}</div>`;
  const card = (id, kind, inner) => `<li class="card ${kind}" data-card="${esc(id)}" aria-current="${id === current}">${inner}</li>`;

  function draftCard([id, d]) {
    return card(id, 'draft', `${about(d, 'Not sent')}${editor(id, 'Your comment')}${acts(SEND, quiet('remove', 'Remove', 'Delete this comment'))}`);
  }

  function threadCard(t) {
    const replied = t.entries.some((e) => e.by === 'agent');
    const long = (e) => replied && e.by === 'user' && e.text.length > LONG;
    const entries = t.entries.map((e) => `<p class="entry ${e.by} ${e.state ?? ''} ${long(e) ? 'long' : ''}">${e.by === 'agent' ? `<b>${e.state === 'done' ? 'Done' : 'Agent'}</b>` : ''}${esc(e.text)}</p>${long(e) ? '<button class="text all" data-key="go">Show all</button>' : ''}`).join('');
    if (t.resolved) return card(t.id, 'resolved', `${about(t, 'Resolved')}${entries}${acts(quiet('reopen', 'Reopen', 'Put this comment on the list again'), quiet('delete', 'Delete forever', 'Delete this comment and its answers. You cannot undo it'))}`);
    const answer = drafts[t.request];
    const reply = answer
      ? `${editor(t.request, 'Your answer')}${acts(SEND, quiet('remove-answer', 'Remove', 'Delete your answer'), RESOLVE)}`
      : acts(t.request ? '<button class="text strong" data-key="answer">Answer</button>' : '', RESOLVE);
    return card(t.id, answer ? 'answering' : t.state, `${about(t, answer ? 'Answer not sent' : LABEL[t.state])}${entries}${reply}`);
  }

  // What waits for the user on other notes, as [note, {unsent, replies, sent}]. A note that is gone also has the sent ones, because nothing else leads to them.
  function others() {
    const notes = new Map();
    const add = (note = '', kind) => {
      if (!notes.has(note)) notes.set(note, { unsent: 0, replies: 0, sent: 0 });
      notes.get(note)[kind]++;
    };
    for (const [id, d] of written()) if (!d.answer && !isShown(id, d.note)) add(d.note, 'unsent');
    for (const t of threads) {
      if (!isOpen(t) || isShown(t.id, t.note)) continue;
      if (drafts[t.request]?.text.trim()) add(t.note, 'unsent');
      else if (isToAnswer(t)) add(t.note, 'replies');
      else if (!t.note || !hasNote(t.note)) add(t.note, 'sent');
    }
    return [...notes];
  }

  function othersHtml() {
    const list = others();
    if (!list.length) return '';
    const isLong = list.length > MAX_OTHERS;
    const row = ([note, { unsent, replies, sent }]) => `<li><button class="text" data-key="other:${esc(note)}" title="${esc(note)}"><b>${esc(note ? noteName(note) : 'Unknown comments')}</b><span>${[unsent && `${unsent} not sent`, replies && `${replies} to answer`, sent && `${sent} sent`].filter(Boolean).join(', ')}</span></button></li>`;
    const head = isLong ? `<button class="text fold" data-key="others" aria-expanded="${showOthers}"><i></i>Comments on ${list.length} other notes</button>` : '<h3>On other notes</h3>';
    return `<div class="others">${head}${isLong && !showOthers ? '' : `<ul>${list.map(row).join('')}</ul>`}</div>`;
  }

  function drawList() {
    const panel = $('comments');
    const away = [...new Map([...elsewhere.map((t) => [t.id, t.vault]), ...otherDrafts().filter(([id]) => !isAway(id))]).values()];
    const active = panel.contains(document.activeElement) ? document.activeElement : null;
    const kept = active && { card: cardIdOf(active), key: active.dataset.key, at: active.selectionStart };
    const cards = freshHere();
    const open = threadsHere().filter(isOpen);
    const [done, resolved] = [doneHere(), resolvedHere()];
    const folded = (list, key, label, button) => (list.length ? `<div class="fold-row"><button class="text fold" data-key="${key}" aria-expanded="${unfolded.has(key)}"><i></i>${label} ${list.length}</button>${button}</div>${unfolded.has(key) ? `<ul>${list.map(threadCard).join('')}</ul>` : ''}` : '');
    panel.innerHTML = `<div class="panel-head"><h2>Comments</h2><button class="text" data-key="note">Comment on this note</button></div>
      ${cards.length + open.length + done.length + resolved.length ? '' : '<p class="muted">Select text in the note to comment on it.</p>'}
      <ul>${cards.map(draftCard).join('')}${open.map(threadCard).join('')}</ul>
      ${folded(done, 'done', 'Done', quiet('resolve-done', 'Resolve all done', 'The done comments need nothing more. You can reopen them'))}
      ${folded(resolved, 'resolved', 'Resolved', unfolded.has('resolved') ? quiet('delete-all', 'Delete all', 'Delete these comments and their answers. You cannot undo it') : '')}
      ${othersHtml()}
      ${away.length ? `<p class="muted">${plural(away.length, 'comment')} in ${esc([...new Set(away.map(vaultName))].join(', '))}</p>` : ''}`;
    for (const box of panel.querySelectorAll('textarea')) box.value = drafts[box.dataset.draft].text;
    drawArmed();
    if (!kept) return;
    const home = kept.card ? cardOf(kept.card) : panel;
    const next = home?.querySelector(`[data-key="${CSS.escape(kept.key ?? '')}"]`) ?? (kept.card && home?.querySelector('.about'));
    next?.focus({ preventScroll: true });
    if (next?.matches('textarea')) next.setSelectionRange(kept.at, kept.at);
  }

  // A push goes out whole, so the text tells what else is in it.
  function retryText(push) {
    const ids = [...new Set(commentsIn(push))];
    const resolved = ids.filter(isResolved).length;
    const away = ids.filter((id) => !isAway(id) && !threadsHere().some((t) => t.id === id)).length;
    const also = [away && `${plural(away, 'comment')} on other notes`, resolved && plural(resolved, 'resolved comment')].filter(Boolean).join(' and ');
    return `Saved, but no session took it yet${also ? `. Try again also sends ${also}` : ''}`;
  }

  function drawFoot() {
    const count = items().length;
    const retry = !count && unsent();
    const open = threadsHere().filter(isOpen);
    const having = (is) => open.filter((t) => is(t) && !drafts[t.request]).length;
    const [replies, sent] = [having(isToAnswer), having((t) => t.state === 'sent')];
    const progress = $('comments').hidden ? '' : [replies && `${replies} to answer`, sent && `${sent} sent`].filter(Boolean).join(', ');
    const message = sending ? 'Sending…' : offline ? 'The board is not available' : result || (retry ? retryText(retry) : '');
    $('foot').hidden = !(count || retry || sending || result || progress);
    $('send').hidden = !(count || retry);
    $('send').disabled = sending || offline;
    $('send').innerHTML = `${retry ? 'Try again' : count > 1 ? `Send all ${count}` : 'Send 1 comment'}${$('send').disabled ? '' : `<kbd>${SEND_KEY}</kbd>`}`;
    for (const button of $('comments').querySelectorAll('[data-key=send]')) button.disabled = sending || offline || !drafts[draftOf(button)]?.text.trim();
    $('state').textContent = message || progress;
    $('state').classList.toggle('muted', !message);
    $('state').classList.toggle('quiet', !message && !replies);
    const total = open.length + freshHere().length;
    $('toggle').hidden = false;
    $('count').textContent = total || '';
    $('toggle').setAttribute('aria-label', total ? `Comments ${total}` : 'Comments');
  }

  function show(open) {
    $('comments').hidden = !open;
    $('toggle').setAttribute('aria-expanded', open);
    drawFoot();
  }
  const cardOf = (id) => $('comments').querySelector(`[data-card="${CSS.escape(id)}"]`);

  const cardIdOf = (el) => el.closest('[data-card]')?.dataset.card;
  const draftOf = (el) => el.closest('[data-card]').querySelector('textarea').dataset.draft;

  // Finds the comments in the open note and in what it embeds. A done or resolved comment has no mark, and
  // the open note is not searched for a resolved one that is folded away.
  function locate() {
    if (here !== (page.dataset.note ?? null)) {
      here = page.dataset.note ?? null;
      current = null;
      result = '';
      lost.clear();
    }
    marks = [];
    placed = new Set();
    const byNote = Map.groupBy([...fresh().map(([id, d]) => ({ id, ...d })), ...threads], (c) => c.note);
    for (const container of [page, ...page.querySelectorAll('[data-note]')]) {
      const list = byNote.get(container.dataset.note)?.filter((c) => !c.resolved || container !== page || unfolded.has('resolved'));
      if (list) rangesIn(container, list).forEach((range, i) => {
        if (!range) return;
        placed.add(list[i].id);
        if (!list[i].entries || isOpen(list[i])) marks.push({ id: list[i].id, range });
      });
    }
  }

  function goneText({ note, quote }, id) {
    if (note && !hasNote(note)) return 'This note is not in the vault any more.';
    return quote && !placed.has(id) ? 'The note does not have these words any more.' : '';
  }

  function paint() {
    for (const el of $('comments').querySelectorAll('[data-card]')) {
      const id = el.dataset.card;
      const text = goneText(drafts[id] ?? threads.find((t) => t.id === id), id);
      Object.assign(el.querySelector('.gone'), { textContent: text, hidden: !text });
    }
    CSS.highlights.set('comment', new Highlight(...marks.map((m) => m.range)));
    CSS.highlights.set('comment-current', new Highlight(...marks.filter((m) => m.id === current).map((m) => m.range)));
  }

  function draw() {
    if (!state) return;
    locate();
    drawList();
    drawFoot();
    paint();
    drawn = listed();
  }

  // What the list holds, to leave the text that the user types alone when a changed note does not change the list.
  const listed = () => JSON.stringify([here, threads, elsewhere, freshHere().map(([id]) => id), threadsHere().map((t) => t.id), others()]);
  function mark() {
    if (!state) return;
    locate();
    if (listed() === drawn) paint();
    else draw();
  }

  function select(id, { focus = false } = {}) {
    current = id;
    show(true);
    draw();
    const el = cardOf(id);
    el?.scrollIntoView({ block: 'nearest' });
    if (focus) el?.querySelector('textarea')?.focus();
  }

  const focusCard = (id) => cardOf(id)?.querySelector('.about').focus({ preventScroll: true });

  async function openComment(id) {
    const { note, line } = drafts[id] ?? threads.find((t) => t.id === id);
    if (note && hasNote(note) && !marks.some((m) => m.id === id)) await openNote(note, line);
    current = id;
    draw();
    cardOf(id)?.scrollIntoView({ block: 'nearest' });
    marks.find((m) => m.id === id)?.range.startContainer.parentElement.scrollIntoView({ block: 'center' });
  }

  async function openOther(note) {
    const isThere = (item) => (item.note ?? '') === note;
    const waits = threads.filter((t) => isOpen(t) && isThere(t));
    const id = (waits.find((t) => t.request) ?? { id: written().find(([, d]) => !d.answer && isThere(d))?.[0] ?? waits[0]?.id }).id;
    if (!note || !hasNote(note)) lost.add(note);
    if (!id) return draw();
    await openComment(id);
    focusCard(id);
  }

  const isArmed = (button) => !!armed && armed.card === cardIdOf(button);
  // It changes the buttons in place, because a click is lost when its button is drawn again.
  function drawArmed() {
    for (const button of $('comments').querySelectorAll('[data-key^=delete]')) {
      button.dataset.label ??= button.textContent;
      button.classList.toggle('armed', isArmed(button));
      button.textContent = isArmed(button) ? (armed.ids.length > 1 ? `Click again to delete ${armed.ids.length}` : 'Click again to delete') : button.dataset.label;
    }
  }
  function disarm() {
    armed = null;
    drawArmed();
  }
  function askDelete(button, ids) {
    if (isArmed(button)) {
      const { ids: asked } = armed;
      armed = null;
      return change('delete', asked);
    }
    armed = { card: cardIdOf(button), ids };
    drawArmed();
  }

  const CHANGES = {
    resolve: { route: 'resolved', more: { resolved: true }, failed: 'Not resolved' },
    reopen: { route: 'resolved', more: { resolved: false }, failed: 'Not reopened' },
    delete: { route: 'deleted', failed: 'Not deleted' },
  };
  // Resolves the comments `ids`, reopens them or deletes them, and moves the focus on from a card that goes away.
  async function change(what, ids) {
    const { route, more, failed } = CHANGES[what];
    const { sessionId, record } = state;
    const cards = [...$('comments').querySelectorAll('[data-card]')].map((el) => el.dataset.card);
    const at = cards.indexOf(ids[0]);
    const next = what === 'reopen' ? ids[0] : [...cards.slice(at + 1), ...cards.slice(0, Math.max(at, 0)).reverse()].find((id) => !ids.includes(id));
    const focused = document.activeElement.closest('#comments [data-key]');
    const hadFocus = !!focused && (ids.includes(cardIdOf(focused)) || !cardIdOf(focused));
    if (hadFocus) refocus = next ?? ids[0];
    const saved = await post(route, { session: sessionId, addedAt: record.addedAt, ids, ...more }).catch(() => null);
    refocus = null;
    if (state.sessionId !== sessionId || state.record.addedAt !== record.addedAt) return;
    result = saved ? '' : `${failed}: the board did not save it`;
    if (saved) {
      state.record.data = saved;
      readThreads();
      if (what !== 'reopen' && ids.includes(current)) current = null;
      if (!resolvedHere().length) unfolded.delete('resolved');
    }
    draw();
    if (!saved || !hadFocus || !(document.activeElement.matches('body, [readonly]') || ids.includes(cardIdOf(document.activeElement)))) return;
    if (next && cardOf(next)) focusCard(next);
    else ([...$('comments').querySelectorAll('.fold-row .fold')].at(-1) ?? $('comments').querySelector('[data-key=note]')).focus();
  }

  function start({ note, quote: text, line }) {
    for (const [id, d] of fresh()) if (!d.text.trim()) delete drafts[id];
    const id = `c${crypto.randomUUID().slice(0, 8)}`;
    drafts[id] = { note, heading: headingAt(note, line), quote: text.slice(0, MAX_QUOTE), line, text: '' };
    result = '';
    select(id, { focus: true });
  }

  async function send(only) {
    if (sending) return;
    const out = items(only);
    const failed = !only && unsent();
    if (!out.length && !failed) return;
    sending = true;
    drawFoot();
    const r = out.length ? await addon.push([{ action: 'vault', data: { path: root } }, ...out]) : await addon.deliver(failed.id);
    sending = false;
    if (r.ok) for (const { action, request, data } of out) {
      const [id, text] = action === 'answer' ? [request, data.text] : [data.id, data.comment];
      if (drafts[id]?.text.trim() === text) delete drafts[id];
    }
    save();
    const focused = document.activeElement.closest('[data-card]');
    refocus = r.ok && only && focused?.querySelector('textarea')?.dataset.draft === only ? focused.dataset.card : null;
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
  $('send').addEventListener('click', () => send());

  page.addEventListener('click', (e) => {
    if (e.target.closest('a, button, summary') || !getSelection().isCollapsed) return;
    const hit = marks.find((m) => [...m.range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    if (hit) select(hit.id);
  });

  // The key hint shows only in the card with the focus. A press must not move the focus, or the button moves before the click.
  $('comments').addEventListener('mousedown', (e) => e.target.closest('.acts, .fold-row .quiet') && e.preventDefault());
  $('comments').addEventListener('click', async (e) => {
    const button = e.target.closest('button');
    const { key } = button?.dataset ?? {};
    const id = cardIdOf(e.target);
    const thread = threads.find((t) => t.id === id);
    if (key === 'done' || key === 'resolved') {
      const opens = !unfolded.delete(key);
      if (opens) unfolded.add(key);
      draw();
      if (opens) cardOf((key === 'done' ? doneHere() : resolvedHere())[0].id).scrollIntoView({ block: 'nearest' });
      return;
    }
    // The second click of a double click is not a second decision.
    if (key?.startsWith('delete')) return e.detail < 2 && askDelete(button, key === 'delete' ? [id] : resolvedHere().map((t) => t.id));
    if (key === 'resolve-done') return change('resolve', doneHere().map((t) => t.id));
    if (key === 'others') {
      showOthers = !showOthers;
      return draw();
    }
    if (key?.startsWith('other:')) return openOther(key.slice(6));
    if (key === 'resolve' || key === 'reopen') return change(key, [id]);
    if (key === 'note') return page.dataset.note && start({ note: page.dataset.note, quote: '', line: 0 });
    else if (key === 'send') return send(draftOf(e.target));
    else if (key === 'remove') delete drafts[id];
    else if (key === 'remove-answer') delete drafts[thread.request];
    else if (key === 'answer') {
      drafts[thread.request] = { answer: true, thread: id, text: '' };
      return select(id, { focus: true });
    } else if (key === 'go') return openComment(id);
    else return;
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
    if (e.key === 'Enter' && e.repeat && e.target.matches('[data-key^=delete]')) e.preventDefault();
    if (armed && (e.key === 'Escape' || e.key === 'Tab')) disarm();
    else if (e.key === 'Escape') toNote();
  });
  document.addEventListener('pointerdown', (e) => {
    const button = e.target.closest('[data-key^=delete]');
    if (armed && !(button && isArmed(button))) disarm();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const focused = document.activeElement.closest('[data-card]');
    const button = focused ? focused.querySelector('[data-key=send]') : refocus || $('foot').hidden || $('send').hidden ? null : $('send');
    if (button || focused || refocus) e.preventDefault();
    if (!e.repeat) button?.click();
  });

  function readThreads() {
    const all = splitByVault(threadsOf(state.record), root);
    threads = all.here;
    elsewhere = all.elsewhere.filter(isOpen);
  }

  addon.onState((next) => {
    const same = state && next.sessionId === state.sessionId && next.record.addedAt === state.record.addedAt;
    if (same && next.record.rev === state.record.rev) return;
    // The agent can start the record again.
    const isReset = same && state.record.data?.drafts && !next.record.data?.drafts;
    state = next;
    readThreads();
    if (!same) {
      drafts = read('localStorage', store())?.drafts ?? {};
      result = '';
      current = null;
      lost.clear();
      show(threads.some(isOpen) || written().length > 0);
    }
    const over = Object.keys(drafts).filter((id) => drafts[id].answer && !threads.some((t) => t.request === id));
    for (const id of over) delete drafts[id];
    if (over.length) save();
    if (!same || isReset) tellDrafts(next.record.data?.drafts ?? []);
    // A redraw would break into what the user types, and the page itself writes most of these.
    if (same && listed() === drawn) return drawFoot();
    draw();
    if (refocus && document.activeElement.matches('body, [readonly]')) focusCard(refocus);
    refocus = null;
  });
  addon.onAvailable((yes) => {
    offline = !yes;
    if (state) drawFoot();
  });

  return { mark };
}
