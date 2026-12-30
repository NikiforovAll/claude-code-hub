'use strict';

const { validSettingValue } = require('./settings-schema');

const READ_TIMEOUT_MS = 1000;
const WRITE_TIMEOUT_MS = 5000;

const call = (port, setting, timeoutMs, init) =>
  fetch(`http://127.0.0.1:${port}${setting.path}`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...init });

// The values by key. A setting the app does not answer for, or answers with a value its entry does
// not allow, is left out.
async function readDirSettings(settings, port, timeoutMs = READ_TIMEOUT_MS) {
  const entries = await Promise.all(
    settings.map(async (s) => {
      try {
        const res = await call(port, s, timeoutMs);
        const { value } = await res.json();
        return res.ok && validSettingValue(s, value) ? [s.key, value] : null;
      } catch {
        return null;
      }
    }),
  );
  return Object.fromEntries(entries.filter(Boolean));
}

async function writeDirSetting(setting, port, value, timeoutMs = WRITE_TIMEOUT_MS) {
  const res = await call(port, setting, timeoutMs, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  });
  if (res.ok) return;
  const { error } = await res.json().catch(() => ({}));
  throw new Error(error || `HTTP ${res.status}`);
}

module.exports = { readDirSettings, writeDirSetting };
