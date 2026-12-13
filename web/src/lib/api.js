async function req(method, url, body, isForm = false) {
  const opts = { method };
  if (body !== undefined) {
    if (isForm) opts.body = body;
    else {
      opts.body = JSON.stringify(body);
      opts.headers = { "Content-Type": "application/json" };
    }
  }
  const r = await fetch(url, opts);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch {}
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return r.json();
}

export const api = {
  get: (u) => req("GET", u),
  post: (u, b) => req("POST", u, b ?? {}),
  patch: (u, b) => req("PATCH", u, b),
  del: (u) => req("DELETE", u),
  form: (u, fd) => req("POST", u, fd, true),
};

export function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, v);
  return p.toString();
}

export async function pollJob(id, onUpdate) {
  for (;;) {
    const j = await api.get(`/api/jobs/${id}`);
    onUpdate(j);
    if (j.status === "done" || j.status === "error") return j;
    await new Promise((r) => setTimeout(r, 400));
  }
}

/** Swap an <img> URL only after the new image has loaded (no flicker while sliding). */
export function preload(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(url);
    im.onerror = reject;
    im.src = url;
  });
}

export function thumbUrl(path, size = 480) {
  return `/api/thumb?${qs({ path, size })}`;
}
