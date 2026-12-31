const query = new URLSearchParams(location.search);
const place = Object.fromEntries(['session', 'project', 'folder'].map((key) => [key, query.get(key) ?? '']));

const url = (route, params) => `/api/${route}?${new URLSearchParams({ ...place, ...params })}`;

// {ok, status, ...the answer}. Status 0: the server did not answer.
export async function call(method, route, params, body, options = {}) {
  try {
    const res = await fetch(url(route, params), { method, body, ...options });
    return { ...(await res.json()), ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export const events = () => new EventSource(url('events'));

export function answer(id, body, missing = []) {
  const params = new URLSearchParams([['id', id], ...missing.map((m) => ['missing', m])]);
  const isPicture = body instanceof Blob;
  return fetch(`/api/answer?${params}`, {
    method: 'POST',
    headers: { 'content-type': isPicture ? 'image/png' : 'application/json' },
    body: isPicture ? body : JSON.stringify(body),
  }).catch(() => {});
}
