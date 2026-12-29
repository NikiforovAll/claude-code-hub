// Claude Code Hub SDK: the hub's Animations setting for a page. A page cannot override
// prefers-reduced-motion, so this changes the media queries that name it, in the page's style sheets
// and in matchMedia. Shared by client.js and the hub page, which loads it as /sdk/motion.js.
// var, not const: each loads it as a classic script.
var ClaudeHubMotionKit = (() => {
  'use strict';

  const NAMED = /prefers-reduced-motion/i;
  const FEATURE = /\(\s*prefers-reduced-motion\s*(?::\s*(reduce|no-preference)\s*)?\)/gi;
  // The same on every screen and at every size: a hidden frame is 0px wide, so a width would not do.
  const ALWAYS = '(min-color: 0)';
  const NEVER = '(min-color: 1000)';

  const cleanChoice = (v) => (v === 'on' || v === 'off' ? v : 'system');

  function rewrite(query, choice) {
    if (choice === 'system') return query;
    return query.replace(FEATURE, (_, value) =>
      (value?.toLowerCase() === 'no-preference') === (choice === 'on') ? ALWAYS : NEVER,
    );
  }

  function createMotion(win) {
    const doc = win.document;
    const nativeMatch = win.matchMedia?.bind(win);
    let choice = 'system';
    // Weak, so a sheet that the page drops can go.
    const originals = new WeakMap();
    let done = new WeakSet();
    // One function per query that has a listener. As in the browser, a listener keeps its query alive.
    const listening = new Set();

    function motionQuery(system) {
      const query = new win.EventTarget();
      const listen = query.addEventListener.bind(query);
      let inner = system;
      let innerChoice = 'system';
      let last = null;
      let onchange = null;

      function current() {
        if (innerChoice !== choice) {
          inner.removeEventListener('change', check);
          inner = choice === 'system' ? system : nativeMatch(rewrite(system.media, choice));
          innerChoice = choice;
          if (listening.has(check)) inner.addEventListener('change', check);
        }
        return inner;
      }

      function check() {
        const { matches } = current();
        if (matches === last) return;
        last = matches;
        query.dispatchEvent(new win.MediaQueryListEvent('change', { matches, media: system.media }));
      }

      function addEventListener(...args) {
        listen(...args);
        if (listening.has(check)) return;
        last = current().matches;
        listening.add(check);
        inner.addEventListener('change', check);
      }

      return Object.defineProperties(query, {
        media: { get: () => system.media },
        matches: { get: () => current().matches },
        onchange: {
          get: () => onchange,
          set(fn) {
            onchange = typeof fn === 'function' ? fn : null;
            if (onchange) addEventListener('change', relay);
            else query.removeEventListener('change', relay);
          },
        },
        addEventListener: { value: addEventListener },
        addListener: { value: (fn) => addEventListener('change', fn) },
        removeListener: { value: (fn) => query.removeEventListener('change', fn) },
      });

      function relay(e) {
        onchange.call(query, e);
      }
    }

    if (nativeMatch) {
      win.matchMedia = function matchMedia(...args) {
        const system = nativeMatch(...args);
        return NAMED.test(system.media) ? motionQuery(system) : system;
      };
    }

    function editList(list) {
      const original = originals.get(list) ?? list.mediaText;
      if (!NAMED.test(original)) return;
      originals.set(list, original);
      const text = rewrite(original, choice);
      if (list.mediaText !== text) list.mediaText = text;
    }

    // False when an @import in the rules has not arrived yet.
    function editRules(rules) {
      let complete = true;
      for (const rule of rules) {
        if (rule.media) editList(rule.media);
        if (rule.styleSheet) complete = editSheet(rule.styleSheet) && complete;
        else if (rule.styleSheet === null) complete = false;
        else if (rule.cssRules?.length) complete = editRules(rule.cssRules) && complete;
      }
      return complete;
    }

    function editSheet(sheet) {
      if (sheet.media) editList(sheet.media);
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        return true; // another origin's sheet
      }
      const complete = editRules(rules);
      if (complete) done.add(sheet);
      return complete;
    }

    // A <link> or <style> that arrives after the pass. Load events do not bubble, but they can be captured.
    // At page load they also come for the sheets that the pass has done.
    function onLoad(e) {
      const { sheet } = e.target;
      if (sheet && !done.has(sheet)) editSheet(sheet);
    }

    function set(value) {
      const next = cleanChoice(value);
      if (next === choice) return;
      if (choice === 'system') doc.addEventListener('load', onLoad, true);
      if (next === 'system') doc.removeEventListener('load', onLoad, true);
      choice = next;
      done = new WeakSet();
      for (const sheet of [...(doc.styleSheets ?? []), ...(doc.adoptedStyleSheets ?? [])]) editSheet(sheet);
      for (const check of listening) check();
    }

    return {
      set,
      systemReduces: () => !!nativeMatch?.('(prefers-reduced-motion: reduce)').matches,
    };
  }

  return { createMotion, cleanChoice, rewrite };
})();

if (typeof module === 'object' && module.exports) module.exports = ClaudeHubMotionKit;
