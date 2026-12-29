const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMotion, rewrite } = require('../src/motion');

const REDUCE = '(prefers-reduced-motion: reduce)';
const NO_PREF = '(prefers-reduced-motion: no-preference)';
const YES = '(min-color: 0)';
const NO = '(min-color: 1000)';

class ChangeEvent extends Event {
  constructor(type, { matches, media }) {
    super(type);
    Object.assign(this, { matches, media });
  }
}

// A page whose system value the test can flip. Only single-feature queries are evaluated.
function fakePage({ reduced = false, sheets = [] } = {}) {
  const native = [];
  const loads = new Set();
  const test = (media) => media === YES || media === (reduced ? REDUCE : NO_PREF);
  const nativeMatch = (media) => {
    const q = new EventTarget();
    Object.defineProperty(q, 'matches', { get: () => test(media) });
    q.media = media;
    native.push(q);
    return q;
  };
  const win = {
    EventTarget,
    MediaQueryListEvent: ChangeEvent,
    matchMedia: nativeMatch,
    document: {
      styleSheets: sheets,
      addEventListener: (type, fn, capture) => type === 'load' && capture && loads.add(fn),
      removeEventListener: (type, fn) => loads.delete(fn),
    },
  };
  return {
    win,
    native,
    loads,
    motion: createMotion(win),
    flip: () => {
      reduced = !reduced;
      for (const q of native) if (q.media !== YES && q.media !== NO) q.dispatchEvent(new Event('change'));
    },
    load: (target) => {
      for (const fn of loads) fn({ target });
    },
  };
}

const media = (mediaText) => ({ mediaText });
const block = (text, ...cssRules) => ({ media: media(text), cssRules });

describe('motion query rewrite', () => {
  it('answers each form of the feature for On and Off', () => {
    const rows = [
      [REDUCE, NO, YES],
      [NO_PREF, YES, NO],
      ['(prefers-reduced-motion)', NO, YES],
      ['( PREFERS-reduced-motion :  Reduce )', NO, YES],
      [`print, ${REDUCE}`, `print, ${NO}`, `print, ${YES}`],
      [
        `screen and ${REDUCE} and (min-width: 600px)`,
        `screen and ${NO} and (min-width: 600px)`,
        `screen and ${YES} and (min-width: 600px)`,
      ],
      [`not all and ${REDUCE}`, `not all and ${NO}`, `not all and ${YES}`],
      [`${REDUCE} or (not ${NO_PREF})`, `${NO} or (not ${YES})`, `${YES} or (not ${NO})`],
    ];
    for (const [query, on, off] of rows) {
      assert.equal(rewrite(query, 'on'), on);
      assert.equal(rewrite(query, 'off'), off);
      assert.equal(rewrite(query, 'system'), query);
    }
  });

  it('leaves other features alone', () => {
    for (const q of ['(prefers-color-scheme: dark)', '(prefers-reduced-transparency: reduce)', '(min-width: 10px)'])
      assert.equal(rewrite(q, 'on'), q);
  });
});

describe('motion style sheets', () => {
  const page = () => {
    const nested = block(REDUCE);
    const imported = block(NO_PREF);
    const importRule = { media: media(REDUCE), styleSheet: { media: media(''), cssRules: [imported] } };
    const plain = block('(min-width: 10px)');
    const sheet = { media: media(REDUCE), cssRules: [importRule, plain, { cssRules: [{ cssRules: [nested] }] }, {}] };
    const foreign = {
      media: media(''),
      get cssRules() {
        throw new Error('SecurityError');
      },
    };
    const texts = () => [sheet, importRule, imported, plain, nested].map((r) => r.media.mediaText);
    return { ...fakePage({ sheets: [foreign, sheet] }), texts };
  };

  it('rewrites sheets, imports and nested groups, and puts the text back for System', () => {
    const { motion, texts } = page();
    const before = texts();
    motion.set('on');
    assert.deepEqual(texts(), [NO, NO, YES, '(min-width: 10px)', NO]);
    motion.set('off');
    assert.deepEqual(texts(), [YES, YES, NO, '(min-width: 10px)', YES]);
    motion.set('system');
    assert.deepEqual(texts(), before);
  });

  it('reads no sheet and listens to no load under System, or for a bad value', () => {
    const { win, loads, motion } = fakePage();
    Object.defineProperty(win.document, 'styleSheets', { get: () => assert.fail('read the sheets') });
    motion.set('system');
    motion.set('sometimes');
    motion.set(undefined);
    assert.equal(loads.size, 0);
  });

  it('reads a sheet once per choice, and again only while an import is on its way', () => {
    let reads = 0;
    const importRule = { media: media(''), styleSheet: null };
    const counted = (rules) => ({
      get cssRules() {
        reads++;
        return rules;
      },
    });
    const [plain, importing] = [counted([block(REDUCE)]), counted([importRule])];
    const { motion, load } = fakePage({ sheets: [plain, importing] });
    motion.set('on');
    load({ sheet: plain });
    assert.equal(reads, 2);
    const imported = block(REDUCE);
    importRule.styleSheet = { cssRules: [imported] };
    load({ sheet: importing });
    assert.equal(imported.media.mediaText, NO);
  });

  it('rewrites a sheet that loads later, and restores it', () => {
    const sheets = [];
    const { motion, load, loads } = fakePage({ sheets });
    const late = block(REDUCE);
    motion.set('on');
    sheets.push({ media: media(''), cssRules: [late] });
    load({ sheet: sheets[0] });
    load({});
    assert.equal(late.media.mediaText, NO);
    motion.set('system');
    assert.equal(late.media.mediaText, REDUCE);
    assert.equal(loads.size, 0);
  });
});

describe('motion matchMedia', () => {
  it('gives the native object for a query that does not name the feature', () => {
    const { win, native } = fakePage();
    assert.equal(win.matchMedia('(min-width: 10px)'), native[0]);
  });

  it('answers with the choice, also for a query made before it, and keeps its media text', () => {
    const { win, motion } = fakePage({ reduced: true });
    const q = win.matchMedia(REDUCE);
    assert.equal(q.matches, true);
    motion.set('on');
    assert.deepEqual([q.matches, win.matchMedia(NO_PREF).matches, q.media], [false, true, REDUCE]);
    motion.set('system');
    assert.equal(q.matches, true);
  });

  it('fires change once per real change, for each way to listen', () => {
    const { win, motion } = fakePage({ reduced: true });
    const seen = [];
    const q = win.matchMedia(REDUCE);
    const old = (e) => seen.push(`old:${e.matches}`);
    q.addEventListener('change', (e) => seen.push(`listener:${e.matches}:${e.media}`));
    q.onchange = function (e) {
      seen.push(`on:${e.matches}:${this === q}`);
    };
    q.addListener(old);
    motion.set('off');
    assert.deepEqual(seen, []);
    motion.set('on');
    assert.deepEqual(seen, [`listener:false:${REDUCE}`, 'on:false:true', 'old:false']);
    seen.length = 0;
    q.onchange = null;
    q.removeListener(old);
    motion.set('system');
    assert.deepEqual(seen, [`listener:true:${REDUCE}`]);
  });

  it('hears the system under System only', () => {
    const { win, motion, flip } = fakePage({ reduced: true });
    const seen = [];
    win.matchMedia(REDUCE).addEventListener('change', (e) => seen.push(e.matches));
    flip();
    assert.deepEqual(seen, [false]);
    motion.set('on');
    flip();
    assert.deepEqual(seen, [false]);
    motion.set('system');
    assert.deepEqual(seen, [false, true]);
    flip();
    assert.deepEqual(seen, [false, true, false]);
  });
});
