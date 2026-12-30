'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const { isSvgFile, readSvgIcon, svgError } = require('../lib/addon-icon');
const { fromManifest } = require('../lib/addon-manifest');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-icon-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const svg = (body = '<path d="M1 1h2"/>', attributes = 'viewBox="0 0 24 24"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};

test('an SVG that a browser can draw is taken', () => {
  for (const text of [svg(), `\uFEFF<?xml version="1.0"?>\n<!-- a > b -->\n${svg('<g id=\'a\'><title>A &amp; B</title></g><style><![CDATA[a<b & c]]></style>')}\n`, svg('<use xlink:href="#a"/>', 'xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1 1"')]) {
    assert.equal(svgError(text), null, text);
  }
});

test('a file that a mask would show as nothing is refused, with the reason', () => {
  const bad = {
    '': /not an SVG/,
    'png data': /not an SVG/,
    '<html></html>': /not an SVG/,
    '<svg viewBox="0 0 1 1"></svg>': /needs <svg xmlns/,
    [svg('<g>')]: /not valid XML/,
    [svg('a < b')]: /not valid XML/,
    [svg('&nbsp;')]: /not valid XML/,
    [svg('<use xlink:href="#a"/>')]: /not valid XML/,
    [`${svg()}<p/>`]: /not valid XML/,
    [`<!DOCTYPE svg [<!ENTITY a "b">]>${svg()}`]: /DOCTYPE/,
    [svg('', 'width="1"')]: /no viewBox/,
    [svg('x'.repeat(16 * 1024))]: /over 16 KB/,
    [svg('\uFFFD')]: /UTF-8/,
  };
  for (const [text, reason] of Object.entries(bad)) assert.match(svgError(text) ?? '', reason, text.slice(0, 80));
  assert.match(svgError({}), /not text/);
});

test('the file stays inside the folder, after links', () => {
  write('addon/icon.svg', svg());
  write('addon/sub/a.SVG', svg());
  write('addon/big.svg', svg('x'.repeat(16 * 1024)));
  write('secret/icon.svg', svg());
  fs.symlinkSync(path.join(dir, 'secret'), path.join(dir, 'addon', 'link'), 'junction');
  const read = (icon) => readSvgIcon(path.join(dir, 'addon'), icon);
  assert.deepEqual(read('icon.svg'), { svg: svg() });
  assert.deepEqual(read('./sub/a.SVG'), { svg: svg() });
  for (const icon of ['../secret/icon.svg', 'link/icon.svg', path.join(dir, 'secret', 'icon.svg')]) assert.match(read(icon).error, /outside/, icon);
  assert.match(read('big.svg').error, /over 16 KB/);
  assert.match(read('none.svg').error, /missing/);
  assert.equal(isSvgFile('H'), false);
  assert.equal(isSvgFile(undefined), false);
});

test('a manifest gives the text of its icon file, and never the path as the short icon', () => {
  const root = path.join(dir, 'addon');
  const m = { id: 'a', url: 'http://localhost:1/' };
  const look = ({ icon, iconSvg }) => ({ icon, iconSvg });
  assert.deepEqual(look(fromManifest({ ...m, icon: 'icon.svg' }, root)), { icon: null, iconSvg: svg() });
  assert.deepEqual(look(fromManifest({ ...m, icon: 'icon.svg' })), { icon: null, iconSvg: undefined });
  assert.deepEqual(look(fromManifest({ ...m, icon: 'none.svg' }, root)), { icon: null, iconSvg: undefined });
  assert.deepEqual(look(fromManifest({ ...m, icon: 'H' }, root)), { icon: 'H', iconSvg: undefined });
});

test('the icons of the examples can be drawn', () => {
  const examples = path.join(__dirname, '..', 'examples');
  for (const name of fs.readdirSync(examples)) {
    const file = path.join(examples, name, 'addon.json');
    if (!fs.existsSync(file)) continue;
    const { icon } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isSvgFile(icon)) assert.equal(readSvgIcon(path.dirname(file), icon).error, undefined, name);
  }
});
