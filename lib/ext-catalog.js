'use strict';

// What the launcher's `+` list asks outside the hub: the registry, and `ext install --preview` for what one
// extension brings. The add-on rows (addon-picker.js) and the hub rows (hub-extensions.js) share it, so one
// open of the list is one registry fetch.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { ID_RE } = require('./apps');
const { REGISTRY } = require('./ext');
const { httpError: fail } = require('./http-error');

const TTL_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 5000;
const FAILED_TTL_MS = 30_000;

/**
 * @param {object} o
 * @param {(args: string[], where: {dir: string, scope: string}) => Promise<{ok: boolean, output: string}>} o.run a hub command in a child process
 * @param {string} [o.registry] URL or file
 */
function createExtCatalog({ run, registry = REGISTRY, fetch = globalThis.fetch, now = Date.now }) {
  let cached = null;
  let asking = null;
  let failed = null;
  const previews = new Map();

  const fresh = (hit) => hit && now() - hit.at < TTL_MS;

  async function readJson(url) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? `no answer in ${FETCH_TIMEOUT_MS / 1000} s` : (e.cause?.message ?? e.message));
    }
  }

  async function readRegistry() {
    const data = /^https?:/.test(registry) ? await readJson(registry) : JSON.parse(fs.readFileSync(registry, 'utf8'));
    if (!Array.isArray(data?.extensions)) throw new Error('it has no extensions list');
    return data.extensions.filter((e) => typeof e?.kind === 'string' && ID_RE.test(e.id ?? '') && typeof e.source === 'string');
  }

  function load() {
    if (fresh(cached)) return cached.list;
    asking ??= readRegistry()
      .then((list) => {
        cached = { at: now(), list };
        failed = null;
        return list;
      })
      .catch((e) => {
        failed = { until: now() + FAILED_TTL_MS, message: e.message };
        throw e;
      })
      .finally(() => {
        asking = null;
      });
    return asking;
  }

  /**
   * `wait` waits for the registry; without it the answer is what is in memory, and an old registry is asked
   * again. After a failure the list does not ask for 30 seconds; `find` does.
   */
  async function list(wait) {
    if (fresh(cached)) return { list: cached.list, state: 'ready' };
    if (failed && now() < failed.until) return failedList();
    const loading = Promise.resolve().then(load);
    if (!wait) {
      loading.catch(() => {});
      return { list: cached?.list ?? [], state: 'pending' };
    }
    try {
      return { list: await loading, state: 'ready' };
    } catch {
      return failedList();
    }
  }

  const failedList = () => ({ list: cached?.list ?? [], state: 'failed', error: `Cannot read the registry: ${failed.message}` });

  /** The registry's item, or a 404 or 502. */
  async function find(id, isKind) {
    let items;
    try {
      items = await load();
    } catch (e) {
      throw fail(502, `Cannot read the registry: ${e.message}`);
    }
    const listed = items.find((l) => l.id === id && isKind(l.kind));
    if (!listed) throw fail(404, `The registry has no extension "${id}"`);
    return listed;
  }

  /**
   * What `id` brings, kept for 10 minutes. `shown` names this exact answer: the confirm sends it back, so
   * it holds only for the commit and the code list that its user saw.
   */
  async function preview(id, dir) {
    const hit = previews.get(id);
    if (fresh(hit)) return hit;
    const r = await run(['ext', 'install', id, '--preview', '--dir', dir], { dir, scope: 'global' });
    const line = r.ok && r.output.split('\n').findLast((l) => l.startsWith('{'));
    if (!line) throw fail(500, r.output || `Cannot read what ${id} brings`);
    const answer = { at: now(), about: JSON.parse(line), shown: createHash('sha256').update(line).digest('hex') };
    previews.set(id, answer);
    return answer;
  }

  /** Installs `about` of a preview, a GitHub extension at its commit. Without it, one that is installed. */
  async function install(id, about, flags, where) {
    const what = about?.sha ? [about.target, '--at', about.sha] : [id];
    const r = await run(['ext', 'install', ...what, '--yes', ...flags], where);
    if (!r.ok) throw fail(500, r.output || `ext install ${id} failed`);
    previews.delete(id);
  }

  return { list, find, readJson, preview, install };
}

module.exports = { createExtCatalog, TTL_MS };
