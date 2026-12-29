{
// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MAX_STRENGTH = 150; // percent
const WORK_SIDE = 1600;
const PREVIEW_MAX = 1800;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Scroll a row (or a column) until `child` shows, with a bit of its neighbor. The page itself stays put. */
function showIn(row, child, smooth = true) {
  const a = row.getBoundingClientRect(), b = child.getBoundingClientRect(), pad = 30;
  const by = (lo, hi, from, to) => (lo < from + pad ? lo - from - pad : hi > to - pad ? hi - to + pad : 0);
  const left = by(b.left, b.right, a.left, a.right), top = getComputedStyle(row).flexDirection === "column" ? by(b.top, b.bottom, a.top, a.bottom) : 0;
  if (left || top) row.scrollBy({ left, top, behavior: smooth && !calm() ? "smooth" : "auto" });
}
/** Keep a phone's screen on while something long runs. Returns a function that lets it sleep again. */
function stayAwake() {
  let lock = null, over = false;
  if (navigator.wakeLock) navigator.wakeLock.request("screen").then((l) => { if (over) l.release(); else lock = l; }).catch(() => {});
  return () => { over = true; if (lock) lock.release().catch(() => {}); };
}

// ---------- workers ----------
const workerURL = URL.createObjectURL(new Blob([document.getElementById("worker-src").textContent], { type: "text/javascript" }));
function makeWorker() {
  const w = new Worker(workerURL), pending = new Map();
  let seq = 0;
  w.onmessage = (ev) => {
    const m = ev.data, p = pending.get(m.id);
    if (!p) return;
    if (m.type === "progress") return p.onProgress && p.onProgress(m.text, m.frac);
    pending.delete(m.id);
    m.type === "error" ? p.reject(new Error(m.message)) : p.resolve(m);
  };
  w.onerror = (e) => { for (const p of pending.values()) p.reject(new Error(e.message || "The worker stopped")); pending.clear(); };
  return (msg, transfer = [], onProgress) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ ...msg, id }, transfer);
  });
}
const renderW = makeWorker();
const fitW = makeWorker();

// The worker keeps each color table it has been sent, so a video's frames don't send it again.
const lutKeys = new WeakMap();
let lutSeq = 0;
/** The picture with the look on it. give: hand over the pixels instead of copying them (imgData can't be used after). */
async function renderImageData(imgData, look, strength, give = false) {
  const buf = give ? imgData.data.buffer : imgData.data.buffer.slice(0), w = imgData.width, h = imgData.height;
  let key = lutKeys.get(look.lut), lut;
  if (!key) { lutKeys.set(look.lut, (key = ++lutSeq)); lut = look.lut; }
  const r = await renderW({ type: "render", buf, w, h, lutKey: key, lut, vignette: look.vignette, grain: look.grain, strength }, [buf]);
  return new ImageData(new Uint8ClampedArray(r.buf), w, h);
}

// ---------- image loading ----------
/** Let go of an opened photo at once. A phone runs out of memory if dozens wait to be cleaned up. */
function closeImage(L) { L.im.onload = L.im.onerror = null; L.im.removeAttribute("src"); URL.revokeObjectURL(L.url); }
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => resolve({ im, url, w: im.naturalWidth, h: im.naturalHeight });
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Couldn't open ${file.name}. Try a JPEG or PNG.`)); };
    im.src = url;
  });
}

function canvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
function ctx2d(c) { return c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" }) || c.getContext("2d"); }

function drawData(im, w, h, sx = 0, sy = 0, sw, sh) {
  const c = canvas(w, h), g = ctx2d(c);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  if (sw != null) g.drawImage(im, sx, sy, sw, sh); else g.drawImage(im, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

function toFloat(data) {
  const n = data.width * data.height, d = new Float32Array(n * 3), s = data.data;
  for (let i = 0; i < n; i++) { d[i * 3] = s[i * 4] / 255; d[i * 3 + 1] = s[i * 4 + 1] / 255; d[i * 3 + 2] = s[i * 4 + 2] / 255; }
  return { w: data.width, h: data.height, buf: d.buffer };
}

function fitSize(w, h, max) { const s = Math.min(1, max / Math.max(w, h)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; }

// ---------- storage ----------
/** Opens an IndexedDB database when first used. setup creates its stores. Returns run(store, mode, fn). */
function database(name, setup) {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => setup(r.result);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  return async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => { const t = db.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error || (r && r.error) || new Error("Storage failed")); });
  };
}
/** Where a tab keeps your work: the photos (items) and how they're set up (state). */
function keeper(name) {
  const run = database(name, (db) => { db.createObjectStore("items", { keyPath: "id" }); db.createObjectStore("state"); });
  return {
    state: () => run("state", "readonly", (s) => s.get("now")), setState: (v) => run("state", "readwrite", (s) => s.put(v, "now")),
    ids: () => run("items", "readonly", (s) => s.getAllKeys()), item: (id) => run("items", "readonly", (s) => s.get(id)),
    put: (v) => run("items", "readwrite", (s) => s.put(v)), del: (id) => run("items", "readwrite", (s) => s.delete(id)),
  };
}
/**
 * Only one tab keeps your work, or two would overwrite each other. The newest one gets it: it asks the other
 * to save what it has and let go. Phones freeze old tabs, and a frozen one can't answer, so with no answer
 * after a second it's taken. have() runs when this tab gets it; lost(asked) when a newer one does: asked, it
 * may still save.
 */
function claim(name, have, lost) {
  if (!navigator.locks) { have(); return; }
  let letGo = null, got = false; // letGo is set while this tab has it
  const hold = () => { got = true; return new Promise((r) => { letGo = r; have(); }); };
  const gone = async (asked) => {
    const go = letGo;
    if (!go) return;
    letGo = null; $("#away").hidden = false;
    if (asked) line.postMessage("saving");
    try { await lost(asked); } catch { /* it's the other tab's now */ }
    go();
  };
  const late = new AbortController(), line = window.BroadcastChannel ? new BroadcastChannel(name) : null;
  let wait = setTimeout(() => late.abort(), 1000);
  if (line) {
    line.onmessage = (e) => {
      if (e.data === "mine") gone(true);
      else if (!got) { clearTimeout(wait); wait = setTimeout(() => late.abort(), 30000); } // it's awake: give it time to save
    };
    line.postMessage("mine");
  }
  const ask = (how) => navigator.locks.request(name, how, () => { clearTimeout(wait); return hold(); });
  ask({ signal: late.signal }).catch((e) => { if (got) throw e; return ask({ steal: true }); }).catch(() => (got ? gone(false) : have()));
}
$("#awayBtn").onclick = () => location.reload(); // the newest tab gets it, and a refreshed one is new

const DB = (() => {
  const run = database("dump-studio", (db) => db.createObjectStore("looks", { keyPath: "id" }));
  return { all: () => run("looks", "readonly", (s) => s.getAll()), put: (v) => run("looks", "readwrite", (s) => s.put(v)), del: (id) => run("looks", "readwrite", (s) => s.delete(id)) };
})();
let storageOk = true;
const memLooks = new Map();
async function storeLocal(look) {
  const rec = { ...look, lut: look.lut.buffer.slice(0) };
  if (storageOk) { try { await DB.put(rec); return; } catch { storageOk = false; } }
  memLooks.set(look.id, look);
}
async function removeLocal(id) { if (storageOk) { try { await DB.del(id); } catch { /* ignore */ } } memLooks.delete(id); }
// Looks live on this device (IndexedDB). Export .cube to keep a copy anywhere else.
async function storeLook(look) { await storeLocal(look); return true; }
async function removeLook(look) { await removeLocal(look.id); return true; }
async function loadLooks() {
  try { return (await DB.all()).map((r) => ({ ...r, lut: new Float32Array(r.lut) })); }
  catch { storageOk = false; return [...memLooks.values()]; }
}

// Built-in look (fitted from your 4 VSCO pairs).
function presetLook() {
  const P = window.DUMP_PRESET;
  if (!P) return null;
  const bin = atob(P.lut16), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const u16 = new Uint16Array(u8.buffer), lut = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) lut[i] = u16[i] / 65535;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("dump-studio:preset") || "{}"); } catch { /* none */ }
  return { id: "preset", builtIn: true, name: saved.name || P.name, lut, vignette: P.vignette, grain: P.grain, strength: saved.strength ?? 1, deltaE: P.deltaE, pairs: P.pairs, created: 0 };
}
// ---------- look files ----------
const LOOK_ID = /^[A-Za-z0-9_-]{1,40}$/;
const LUT_BYTES = 33 * 33 * 33 * 3 * 2;
function bytesToB64(buf) {
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToBytes(b) { const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
const num = (x, lo, hi) => (typeof x === "number" && isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null);
function cleanVignette(v) { if (!v) return null; const s = num(v.strength, -1, 1), r = num(v.radius, 0, 2); return s == null || r == null ? null : { strength: s, radius: r }; }
function cleanGrain(g) { if (!g) return null; const s = num(g.strength, 0, 0.2), z = num(g.size, 0, 10); return s == null || z == null ? null : { strength: s, size: z }; }
function lookToJSON(look) {
  const u = new Uint16Array(look.lut.length);
  for (let i = 0; i < u.length; i++) u[i] = Math.round(Math.min(1, Math.max(0, look.lut[i])) * 65535);
  return { kind: "dump-studio-look", v: 1, id: look.id, name: look.name, strength: look.strength, vignette: cleanVignette(look.vignette), grain: cleanGrain(look.grain), deltaE: look.deltaE ?? null, created: look.created || Date.now(), lut16: bytesToB64(u.buffer) };
}
function lookFromJSON(j) {
  if (!j || typeof j.lut16 !== "string") throw new Error("That isn't a Dump Studio look file.");
  const u8 = b64ToBytes(j.lut16);
  if (u8.length !== LUT_BYTES) throw new Error("That look file is damaged.");
  const u16 = new Uint16Array(u8.buffer), lut = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) lut[i] = u16[i] / 65535;
  return {
    id: LOOK_ID.test(j.id || "") ? j.id : uid(), name: String(j.name || "Look").slice(0, 60) || "Look", lut,
    vignette: cleanVignette(j.vignette), grain: cleanGrain(j.grain), strength: num(j.strength, 0, MAX_STRENGTH / 100) ?? 1,
    deltaE: num(j.deltaE, 0, 100), created: num(j.created, 0, 1e15) || Date.now(),
  };
}

// ---------- the Dump Studio site (library + owner admin) ----------
// Only the site answers these. A saved copy of the page works without them, minus the library.
// Photos never go there: only looks (color tables) are sent, and only when you share one.
const SITE = { on: false };
async function api(method, path, body) {
  try {
    const r = await fetch(path, { method, credentials: "same-origin", cache: "no-store", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { /* not JSON */ }
    return { ok: r.ok, status: r.status, data };
  } catch { return { ok: false, status: 0, data: null }; }
}
const onSiteHost = () => location.protocol === "https:" || /^(localhost|127\.0\.0\.1|.*\.localhost)$/.test(location.hostname);
const cleanEntry = (x) => (x && LOOK_ID.test(x.id || "") ? { id: x.id, name: String(x.name || "Look").slice(0, 60), by: String(x.by || "").slice(0, 40), created: num(x.created, 0, 1e15) || 0 } : null);
const entries = (d) => (d && Array.isArray(d.looks) ? d.looks.map(cleanEntry).filter(Boolean) : null);

// Library: names and credits only, until someone adds a look.
const LIB = { looks: null, adding: new Set() };
async function loadLibrary() {
  const r = await api("GET", "/library");
  const list = r.ok ? entries(r.data) : null;
  SITE.on = !!list;
  document.querySelector('.tabs [data-view="library"]').hidden = !SITE.on;
  LIB.looks = list;
  renderLibrary();
  return SITE.on;
}
function renderLibrary(msg, err) {
  const ul = $("#libList");
  ul.replaceChildren();
  if (!LIB.looks) { ul.append(el("li", "muted", "The library didn't load. Check your connection and refresh.")); }
  else if (!LIB.looks.length) ul.append(el("li", "muted", "Nothing here yet. Create a look and share it to be the first."));
  for (const x of LIB.looks || []) {
    const li = el("li", "lib-item"), meta = el("div", "meta");
    meta.append(el("span", "name", x.name), el("span", "sub", x.by ? "by " + x.by : "anonymous"));
    const have = S.looks.some((l) => l.libId === x.id);
    const b = el("button", have ? "ghost" : "primary", have ? "In your looks" : LIB.adding.has(x.id) ? "Adding…" : "Add to my looks");
    b.type = "button"; b.disabled = have || LIB.adding.has(x.id);
    b.onclick = () => addFromLibrary(x);
    li.append(meta, b);
    ul.append(li);
  }
  const m = $("#libMsg"); m.textContent = msg || ""; m.classList.toggle("err", !!err);
}
async function addFromLibrary(x) {
  LIB.adding.add(x.id); renderLibrary();
  const r = await api("GET", "/library/" + x.id);
  LIB.adding.delete(x.id);
  let look;
  try {
    if (!r.ok) throw new Error(r.status === 404 ? "That look was taken down." : "Couldn't get that look. Check your connection and try again.");
    look = { ...lookFromJSON(r.data), id: uid(), name: x.name, libId: x.id, created: Date.now() };
  } catch (e) { renderLibrary(e.message, true); return; }
  await storeLook(look);
  S.looks.push(look);
  selectLook(look.id);
  renderLibrary(`Added ${look.name}. It's saved on this device. Open Edit Photos to try it.`);
}

// Share one of your looks. It waits for Travis to approve it.
function shareLook(look, tools) {
  tools.replaceChildren();
  const form = el("form", "share"), by = el("input"), go = el("button", "primary small", "Share"), no = el("button", "link small", "Cancel");
  by.type = "text"; by.maxLength = 40; by.placeholder = "Credit (optional)"; by.autocomplete = "nickname";
  by.setAttribute("aria-label", "Your name for the credit (optional)");
  no.type = "button";
  form.append(el("span", "sub", "Share this look to the public library? Only the look is sent, never photos."), by, go, no);
  form.onclick = (e) => e.stopPropagation();
  by.onkeydown = (e) => e.stopPropagation();
  no.onclick = () => renderLookList();
  form.onsubmit = async (e) => {
    e.preventDefault();
    go.disabled = true;
    const r = await api("POST", "/library", { look: lookToJSON(look), by: by.value.trim() });
    const why = r.data && r.data.error;
    if (r.ok) { renderLookList(); editMsg(`Sent ${look.name}. It'll show up in the library once Travis approves it.`); return; }
    go.disabled = false;
    editMsg(why === "queue full" ? "The library has a lot waiting for review right now. Try again in a few days."
      : r.status === 429 ? "That's the most shares for today. Try again tomorrow."
      : r.status === 400 ? "The library couldn't take that look." : "Couldn't reach the site. Check your connection and try again.", true);
  };
  tools.append(form);
  by.focus();
}

// ---------- owner admin, only at #admin ----------
const ADM = { signedIn: false };
async function openAdmin() {
  const box = $("#adminBody");
  box.replaceChildren(el("p", "muted", "Loading…"));
  const r = await api("GET", "/me/status");
  if (!r.ok || !r.data || typeof r.data.signedIn !== "boolean") { box.replaceChildren(el("p", "muted", "This only works on the Dump Studio site.")); return; }
  ADM.signedIn = r.data.signedIn;
  ADM.signedIn ? renderAdmin() : renderSignIn();
}
function renderSignIn(msg) {
  const box = $("#adminBody");
  const form = el("form", "acc-form"), pw = el("input"), go = el("button", "primary small", "Sign in");
  pw.type = "password"; pw.autocomplete = "current-password"; pw.placeholder = "Password"; pw.maxLength = 200; pw.required = true;
  pw.setAttribute("aria-label", "Password");
  form.append(pw, go);
  form.onsubmit = async (e) => {
    e.preventDefault();
    go.disabled = true;
    const r = await api("POST", "/me/login", { password: pw.value });
    go.disabled = false; pw.value = "";
    if (r.ok) { ADM.signedIn = true; renderAdmin(); return; }
    const why = r.data && r.data.error;
    renderSignIn(why === "locked" ? `Too many tries. Try again in ${r.data.minutes || 10} minutes.`
      : why === "setup" ? "Sign-in isn't set up on the site yet." : why === "wrong" ? "That password didn't work." : "Couldn't reach the site.");
  };
  box.replaceChildren(form);
  if (msg) box.append(el("p", "msg err", msg));
  pw.focus();
}
async function renderAdmin(msg, err) {
  const box = $("#adminBody");
  const [pend, pub] = await Promise.all([api("GET", "/me/pending"), api("GET", "/library")]);
  if (pend.status === 401) { ADM.signedIn = false; renderSignIn("You were signed out."); return; }
  box.replaceChildren();
  const out = el("button", "link small", "Sign out"); out.type = "button";
  out.onclick = async () => { await api("POST", "/me/logout"); ADM.signedIn = false; renderSignIn(); };
  box.append(out);
  if (msg) box.append(el("p", "msg" + (err ? " err" : ""), msg));

  const p = entries(pend.data), q = entries(pub.data);
  box.append(el("h2", null, `Waiting for you${p ? ` (${p.length})` : ""}`));
  const pl = el("ul", "adm-list"); box.append(pl);
  if (!p) pl.append(el("li", "muted", "Couldn't load the queue."));
  else if (!p.length) pl.append(el("li", "muted", "Nothing waiting."));
  for (const x of p || []) {
    const li = admRow(x), cv = canvas(SW_W, SW_H);
    li.prepend(cv);
    api("GET", "/me/pending/" + x.id).then((r) => { if (r.ok) return renderImageData(swatchData(), { ...lookFromJSON(r.data), grain: null, vignette: null }, 1).then((d) => ctx2d(cv).putImageData(d, 0, 0)); }).catch(() => {});
    const ok = el("button", "primary small", "Approve"), no = el("button", "ghost small", "Reject");
    ok.type = no.type = "button";
    ok.onclick = () => admAct("POST", "/me/pending/" + x.id, `Approved ${x.name}.`);
    no.onclick = () => admAct("DELETE", "/me/pending/" + x.id, `Rejected ${x.name}.`);
    li.querySelector(".btns").append(ok, no);
    pl.append(li);
  }
  box.append(el("h2", null, "In the library"));
  const ql = el("ul", "adm-list"); box.append(ql);
  if (!q) ql.append(el("li", "muted", "Couldn't load the library."));
  else if (!q.length) ql.append(el("li", "muted", "Nothing published yet."));
  for (const x of q || []) {
    const li = admRow(x), rm = el("button", "ghost small", "Remove"); rm.type = "button";
    rm.onclick = () => admAct("DELETE", "/library/" + x.id, `Removed ${x.name}.`);
    li.querySelector(".btns").append(rm);
    ql.append(li);
  }
}
function admRow(x) {
  const li = el("li", "adm-item"), meta = el("div", "meta"), btns = el("div", "btns");
  meta.append(el("span", "name", x.name), el("span", "sub", (x.by ? "by " + x.by : "anonymous") + (x.created ? " · " + new Date(x.created).toLocaleDateString() : "")));
  li.append(meta, btns);
  return li;
}
async function admAct(method, path, done) {
  const r = await api(method, path);
  if (r.status === 401) { ADM.signedIn = false; renderSignIn("You were signed out."); return; }
  renderAdmin(r.ok ? done : "That didn't work. Try again.", !r.ok);
  if (r.ok && SITE.on) loadLibrary();
}
function savePresetPrefs(look) { try { localStorage.setItem("dump-studio:preset", JSON.stringify({ name: look.name, strength: look.strength })); } catch { /* ignore */ } }

// ---------- saving files ----------
let dl = null;
if (window.claude && typeof window.claude.use === "function") window.claude.use("downloads").then((d) => { dl = d; }).catch(() => {});
async function saveFile(blob, filename) {
  if (dl) {
    const ext = filename.split(".").pop().toLowerCase();
    const name = ["jpg", "jpeg", "png", "txt", "mp4"].includes(ext) ? filename : filename + ".txt";
    try { await dl.save({ filename: name, data: blob }); return true; }
    catch (e) { if (e && e.code === "declined") return false; throw new Error(e && e.message ? e.message : "Saving isn't available here."); }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

// ---------- sharing files ----------
// Phones only open the share sheet right after a tap, and making the files can take longer than
// that. So the files are kept, and the next tap on the same button shares them straight away.
const PHONE = matchMedia("(pointer: coarse)").matches; // phones and tablets
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const MAC = !IOS && /Mac/.test(navigator.platform);
const canShareFiles = () => !!(navigator.canShare && navigator.canShare({ files: [new File([new Blob()], "a.jpg", { type: "image/jpeg" })] }));
/** Only the iPhone and iPad share sheet can save to the camera roll. Android's gallery shows downloads. */
const toPhotos = () => IOS && canShareFiles();
function makeSharer(button, label, readyLabel) {
  const loud = button.classList.contains("primary"); // a main button stays filled in
  let ready = null, working = ""; // ready: {files, key, done}; key says what the files were made from
  const draw = () => {
    const wait = !working && !!ready && !ready.done;
    button.textContent = working || (wait ? readyLabel : typeof label === "function" ? label() : label);
    button.classList.toggle("primary", loud || wait); button.classList.toggle("ghost", !loud && !wait); button.classList.toggle("ready", wait); button.classList.toggle("working", !!working);
  };
  return {
    /** On a phone the progress message can be off screen, so the button says it too. */
    busy(text) { working = text || ""; draw(); },
    draw,
    /** Forget the files once what they were made from has changed. True if they were still waiting for a tap. */
    check(key) { if (!ready || ready.key === key) return false; const waiting = !ready.done; ready = null; draw(); return waiting; },
    files: (key) => (ready && ready.key === key ? ready.files : null),
    /** Returns "shared", "closed" (the person closed the sheet), "tap" (needs a fresh tap) or "cant" (too many or too big). */
    async share(files, key) {
      if (!navigator.canShare({ files })) return "cant";
      working = ""; ready = { files, key, done: false }; draw();
      try { await navigator.share({ files }); } catch (e) {
        if (e && e.name === "AbortError") return "closed";
        if (e && e.name === "NotAllowedError") return "tap";
        throw e;
      }
      if (ready) ready.done = true; // kept, so sharing them again opens right away
      draw();
      return "shared";
    },
  };
}

// ---------- state ----------
const S = { looks: [], lookId: null, strength: 1, photos: [], photoId: null, base: null, shown: null, holding: false, busy: false, stop: false, inCarousel: 0 };
const curLook = () => S.looks.find((l) => l.id === S.lookId) || null;
const curPhoto = () => S.photos.find((p) => p.id === S.photoId) || null;

// ---------- look list ----------
const SW_W = 220, SW_H = 34;
let swatchBase = null;
function swatchData() {
  if (swatchBase) return swatchBase;
  const c = canvas(SW_W, SW_H), g = ctx2d(c);
  for (let x = 0; x < SW_W; x++) {
    const hue = (x / SW_W) * 360;
    const grad = g.createLinearGradient(0, 0, 0, SW_H);
    grad.addColorStop(0, `hsl(${hue} 70% 78%)`); grad.addColorStop(0.5, `hsl(${hue} 55% 50%)`); grad.addColorStop(1, `hsl(${hue} 40% 18%)`);
    g.fillStyle = grad; g.fillRect(x, 0, 1, SW_H);
  }
  return (swatchBase = g.getImageData(0, 0, SW_W, SW_H));
}

function pct(s) { return Math.round(s * 100) + "%"; }

function renderLookList() {
  const ul = $("#lookList"), row = ul.parentElement, at = row.scrollLeft; // on a phone the looks are a row that scrolls
  ul.replaceChildren();
  if (!S.looks.length) { ul.append(el("li", "muted", "No looks yet. Create one, or import a .cube file.")); return; }
  for (const look of S.looks) {
    const li = el("li", "look");
    li.setAttribute("aria-current", look.id === S.lookId);
    li.tabIndex = 0;
    const cv = canvas(SW_W, SW_H);
    li.append(cv);
    renderImageData(swatchData(), { ...look, grain: null, vignette: null }, 1).then((d) => ctx2d(cv).putImageData(d, 0, 0)).catch(() => {});
    const meta = el("div", "meta");
    meta.append(el("span", "name", look.name));
    const bits = [`Opens at ${pct(look.strength)}`];
    if (look.deltaE != null) bits.push(`match ${look.deltaE.toFixed(2)}`);
    meta.append(el("span", "sub", bits.join(" · ")));
    li.append(meta);
    if (look.id === S.lookId) {
      const tools = el("div", "tools");
      const b = (t, fn) => { const x = el("button", "link small", t); x.type = "button"; x.onclick = (e) => { e.stopPropagation(); fn(); }; tools.append(x); };
      b("Rename", () => renameLook(look));
      b("Export .cube", () => exportLook(look));
      if (!look.builtIn && SITE.on && !look.libId) b("Share to the library", () => shareLook(look, tools));
      if (!look.builtIn) b("Delete", () => deleteLook(look));
      li.append(tools);
    }
    const pick = () => selectLook(look.id);
    li.onclick = pick;
    li.onkeydown = (e) => { if (e.target === li && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick(); } };
    ul.append(li);
  }
  row.scrollLeft = at;
  const on = ul.querySelector("[aria-current=true]");
  if (on && row.scrollWidth > row.clientWidth) showIn(row, on);
}

function selectLook(id) {
  S.lookId = id;
  const look = curLook();
  S.strength = look ? look.strength : 1;
  showLook();
  refreshPreview();
}
function showLook() {
  $("#strength").value = Math.round(S.strength * 100);
  updateStrengthLabel();
  renderLookList();
}

function renameLook(look) {
  const li = [...document.querySelectorAll(".look")][S.looks.indexOf(look)];
  const meta = li.querySelector(".meta"), input = el("input");
  input.value = look.name; input.maxLength = 60; input.style.cssText = "width:100%;background:#0b0b0a;border:1px solid var(--line);border-radius:6px;padding:6px;font-size:16px";
  meta.replaceChildren(input); input.focus(); input.select();
  input.onclick = (e) => e.stopPropagation();
  const done = async (keep) => {
    if (keep && input.value.trim()) { look.name = input.value.trim(); look.builtIn ? savePresetPrefs(look) : await storeLook(look); }
    renderLookList();
  };
  input.onkeydown = (e) => { if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); };
  input.onblur = () => done(true);
}

async function exportLook(look) {
  const text = DumpCore.writeCube(look.lut, look.name);
  const safe = look.name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "look";
  try { await saveFile(new Blob([text], { type: "text/plain" }), safe + ".cube"); }
  catch (e) { editMsg(e.message, true); }
}

async function deleteLook(look) {
  const tools = [...document.querySelectorAll(".look")][S.looks.indexOf(look)].querySelector(".tools");
  tools.replaceChildren(el("span", "sub", "Delete this look?"));
  const yes = el("button", "link small", "Delete"), no = el("button", "link small", "Keep");
  yes.onclick = async (e) => { e.stopPropagation(); if (!(await removeLook(look))) return renderLookList(); S.looks = S.looks.filter((l) => l !== look); selectLook(S.looks[0] ? S.looks[0].id : null); };
  no.onclick = (e) => { e.stopPropagation(); renderLookList(); };
  tools.append(yes, no);
}

$("#importCube").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importLook(f); };
async function importLook(f) {
  try {
    const text = await f.text();
    let look;
    if (/^\s*\{/.test(text)) {
      let j; try { j = JSON.parse(text); } catch { throw new Error("That file isn't a .cube or a Dump Studio look."); }
      look = { ...lookFromJSON(j), id: uid(), created: Date.now()};
    } else {
      const { lut, title } = DumpCore.readCube(text);
      const n = DumpCore.lutSize(lut);
      look = { id: uid(), name: title || f.name.replace(/\.cube$/i, ""), lut: n === 33 ? lut : resampleLut(lut, n), vignette: null, grain: null, strength: 1, deltaE: null, created: Date.now()};
    }
    await storeLook(look);
    S.looks.push(look);
    selectLook(look.id);
    editNote(`Imported ${look.name}.`);
  } catch (err) { editMsg(err.message, true); }
}

function resampleLut(lut, n) {
  const m = 33, out = new Float32Array(m * m * m * 3), o = [0, 0, 0];
  for (let r = 0; r < m; r++) for (let g = 0; g < m; g++) for (let b = 0; b < m; b++) {
    DumpCore.lookup(lut, n, r / (m - 1), g / (m - 1), b / (m - 1), o);
    out.set(o, ((r * m + g) * m + b) * 3);
  }
  return out;
}

// ---------- strength ----------
function updateStrengthLabel() {
  $("#strengthOut").textContent = pct(S.strength);
  const look = curLook(), btn = $("#makeDefault");
  if (look && Math.round(S.strength * 100) !== Math.round(look.strength * 100)) {
    btn.hidden = false; btn.textContent = `Make ${pct(S.strength)} the default`;
  } else btn.hidden = true;
  // 100% is your own edit only for a look you made here
  $("#tickText").textContent = look && !look.builtIn && !look.libId && look.deltaE != null ? "Your edit" : "Full look";
}
const strengthInput = $("#strength");
strengthInput.max = MAX_STRENGTH;
strengthInput.oninput = () => { S.strength = strengthInput.value / 100; updateStrengthLabel(); refreshPreview(); };
strengthInput.ondblclick = () => { strengthInput.value = 100; strengthInput.oninput(); };
$("#makeDefault").onclick = async () => {
  const look = curLook(); if (!look) return;
  look.strength = S.strength;
  look.builtIn ? savePresetPrefs(look) : await storeLook(look);
  updateStrengthLabel(); renderLookList();
};

// ---------- photos ----------
let fading = 0;
/** The line under the photo. undo: a link beside it that takes back what just happened. */
function editMsg(t, err = false, undo = null) {
  clearTimeout(fading);
  const m = $("#editMsg"); m.textContent = t || ""; m.classList.toggle("err", !!err);
  if (undo) { const b = el("button", "link small", "Undo"); b.type = "button"; b.onclick = () => { editMsg(""); undo(); }; m.append(" ", b); }
}
/** The same, but it goes away by itself. */
function editNote(t, undo = null) { editMsg(t, false, undo); fading = setTimeout(() => editMsg(""), (undo ? 7000 : 4000) + 60 * t.length); }

const isLookFile = (f) => /\.(cube|json)$/i.test(f.name);
async function addPhotos(files) {
  files = [...files]; // the file input is cleared right after this
  for (const f of files.filter(isLookFile)) await importLook(f);
  const photos = files.filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name));
  if (!photos.length) { if (files.some((f) => !isLookFile(f))) editMsg("Those don't look like photos. Videos go in the Carousel tab.", true); return; }
  const key = (f) => `${f.name}|${f.size}`, have = new Set(S.photos.map((p) => key(p.file)));
  const imgs = photos.filter((f) => !have.has(key(f)) && have.add(key(f))), again = photos.length - imgs.length, failed = [];
  for (let i = 0; i < imgs.length; i++) {
    const f = imgs[i];
    if (imgs.length > 3) editMsg(`Opening photo ${i + 1} of ${imgs.length}…`);
    try {
      // Keep the file and a small thumbnail, not the opened photo: a phone runs out of memory otherwise.
      const L = await loadImage(f), k = Math.max(168 / L.w, 168 / L.h), t = canvas(168, 168), g = t.getContext("2d");
      g.imageSmoothingQuality = "high"; g.drawImage(L.im, (168 - L.w * k) / 2, (168 - L.h * k) / 2, L.w * k, L.h * k);
      closeImage(L);
      S.photos.push({ id: uid(), file: f, name: f.name, w: L.w, h: L.h, thumb: t.toDataURL("image/jpeg", 0.8) });
      t.width = t.height = 0;
    } catch { failed.push(f.name); continue; }
    if (!curPhoto()) selectPhoto(S.photos[0].id); // show the first one while the rest open
  }
  renderStrip();
  updateButtons();
  const skipped = again ? (again === 1 ? "One was already here, so I skipped it." : `${again} were already here, so I skipped them.`) : "";
  if (failed.length) editMsg(`Couldn't open ${failed.length > 3 ? failed.length + " photos" : failed.join(", ")}. Try JPEG or PNG. ${skipped}`, true);
  else if (skipped) editNote(skipped); else editMsg("");
}

function renderStrip() {
  const strip = $("#strip"), at = strip.scrollLeft;
  strip.replaceChildren();
  for (const p of S.photos) {
    const b = el("button", "thumb");
    b.type = "button"; b.setAttribute("aria-current", p.id === S.photoId); b.setAttribute("aria-label", p.name);
    const im = el("img"); im.src = p.thumb; im.alt = ""; im.draggable = false; b.append(im);
    const x = el("span", "x", "×"); x.setAttribute("role", "button"); x.setAttribute("aria-label", "Remove " + p.name);
    x.onclick = (e) => { e.stopPropagation(); removePhoto(p.id); };
    b.append(x);
    b.onclick = () => selectPhoto(p.id);
    b.onkeydown = (e) => { if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removePhoto(p.id); } };
    strip.append(b);
  }
  strip.scrollLeft = at;
  const on = strip.querySelector("[aria-current=true]");
  if (on) showIn(strip, on);
  $("#empty").hidden = S.photos.length > 0;
}

function noPhoto() { S.photoId = S.base = S.shown = null; const c = $("#view"); c.width = c.height = 0; }
function removePhoto(id) {
  const at = S.photos.findIndex((x) => x.id === id), p = S.photos[at], was = S.photoId === id;
  if (!p || S.busy) return;
  S.photos.splice(at, 1);
  if (was) {
    noPhoto();
    if (S.photos.length) selectPhoto(S.photos[Math.min(at, S.photos.length - 1)].id);
  }
  renderStrip(); updateButtons();
  editNote(`Removed ${p.name}.`, () => { S.photos.splice(Math.min(at, S.photos.length), 0, p); selectPhoto(was ? id : S.photoId); updateButtons(); });
}

const clears = document.querySelectorAll(".eclear"); // one for each layout
const clearAll = () => {
  const photos = S.photos, id = S.photoId;
  S.photos = []; noPhoto(); renderStrip(); updateButtons();
  editNote(`Cleared ${photos.length} photo${photos.length === 1 ? "" : "s"}.`, () => { S.photos = [...photos, ...S.photos]; selectPhoto(id); updateButtons(); });
};
clears.forEach((b) => (b.onclick = clearAll));

/** The photo before or after this one. */
function stepPhoto(d) { const p = S.photos[S.photos.indexOf(curPhoto()) + d]; if (p) selectPhoto(p.id); }

async function selectPhoto(id) {
  S.photoId = id;
  const p = curPhoto();
  const v = $("#viewer"), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const max = Math.min(PREVIEW_MAX, Math.round(Math.max(v.clientWidth, v.clientHeight) * dpr) || PREVIEW_MAX);
  const [w, h] = fitSize(p.w, p.h, max);
  renderStrip();
  try {
    const L = await loadImage(p.file);
    if (S.photoId === id) { S.base = drawData(L.im, w, h); S.shown = null; refreshPreview(); }
    closeImage(L);
  } catch (e) { editMsg(e.message, true); }
}

let renderTicket = 0, rendering = false, again = false;
async function refreshPreview() {
  keepSoon();
  if ([sharer.check(shareKey()), oneSharer.check(oneKey())].includes(true)) editMsg("");
  if (!S.base) return;
  if (rendering) { again = true; return; }
  rendering = true;
  const ticket = ++renderTicket, look = curLook();
  try {
    S.shown = look ? await renderImageData(S.base, look, S.strength) : S.base;
    if (ticket === renderTicket) paint();
  } catch (e) { editMsg(e.message, true); }
  rendering = false;
  if (again) { again = false; refreshPreview(); }
}

function paint() {
  const c = $("#view"), d = S.holding || !S.shown ? S.base : S.shown;
  if (!d) return;
  if (c.width !== d.width || c.height !== d.height) { c.width = d.width; c.height = d.height; }
  c.getContext("2d").putImageData(d, 0, 0);
  const v = $("#viewer"), s = Math.min(v.clientWidth / d.width, v.clientHeight / d.height, 1);
  c.style.width = d.width * s + "px"; c.style.height = d.height * s + "px";
  $("#badge").hidden = !(S.holding && curLook());
}
window.addEventListener("resize", () => paint());

function hold(on) {
  S.holding = on; paint();
  if (on && !viewer.classList.contains("held")) { viewer.classList.add("held"); try { localStorage.setItem("dump-studio:held", "1"); } catch { /* the hint comes back next time */ } }
}
const viewer = $("#viewer");
try { if (localStorage.getItem("dump-studio:held")) viewer.classList.add("held"); } catch { /* fine */ }
// Hold to see the original, swipe sideways for the next photo. A finger waits a moment first, so
// scrolling the page over the photo doesn't flash the original.
let press = null;
viewer.addEventListener("pointerdown", (e) => {
  if (!S.base || e.button !== 0) return;
  const finger = e.pointerType === "touch";
  press = { x: e.clientX, y: e.clientY, finger, wait: finger ? setTimeout(() => hold(true), 150) : 0 };
  if (!finger) { viewer.setPointerCapture(e.pointerId); hold(true); }
});
viewer.addEventListener("pointermove", (e) => {
  if (press && press.finger && !S.holding && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) clearTimeout(press.wait);
});
const letGo = (e) => {
  if (!press) return;
  const { x, y, finger, wait } = press, dx = e.clientX - x, held = S.holding;
  press = null; clearTimeout(wait);
  if (held) hold(false);
  else if (finger && e.type === "pointerup" && Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(e.clientY - y)) stepPhoto(dx < 0 ? 1 : -1);
};
viewer.addEventListener("pointerup", letGo);
viewer.addEventListener("pointercancel", letGo);
viewer.addEventListener("contextmenu", (e) => { if (PHONE) e.preventDefault(); });
viewer.addEventListener("keydown", (e) => {
  if (e.key === " " && S.base) { e.preventDefault(); hold(true); }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); stepPhoto(e.key === "ArrowLeft" ? -1 : 1); }
});
viewer.addEventListener("keyup", (e) => { if (e.key === " ") hold(false); });
const hb = $("#holdBtn");
hb.addEventListener("pointerdown", () => hold(true));
["pointerup", "pointerleave", "pointercancel"].forEach((t) => hb.addEventListener(t, () => S.holding && hold(false)));
hb.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); hold(true); } });
hb.addEventListener("keyup", () => hold(false));

// On a phone "save" means the camera roll: through the share sheet on an iPhone, as a download on
// Android. The button in the header saves every photo.
const phoneWay = () => (toPhotos() ? "share" : "save");
function updateButtons() {
  const has = S.photos.length > 0, busy = S.busy, sh = $("#shareAll");
  $("#saveOne").disabled = !has || busy;
  $("#saveAll").disabled = S.photos.length < 2 || busy;
  $("#saveAll").textContent = S.photos.length > 1 ? `Download all ${S.photos.length}` : "Download all";
  sh.hidden = PHONE ? !has : !canShareFiles();
  sh.disabled = !has || busy;
  $("#toDump").disabled = !has || busy;
  clears.forEach((b) => (b.hidden = !has || busy));
  $("#toDump").textContent = S.inCarousel ? "Add to carousel" : "Make a carousel";
  document.body.classList.toggle("phone", PHONE);
  for (const n of document.querySelectorAll("#edit .looks, #edit .strength, #edit .strip-wrap")) n.inert = busy;
  $("#editStop").hidden = !busy; $("#editStop").disabled = S.stop; $("#editStop").textContent = S.stop ? "Stopping…" : "Cancel";
  sharer.check(shareKey()); oneSharer.check(oneKey()); sharer.draw(); if (PHONE) oneSharer.draw();
  keepSoon();
}
$("#editStop").onclick = () => { S.stop = true; updateButtons(); };
const sharer = makeSharer($("#shareAll"), () => (!PHONE ? (MAC ? "AirDrop or share" : "Share") : S.photos.length > 1 ? `Save all ${S.photos.length}` : toPhotos() ? "Save to Photos" : "Save photo"), "Ready. Tap to save");
const oneSharer = makeSharer($("#saveOne"), "Save this photo", "Ready. Tap to save");
const shareKey = () => JSON.stringify([S.photos.map((p) => p.id), S.lookId, S.strength]);
const oneKey = () => JSON.stringify([S.photoId, S.lookId, S.strength]);
async function sharePhotos(files, key, sharer) {
  const how = await sharer.share(files, key), n = files.length;
  if (how === "cant") {
    for (const f of files) { await saveFile(f, f.name); await new Promise((r) => setTimeout(r, 300)); }
    editMsg(`That's more than this phone can share at once, so I downloaded your ${n} photos instead.`);
  } else if (how === "tap") editMsg(`Your ${n > 1 ? n + " photos are" : "photo is"} ready. Tap the button again to save.`);
  else if (how === "shared") editNote("Done."); else editMsg("");
}

const outName = (p) => p.name.replace(/\.[^.]+$/, "") + "_dump.jpg";

async function renderFull(p) {
  const look = curLook();
  // Phones can't make a canvas over about 16.7 megapixels (it comes out blank), so bigger photos are scaled to fit.
  const k = PHONE ? Math.min(1, Math.sqrt(16.7e6 / (p.w * p.h))) : 1, w = Math.floor(p.w * k), h = Math.floor(p.h * k);
  const L = await loadImage(p.file), data = drawData(L.im, w, h);
  closeImage(L);
  const out = look ? await renderImageData(data, look, S.strength, true) : data;
  const c = canvas(w, h);
  c.getContext("2d").putImageData(out, 0, 0);
  const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the JPEG."))), "image/jpeg", 0.95));
  c.width = c.height = 0;
  return blob;
}

async function exportPhotos(list, mode, sh = sharer, keyOf = shareKey) {
  const key = keyOf(), made = mode === "share" && sh.files(key);
  if (made) { // already made: share before anything else, while the tap still counts
    try { await sharePhotos(made, key, sh); } catch (e) { editMsg((e && e.message) || "Something went wrong.", true); }
    return;
  }
  S.busy = true; S.stop = false; updateButtons();
  const files = [], sleep = stayAwake();
  let i = 0;
  try {
    for (; i < list.length; i++) {
      if (S.stop) { editNote(mode === "share" || !i ? "Stopped. Nothing was saved." : `Stopped after ${i} of ${list.length}.`); return; }
      if (PHONE || mode === "share") sh.busy(list.length > 1 ? `Making ${i + 1} of ${list.length}…` : "Making it…");
      editMsg(list.length > 1 ? `Making photo ${i + 1} of ${list.length} at full size…` : "Making the full-size photo…");
      const blob = await renderFull(list[i]);
      if (mode === "share") files.push(new File([blob], outName(list[i]), { type: "image/jpeg" }));
      else if (!(await saveFile(blob, outName(list[i])))) { editNote("Download cancelled."); return; }
    }
    if (mode === "share") {
      if (keyOf() !== key) { editMsg("You changed something while the photos were being made. Tap save again."); return; }
      await sharePhotos(files, key, sh);
      return;
    }
    editMsg(list.length > 1 ? `Downloaded ${list.length} photos.` : `Downloaded ${outName(list[0])}.`);
  } catch (e) {
    if (e && e.name === "AbortError") editMsg(""); else editMsg((e && e.message) || "Something went wrong.", true);
  } finally { sleep(); S.busy = false; sh.busy(""); updateButtons(); }
}
$("#saveOne").onclick = () => curPhoto() && (PHONE ? exportPhotos([curPhoto()], phoneWay(), oneSharer, oneKey) : exportPhotos([curPhoto()], "save"));
$("#saveAll").onclick = () => exportPhotos(S.photos, "save");
$("#shareAll").onclick = () => exportPhotos(S.photos, PHONE ? phoneWay() : "share");

$("#toDump").onclick = () => {
  const detail = { files: S.photos.map((p) => p.file), lookId: S.lookId, strength: S.strength };
  openView("dump");
  window.dispatchEvent(new CustomEvent("dumpadd", { detail }));
};

$("#pickPhotos").onchange = (e) => { addPhotos(e.target.files); e.target.value = ""; };
$("#pickMore").onchange = (e) => { addPhotos(e.target.files); e.target.value = ""; };

// ---------- keeping the photos ----------
// As in the carousel, a refresh doesn't lose your work, and neither does a phone that clears the tab
// while you're in another app. The copies are in this browser's own storage; "Start over" deletes them.
const EK = { store: keeper("dump-studio-edit"), on: false, away: false, saved: new Set(), last: "", timer: 0, busy: false };
const editState = () => JSON.stringify({ ids: S.photos.map((p) => p.id), photoId: S.photoId, lookId: S.lookId, strength: S.strength });
function keepSoon() { if (EK.on) { clearTimeout(EK.timer); EK.timer = setTimeout(keepPhotos, 800); } }
async function keepPhotos() {
  const now = editState();
  if (!EK.on || EK.busy || now === EK.last) return;
  EK.busy = true;
  try { // photos first, then the list that uses them, then clear out what's no longer used
    const photos = S.photos.slice(), want = new Set(photos.map((p) => p.id));
    for (const p of photos) if (EK.on && !EK.saved.has(p.id)) { await EK.store.put(p); EK.saved.add(p.id); }
    if (EK.on) { await EK.store.setState(now); EK.last = now; }
    for (const id of [...EK.saved]) if (EK.on && !want.has(id)) { await EK.store.del(id); EK.saved.delete(id); }
  } catch { EK.on = false; /* a private tab, or no room: it works, it just isn't kept */ }
  EK.busy = false;
  if (editState() !== EK.last) keepSoon();
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") keepPhotos(); });
async function reopenPhotos() {
  try {
    const was = await EK.store.state(), got = [];
    EK.saved = new Set(await EK.store.ids());
    if (was) {
      const o = JSON.parse(was);
      for (const id of o.ids) if (EK.saved.has(id)) got.push(await EK.store.item(id));
      if (got.length) {
        S.photos = [...got, ...S.photos];
        if (S.looks.some((l) => l.id === o.lookId)) { S.lookId = o.lookId; S.strength = num(o.strength, 0, MAX_STRENGTH / 100) ?? 1; showLook(); }
        const id = S.photoId || (got.some((p) => p.id === o.photoId) ? o.photoId : got[0].id);
        if ($("#edit").hidden) S.photoId = id; else selectPhoto(id); // opened when you get to the tab
        renderStrip();
      }
    }
    EK.on = !EK.away; updateButtons();
  } catch { /* no storage here */ }
}
const startKeeping = () => claim("dump-studio-edit", reopenPhotos, async (asked) => {
  EK.away = true;
  if (asked) { while (EK.busy) await new Promise((r) => setTimeout(r, 30)); await keepPhotos(); }
  EK.on = false;
});

// ---------- tabs ----------
// Each tab has its own address, so a refresh stays on it and Back returns to the last one.
const VIEWS = ["edit", "dump", "learn", "library", "about", "admin"];
const HASH = { edit: "#edit", dump: "", learn: "#create", library: "#library", about: "#about", admin: "#admin" }; // admin has no tab
const viewAt = () => VIEWS.find((v) => v !== "dump" && HASH[v] === location.hash) || "dump";
function setView(v) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.view === v));
  for (const x of VIEWS) $("#" + x).hidden = x !== v;
}
function showView(v) {
  setView(v);
  scrollTo(0, 0);
  if (v === "edit") { paint(); if (S.photos.length && !S.base) selectPhoto(S.photoId); }
  if (v === "library" && SITE.on) loadLibrary();
  if (v === "admin") openAdmin();
  window.dispatchEvent(new CustomEvent("dumpview", { detail: v }));
}
function openView(v) {
  if (v !== viewAt()) try { history.pushState(null, "", HASH[v] || location.pathname + location.search); } catch { /* a page inside another page may not */ }
  showView(v);
}
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => openView(b.dataset.view)));
window.addEventListener("hashchange", () => showView(viewAt()));
setView(viewAt());

// ---------- dropping files ----------
// Anywhere on the page: they go to the open tab. Otherwise a near miss makes the browser open the photo and leave.
const drops = { edit: [viewer, addPhotos], learn: [$("#pairDrop"), (f) => addPairFiles(f)] };
const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
const dropZone = () => drops[VIEWS.find((v) => !$("#" + v).hidden)];
const undrag = () => document.querySelectorAll(".drag").forEach((n) => n.classList.remove("drag"));
window.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); const z = dropZone(); if (z) z[0].classList.add("drag"); else e.dataTransfer.dropEffect = "none"; });
window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) undrag(); });
window.addEventListener("drop", (e) => { if (!hasFiles(e)) return; e.preventDefault(); undrag(); const z = dropZone(); if (z) z[1](e.dataTransfer.files); });

// ---------- Create a Look ----------
const L = { pairs: [], result: null, work: null };
const EDIT_HINT = /(^|[\s_\-.()])(vsco|edit|edited|after|graded|export)([\s_\-.()]|$)/i;
const ORIG_HINT = /(^|[\s_\-.()])(orig|original|before|raw)([\s_\-.()]|$)/i;
const stemKey = (n) => n.replace(/\.[^.]+$/, "").toLowerCase().replace(/[\s_\-.()]*(vsco|edit|edited|after|graded|export|orig|original|before|raw|copy|\d{1}\))[\s_\-.()]*/g, "").replace(/[\s_\-.()]+$/g, "");

async function fingerprint(rec) {
  const d = drawData(rec.im, 24, 24), v = new Float32Array(576);
  let s = 0;
  for (let i = 0; i < 576; i++) { v[i] = d.data[i * 4] * 0.2126 + d.data[i * 4 + 1] * 0.7152 + d.data[i * 4 + 2] * 0.0722; s += v[i]; }
  const m = s / 576; let s2 = 0;
  for (let i = 0; i < 576; i++) { v[i] -= m; s2 += v[i] * v[i]; }
  const sd = Math.sqrt(s2 / 576) || 1;
  for (let i = 0; i < 576; i++) v[i] /= sd;
  return v;
}
const corr = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s / a.length; };

function orderPair(a, b) {
  // Return [original, edit]
  const ae = EDIT_HINT.test(a.name), be = EDIT_HINT.test(b.name), ao = ORIG_HINT.test(a.name), bo = ORIG_HINT.test(b.name);
  if (ae && !be) return [b, a]; if (be && !ae) return [a, b];
  if (ao && !bo) return [a, b]; if (bo && !ao) return [b, a];
  return (a.file.lastModified || 0) <= (b.file.lastModified || 0) ? [a, b] : [b, a];
}

async function addPairFiles(files) {
  const imgs = [...files].filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
  const recs = [];
  for (const f of imgs) {
    try { const r = await loadImage(f); recs.push({ file: f, name: f.name, ...r }); }
    catch (e) { learnMsg(e.message, true); }
  }
  // Fill empty slots first.
  const pool = [...recs];
  // 1) pair by file name
  const byKey = new Map();
  for (const r of pool) { const k = stemKey(r.name); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(r); }
  const used = new Set();
  for (const group of byKey.values()) if (group.length === 2) {
    const [o, e] = orderPair(group[0], group[1]);
    L.pairs.push({ id: uid(), orig: o, edit: e }); used.add(o); used.add(e);
  }
  // 2) pair the rest by what's in them
  const rest = pool.filter((r) => !used.has(r));
  for (const r of rest) r.fp = await fingerprint(r);
  const cand = [];
  for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) {
    const a = rest[i], b = rest[j];
    if (Math.abs(a.w / a.h - b.w / b.h) > 0.02) continue; // cropped ones are matched below
    cand.push([corr(a.fp, b.fp), a, b]);
  }
  cand.sort((x, y) => y[0] - x[0]);
  for (const [c, a, b] of cand) {
    if (c < 0.75 || used.has(a) || used.has(b)) continue;
    const [o, e] = orderPair(a, b);
    L.pairs.push({ id: uid(), orig: o, edit: e }); used.add(a); used.add(b);
  }
  // 3) cropped or rotated edits: match details. Skipped for big piles, where it would be slow.
  const odd = rest.filter((r) => !used.has(r));
  if (odd.length > 1 && odd.length <= 16) {
    learnMsg("Matching your photos…");
    try {
      const images = odd.map((r) => lumaOf(r, 600));
      const m = await fitW({ type: "pairUp", images }, images.map((x) => x.buf));
      for (const [i, j] of m.result) {
        const [o, e] = orderPair(odd[i], odd[j]);
        L.pairs.push({ id: uid(), orig: o, edit: e }); used.add(o); used.add(e);
      }
    } catch { /* they can still be paired by hand */ }
    learnMsg("");
  }
  // 4) leftovers: drop into open slots, or start a pair with an empty slot
  for (const r of rest.filter((x) => !used.has(x))) {
    const open = L.pairs.find((p) => !p.orig || !p.edit);
    if (open) { if (!open.orig) open.orig = r; else open.edit = r; }
    else L.pairs.push({ id: uid(), orig: EDIT_HINT.test(r.name) ? null : r, edit: EDIT_HINT.test(r.name) ? r : null });
  }
  L.result = null; $("#result").hidden = true;
  renderPairs();
}

function slotEl(pair, key, label) {
  const rec = pair[key], s = el("label", "slot");
  const im = el("div", "im");
  if (rec) { const i = el("img"); i.src = rec.url; i.alt = ""; im.append(i); } else im.textContent = "+";
  const t = el("div", "t");
  t.append(el("span", "k", label), el("span", "f", rec ? rec.name : "Pick a photo"));
  const inp = el("input"); inp.type = "file"; inp.accept = "image/*"; inp.className = "sr"; inp.setAttribute("aria-label", `${label}: ${rec ? rec.name + ", pick another" : "pick a photo"}`);
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try { pair[key] = { file: f, name: f.name, ...(await loadImage(f)) }; L.result = null; $("#result").hidden = true; renderPairs(); }
    catch (e) { learnMsg(e.message, true); }
  };
  s.append(im, t, inp);
  return s;
}

function renderPairs() {
  const box = $("#pairs");
  box.replaceChildren();
  for (const p of L.pairs) {
    const row = el("div", "pair");
    row.append(slotEl(p, "orig", "Original"), slotEl(p, "edit", "Your edit"));
    const ops = el("div", "ops");
    const sw = el("button", "link small", "Swap"); sw.type = "button";
    sw.onclick = () => { [p.orig, p.edit] = [p.edit, p.orig]; L.result = null; $("#result").hidden = true; renderPairs(); };
    const rm = el("button", "link small", "Remove"); rm.type = "button";
    rm.onclick = () => { L.pairs = L.pairs.filter((x) => x !== p); L.result = null; $("#result").hidden = true; renderPairs(); };
    ops.append(sw, rm);
    row.append(ops);
    box.append(row);
  }
  const add = el("button", "link", "+ Add a pair by hand"); add.type = "button";
  add.onclick = () => { L.pairs.push({ id: uid(), orig: null, edit: null }); renderPairs(); };
  box.append(add);
  const ready = L.pairs.filter(pairReady);
  $("#learnBtn").disabled = !ready.length || L.busy;
  $("#pairCount").textContent = ready.length ? `${ready.length} pair${ready.length > 1 ? "s" : ""} ready` : "";
}
const pairReady = (p) => !!(p.orig && p.edit);
const sameShape = (p) => Math.abs(p.orig.w / p.orig.h - p.edit.w / p.edit.h) <= 0.01;

const intoView = (n, block = "nearest") => n.scrollIntoView({ block, behavior: calm() ? "auto" : "smooth" });
function learnMsg(t, err = false) { const m = $("#learnMsg"); m.textContent = t || ""; m.classList.toggle("err", !!err); if (err) intoView(m); }
function progress(text, frac) {
  if ($("#progress").hidden) { $("#progress").hidden = false; intoView($("#progress")); }
  $("#progText").textContent = text; $("#progBar").style.width = Math.round(frac * 100) + "%";
}

/** A photo's luma at up to `side` px, for lining up and matching. */
function lumaOf(rec, side) {
  const [w, h] = fitSize(rec.w, rec.h, side), s = drawData(rec.im, w, h).data, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = (0.2126 * s[i * 4] + 0.7152 * s[i * 4 + 1] + 0.0722 * s[i * 4 + 2]) / 255;
  return { w, h, buf: d.buffer };
}
/** The original drawn into the edit's frame. M maps original to edit pixels, both full size. */
function drawAligned(im, M, w, h, k = 1, x0 = 0, y0 = 0) {
  const c = canvas(w, h), g = ctx2d(c);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  g.setTransform(M[0] * k, M[3] * k, M[1] * k, M[4] * k, M[2] * k - x0, M[5] * k - y0);
  g.drawImage(im, 0, 0);
  return g.getImageData(0, 0, w, h);
}

async function preparePair(p) {
  const E = p.edit, O = p.orig, notSame = () => new Error(`${O.name} and ${E.name} don't look like the same photo. Swap or fix that pair and try again.`);
  const [w, h] = fitSize(E.w, E.h, WORK_SIDE);
  // Where the edit sits in the original: it may be cropped, straightened or turned.
  const eg = lumaOf(E, WORK_SIDE), og = lumaOf(O, 2000);
  const al = (await fitW({ type: "align", orig: og, edit: eg }, [og.buf, eg.buf])).result;
  if (!al && !sameShape(p)) throw new Error(`Couldn't line up ${O.name} and ${E.name}. Check that they're the same photo, or export the edit uncropped.`);
  let M = [E.w / O.w, 0, 0, 0, E.h / O.h, 0];
  if (al && al.method === "features") {
    const ix = og.w / O.w, iy = og.h / O.h, ex = E.w / eg.w, ey = E.h / eg.h, m = al.M;
    M = [m[0] * ix * ex, m[1] * iy * ex, m[2] * ex, m[3] * ix * ey, m[4] * iy * ey, m[5] * ey];
  }
  const ed = drawData(E.im, w, h), od = drawAligned(O.im, M, w, h, w / E.w);
  const mask = DumpAlign.coverage(M.map((v) => (v * w) / E.w), O.w, O.h, w, h);
  let covered = 0; for (let i = 0; i < mask.length; i++) covered += mask[i];
  if (covered < 0.3 * mask.length) throw new Error(`${E.name} only overlaps a small part of ${O.name}.`);
  // Same photo? correlation of the two luma images
  const fa = new Float32Array(covered), fb = new Float32Array(covered);
  for (let i = 0, k = 0; i < w * h; i++) if (mask[i]) { fa[k] = ed.data[i * 4 + 1]; fb[k++] = od.data[i * 4 + 1]; }
  if (pearson(fa, fb) < 0.5) throw notSame();
  const W = E.w, H = E.h, cs = Math.min(1024, W, H), x0 = Math.floor((W - cs) / 2), y0 = Math.floor((H - cs) / 2);
  const ec = drawData(E.im, cs, cs, -x0, -y0, W, H);
  const oc = drawAligned(O.im, M, cs, cs, 1, x0, y0);
  return {
    msg: { orig: toFloat(od), edit: toFloat(ed), mask: mask.buffer, full: { orig: toFloat(oc), edit: toFloat(ec), fullWidth: W, fullHeight: H, x0, y0 } },
    work: { w, h, orig: od, edit: ed },
  };
}
function pearson(a, b) {
  let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; } ma /= a.length; mb /= b.length;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < a.length; i += 7) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return sab / Math.sqrt(saa * sbb || 1);
}

$("#learnBtn").onclick = async () => {
  const ready = L.pairs.filter(pairReady);
  if (!ready.length) return;
  L.busy = true; renderPairs(); learnMsg(""); $("#result").hidden = true;
  const sleep = stayAwake();
  try {
    progress("Lining up your photos", 0.02);
    const prepped = [];
    for (let i = 0; i < ready.length; i++) {
      progress(ready.length > 1 ? `Lining up pair ${i + 1} of ${ready.length}` : "Lining up your photos", 0.02 + (0.03 * i) / ready.length);
      await new Promise((r) => setTimeout(r, 0));
      prepped.push(await preparePair(ready[i]));
    }
    const transfer = [];
    for (const p of prepped) { transfer.push(p.msg.orig.buf, p.msg.edit.buf, p.msg.mask, p.msg.full.orig.buf, p.msg.full.edit.buf); }
    const r = await fitW({ type: "fit", pairs: prepped.map((p) => p.msg) }, transfer, progress);
    L.result = { ...r.result, lut: new Float32Array(r.result.lut), pairs: ready, work: prepped.map((p) => p.work) };
    progress("Done", 1);
    await showResult();
  } catch (e) { learnMsg(e.message, true); }
  finally { sleep(); L.busy = false; $("#progress").hidden = true; renderPairs(); }
};

function scoreWords(de) {
  if (de < 1) return ["Practically the same as your edits", "Most people can't see a difference under 1."];
  if (de < 2) return ["Very close to your edits", "Side by side, you might spot small shifts in a few colors."];
  if (de < 3.5) return ["Close to your edits", "Adding more pairs with different light should help."];
  return ["A rough match", "Your edits may vary a lot from photo to photo. More pairs, or pairs edited the same way, will help."];
}

async function showResult() {
  const R = L.result, [head, text] = scoreWords(R.deltaE);
  $("#scoreNum").textContent = R.deltaE.toFixed(2);
  $("#scoreHead").textContent = head;
  $("#scoreText").textContent = `${text} The number is the average color difference from your edits on spots it didn't learn from (lower is better).`;
  const box = $("#compares"); box.replaceChildren();
  const look = { lut: R.lut, vignette: R.vignette, grain: R.grain };
  for (let i = 0; i < R.pairs.length; i++) {
    const p = R.pairs[i], wk = R.work[i], sc = R.scores[i];
    const [tw, th] = fitSize(wk.w, wk.h, 520);
    const small = (d) => { const c = canvas(wk.w, wk.h); c.getContext("2d").putImageData(d, 0, 0); const s = canvas(tw, th), g = s.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(c, 0, 0, tw, th); return s; };
    const eC = small(wk.edit);
    const base = ctx2d(small(wk.orig)).getImageData(0, 0, tw, th);
    const mC = canvas(tw, th);
    renderImageData(base, look, 1).then((d) => mC.getContext("2d").putImageData(d, 0, 0));
    const card = el("figure", "cmp"); card.style.margin = "0";
    const imgs = el("div", "imgs"); imgs.append(eC, mC);
    eC.style.aspectRatio = mC.style.aspectRatio = `${tw}/${th}`;
    const cap = el("figcaption", "cap");
    const left = el("span"); left.append(el("b", null, p.edit.name)); left.append(document.createTextNode(" · yours, then the look"));
    cap.append(left, el("span", null, sc.deltaE.toFixed(2)));
    card.append(imgs, cap);
    box.append(card);
  }
  $("#progress").hidden = true; $("#result").hidden = false;
  intoView($("#result"), "start");
  if (!PHONE) $("#lookName").focus({ preventScroll: true }); // on a phone that would open the keyboard over the result
}

$("#saveLook").onclick = async () => {
  const R = L.result; if (!R) return;
  const look = { id: uid(), name: $("#lookName").value.trim() || "My look", lut: R.lut, vignette: R.vignette, grain: R.grain, strength: 1, deltaE: R.deltaE, created: Date.now()};
  await storeLook(look);
  S.looks.push(look);
  selectLook(look.id);
  learnMsg(storageOk ? "" : "Saved for now. This browser won't keep it after you close the page.");
  openView("edit");
  editNote(S.photos.length ? `Saved ${look.name}. Here it is on your photos.` : `Saved ${look.name}. Add photos to try it.`);
};

$("#pickPairs").onchange = (e) => { addPairFiles(e.target.files); e.target.value = ""; };

// ---------- for the carousel maker (carousel.js) ----------
window.DumpApp = {
  el, canvas, ctx2d, fitSize, loadImage, closeImage, saveFile, canShareFiles, toPhotos, makeSharer, keeper, claim, PHONE, MAC, renderImageData, stayAwake, showIn, calm, drops,
  looks: () => S.looks, curLookId: () => S.lookId, inCarousel: (n) => { S.inCarousel = n; $("#toDump").textContent = n ? "Add to carousel" : "Make a carousel"; },
};

// ---------- start ----------
(async () => {
  const preset = presetLook();
  const saved = (await loadLooks()).sort((a, b) => a.created - b.created);
  S.looks = [...(preset ? [preset] : []), ...saved];
  renderLookList(); renderPairs(); renderStrip(); updateButtons();
  selectLook(S.looks[0] ? S.looks[0].id : null);
  showView(viewAt()); // the looks are here now, so the carousel can use them
  startKeeping();
  if (onSiteHost() && (await loadLibrary())) renderLookList(); // shows "Share to the library"
})();
}
