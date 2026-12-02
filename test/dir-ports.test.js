'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { assignPorts, chooseLegacyDir, cleanDirPorts } = require('../lib/dir-ports');

const IDS = ['kanban', 'marketplace', 'cost', 'memory'];

test('a dir with no saved ports gets the first free block', () => {
  assert.deepEqual(assignPorts({}, '/b', IDS, { base: 3550, reserved: [3540, 3541] }), {
    kanban: 3550,
    marketplace: 3551,
    cost: 3552,
    memory: 3553,
  });
});

test('a block that overlaps another dir or a reserved port is skipped whole', () => {
  const dirPorts = { '/a': { kanban: 3552 } };
  const ports = assignPorts(dirPorts, '/b', IDS, { base: 3550, reserved: [3561] });
  assert.deepEqual(ports, { kanban: 3570, marketplace: 3571, cost: 3572, memory: 3573 });
});

test('saved ports are kept, and a new app gets a free port', () => {
  const dirPorts = { '/b': { kanban: 3560, marketplace: 3561, cost: 3562 } };
  const ports = assignPorts(dirPorts, '/b', IDS, { base: 3550, reserved: [] });
  assert.deepEqual(ports, { kanban: 3560, marketplace: 3561, cost: 3562, memory: 3550 });
});

test('a saved port that is now reserved is given up', () => {
  const dirPorts = { '/b': { kanban: 3541, marketplace: 3561, cost: 3562, memory: 3563 } };
  const ports = assignPorts(dirPorts, '/b', IDS, { base: 3550, reserved: [3541] });
  assert.equal(ports.kanban, 3550);
  assert.equal(ports.memory, 3563);
});

test('cleanDirPorts drops what is not a dir of app ports', () => {
  assert.deepEqual(cleanDirPorts(null), {});
  assert.deepEqual(cleanDirPorts([]), {});
  assert.deepEqual(
    cleanDirPorts({ '/a': { kanban: 3550, cost: '3551', memory: 0, x: 70000 }, '/b': 5, '/c': {} }),
    { '/a': { kanban: 3550 } },
  );
});

test('the legacy dir is the saved one, else ~/.claude, else the fallback', () => {
  const claudeHome = path.resolve('/home/u/.claude');
  const other = path.resolve('/x');
  assert.equal(chooseLegacyDir({ saved: other, dirs: [claudeHome, other], claudeHome }), other);
  assert.equal(chooseLegacyDir({ saved: null, dirs: [other, claudeHome], claudeHome }), claudeHome);
  assert.equal(chooseLegacyDir({ saved: path.resolve('/gone'), dirs: [other], claudeHome }), other);
  const third = path.resolve('/third');
  assert.equal(chooseLegacyDir({ saved: null, dirs: [other, third], claudeHome }), other);
});
