const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'cck/plugin/plugins/claude-code-kanban/skills/addon/scripts/cck-addon.js');
const examples = path.join(root, 'examples');
const copies = fs
  .readdirSync(examples)
  .map((name) => path.join(examples, name, 'cck-addon.js'))
  .filter((file) => fs.existsSync(file));

describe('cck-addon.js in the examples', { skip: !fs.existsSync(source) && 'no cck submodule' }, () => {
  for (const file of copies) {
    it(`${path.basename(path.dirname(file))} has the addon skill's version`, () => {
      const read = (f) => fs.readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
      assert.ok(read(file) === read(source), `copy ${path.relative(root, source)} over ${path.relative(root, file)}`);
    });
  }
});
