const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { readDirSettings, writeDirSetting } = require('../lib/dir-settings');

const bar = { key: 'topBar', type: 'boolean', path: '/bar' };

async function serve(t, handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  return server.address().port;
}

describe('dir settings', () => {
  it('reads each value and leaves out one that is refused or not valid', async (t) => {
    const answers = { '/bar': [200, { value: false }], '/text': [200, { value: 'no' }], '/refused': [500, { value: true }], '/null': [200, null] };
    const port = await serve(t, (req, res) => {
      const [status, body] = answers[req.url];
      res.writeHead(status).end(JSON.stringify(body));
    });
    const list = Object.keys(answers).map((path) => ({ ...bar, key: path.slice(1), path }));
    assert.deepEqual(await readDirSettings(list, port), { bar: false });
  });

  it('gives up on an app that does not answer', async (t) => {
    const port = await serve(t, () => {});
    assert.deepEqual(await readDirSettings([bar], port, 50), {});
    await assert.rejects(writeDirSetting(bar, port, true, 50));
  });

  it('does not follow a redirect to another server', async (t) => {
    let reached = false;
    const other = await serve(t, (_req, res) => {
      reached = true;
      res.end('{"value":true}');
    });
    const port = await serve(t, (_req, res) => res.writeHead(307, { Location: `http://127.0.0.1:${other}/bar` }).end());
    assert.deepEqual(await readDirSettings([bar], port), {});
    await assert.rejects(writeDirSetting(bar, port, true));
    assert.equal(reached, false);
  });

  it('sends the value and passes on the error of the app', async (t) => {
    const bodies = [];
    const port = await serve(t, async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      bodies.push([req.method, req.url, JSON.parse(body)]);
      if (bodies.length > 1) res.writeHead(503).end('{"error":"fix config.json"}');
      else res.end('{}');
    });
    await writeDirSetting(bar, port, false);
    await assert.rejects(writeDirSetting(bar, port, true), /fix config\.json/);
    assert.deepEqual(bodies[0], ['POST', '/bar', { value: false }]);
  });
});
