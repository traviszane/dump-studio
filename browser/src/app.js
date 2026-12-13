{
// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MAX_STRENGTH = 150; // percent
const WORK_SIDE = 1600;
const PREVIEW_MAX = 1800;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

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

const lookPayload = (look) => ({ lut: look.lut, vignette: look.vignette, grain: look.grain });

async function renderImageData(imgData, look, strength) {
  const buf = imgData.data.buffer.slice(0);
  const r = await renderW({ type: "render", buf, w: imgData.width, h: imgData.height, look: lookPayload(look), strength }, [buf]);
  return new ImageData(new Uint8ClampedArray(r.buf), imgData.width, imgData.height);
}

// ---------- image loading ----------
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
const DB = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open("dump-studio", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("looks", { keyPath: "id" });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => { const t = db.transaction("looks", mode), s = t.objectStore("looks"), r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); });
  };
  return { all: () => tx("readonly", (s) => s.getAll()), put: (v) => tx("readwrite", (s) => s.put(v)), del: (id) => tx("readwrite", (s) => s.delete(id)) };
})();
let storageOk = true;
const memLooks = new Map();
async function storeLook(look) {
  const rec = { ...look, lut: look.lut.buffer.slice(0) };
  if (storageOk) { try { await DB.put(rec); return; } catch { storageOk = false; } }
  memLooks.set(look.id, look);
}
async function removeLook(id) { if (storageOk) { try { await DB.del(id); } catch { /* ignore */ } } memLooks.delete(id); }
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
function savePresetPrefs(look) { try { localStorage.setItem("dump-studio:preset", JSON.stringify({ name: look.name, strength: look.strength })); } catch { /* ignore */ } }

// ---------- saving files ----------
let dl = null;
if (window.claude && typeof window.claude.use === "function") window.claude.use("downloads").then((d) => { dl = d; }).catch(() => {});
async function saveFile(blob, filename) {
  if (dl) {
    const ext = filename.split(".").pop().toLowerCase();
    const name = ["jpg", "jpeg", "png", "txt"].includes(ext) ? filename : filename + ".txt";
    try { await dl.save({ filename: name, data: blob }); return true; }
    catch (e) { if (e && e.code === "declined") return false; throw new Error(e && e.message ? e.message : "Saving isn't available here."); }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

// ---------- state ----------
const S = { looks: [], lookId: null, strength: 1, photos: [], photoId: null, base: null, shown: null, holding: false, busy: false };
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
  const ul = $("#lookList");
  ul.replaceChildren();
  if (!S.looks.length) { ul.append(el("li", "muted", "No looks yet. Learn one, or import a .cube file.")); return; }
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
      if (!look.builtIn) b("Delete", () => deleteLook(look));
      li.append(tools);
    }
    const pick = () => selectLook(look.id);
    li.onclick = pick;
    li.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } };
    ul.append(li);
  }
}

function selectLook(id) {
  S.lookId = id;
  const look = curLook();
  S.strength = look ? look.strength : 1;
  $("#strength").value = Math.round(S.strength * 100);
  updateStrengthLabel();
  renderLookList();
  refreshPreview();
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
  yes.onclick = async (e) => { e.stopPropagation(); await removeLook(look.id); S.looks = S.looks.filter((l) => l !== look); selectLook(S.looks[0] ? S.looks[0].id : null); };
  no.onclick = (e) => { e.stopPropagation(); renderLookList(); };
  tools.append(yes, no);
}

$("#importCube").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try {
    const { lut, title } = DumpCore.readCube(await f.text());
    const n = DumpCore.lutSize(lut);
    const look = { id: uid(), name: title || f.name.replace(/\.cube$/i, ""), lut: n === 33 ? lut : resampleLut(lut, n), vignette: null, grain: null, strength: 1, deltaE: null, created: Date.now() };
    await storeLook(look);
    S.looks.push(look);
    selectLook(look.id);
    editMsg(`Imported ${look.name}.`);
  } catch (err) { editMsg(err.message, true); }
};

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
    btn.hidden = false; btn.textContent = `Make ${pct(S.strength)} this look's default`;
  } else btn.hidden = true;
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
function editMsg(t, err = false) { const m = $("#editMsg"); m.textContent = t || ""; m.classList.toggle("err", !!err); }

async function addPhotos(files) {
  const imgs = [...files].filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name));
  if (!imgs.length) return;
  for (const f of imgs) {
    try {
      const L = await loadImage(f);
      S.photos.push({ id: uid(), file: f, name: f.name, ...L });
    } catch (e) { editMsg(e.message, true); }
  }
  renderStrip();
  if (!curPhoto() && S.photos.length) selectPhoto(S.photos[0].id);
  updateButtons();
}

function renderStrip() {
  const strip = $("#strip");
  strip.replaceChildren();
  for (const p of S.photos) {
    const b = el("button", "thumb");
    b.type = "button"; b.setAttribute("aria-current", p.id === S.photoId); b.setAttribute("aria-label", p.name);
    const im = el("img"); im.src = p.url; im.alt = ""; b.append(im);
    const x = el("span", "x", "×"); x.setAttribute("role", "button"); x.setAttribute("aria-label", "Remove " + p.name);
    x.onclick = (e) => { e.stopPropagation(); removePhoto(p.id); };
    b.append(x);
    b.onclick = () => selectPhoto(p.id);
    strip.append(b);
  }
  $("#empty").hidden = S.photos.length > 0;
}

function removePhoto(id) {
  const p = S.photos.find((x) => x.id === id);
  if (p) URL.revokeObjectURL(p.url);
  S.photos = S.photos.filter((x) => x.id !== id);
  if (S.photoId === id) {
    S.photoId = null; S.base = null; S.shown = null;
    const c = $("#view"); c.width = c.height = 0;
    if (S.photos.length) selectPhoto(S.photos[0].id);
  }
  renderStrip(); updateButtons();
}

function selectPhoto(id) {
  S.photoId = id;
  const p = curPhoto();
  const v = $("#viewer"), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const max = Math.min(PREVIEW_MAX, Math.round(Math.max(v.clientWidth, v.clientHeight) * dpr) || PREVIEW_MAX);
  const [w, h] = fitSize(p.w, p.h, max);
  S.base = drawData(p.im, w, h);
  S.shown = null;
  renderStrip();
  refreshPreview();
}

let renderTicket = 0, rendering = false, again = false;
async function refreshPreview() {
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

function hold(on) { S.holding = on; paint(); }
const viewer = $("#viewer");
viewer.addEventListener("pointerdown", (e) => { if (S.base && e.button === 0) { viewer.setPointerCapture(e.pointerId); hold(true); } });
viewer.addEventListener("pointerup", () => hold(false));
viewer.addEventListener("pointercancel", () => hold(false));
viewer.addEventListener("keydown", (e) => { if (e.key === " " && S.base) { e.preventDefault(); hold(true); } });
viewer.addEventListener("keyup", (e) => { if (e.key === " ") hold(false); });
const hb = $("#holdBtn");
hb.addEventListener("pointerdown", () => hold(true));
["pointerup", "pointerleave", "pointercancel"].forEach((t) => hb.addEventListener(t, () => S.holding && hold(false)));
hb.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); hold(true); } });
hb.addEventListener("keyup", () => hold(false));

function updateButtons() {
  const has = S.photos.length > 0, busy = S.busy;
  $("#saveOne").disabled = !has || busy;
  $("#saveAll").disabled = S.photos.length < 2 || busy;
  $("#saveAll").textContent = S.photos.length > 1 ? `Download all ${S.photos.length}` : "Download all";
  const sh = $("#shareAll");
  sh.hidden = !(navigator.canShare && navigator.canShare({ files: [new File([new Blob()], "a.jpg", { type: "image/jpeg" })] }));
  sh.disabled = !has || busy;
}

const outName = (p) => p.name.replace(/\.[^.]+$/, "") + "_dump.jpg";

async function renderFull(p) {
  const look = curLook();
  const data = drawData(p.im, p.w, p.h);
  const out = look ? await renderImageData(data, look, S.strength) : data;
  const c = canvas(p.w, p.h);
  c.getContext("2d").putImageData(out, 0, 0);
  const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the JPEG."))), "image/jpeg", 0.95));
  c.width = c.height = 0;
  return blob;
}

async function exportPhotos(list, mode) {
  S.busy = true; updateButtons();
  const files = [];
  try {
    for (let i = 0; i < list.length; i++) {
      editMsg(list.length > 1 ? `Making photo ${i + 1} of ${list.length} at full size…` : "Making the full-size photo…");
      const blob = await renderFull(list[i]);
      if (mode === "share") files.push(new File([blob], outName(list[i]), { type: "image/jpeg" }));
      else if (!(await saveFile(blob, outName(list[i])))) { editMsg("Download cancelled."); return; }
    }
    if (mode === "share") { editMsg(""); await navigator.share({ files }); }
    editMsg(mode === "share" ? "" : list.length > 1 ? `Downloaded ${list.length} photos.` : `Downloaded ${outName(list[0])}.`);
  } catch (e) {
    if (e && e.name === "AbortError") editMsg(""); else editMsg((e && e.message) || "Something went wrong.", true);
  } finally { S.busy = false; updateButtons(); }
}
$("#saveOne").onclick = () => curPhoto() && exportPhotos([curPhoto()], "save");
$("#saveAll").onclick = () => exportPhotos(S.photos, "save");
$("#shareAll").onclick = () => exportPhotos(S.photos, "share");

$("#pickPhotos").onchange = (e) => { addPhotos(e.target.files); e.target.value = ""; };
$("#pickMore").onchange = (e) => { addPhotos(e.target.files); e.target.value = ""; };

function dropZone(node, onFiles) {
  node.addEventListener("dragover", (e) => { e.preventDefault(); node.classList.add("drag"); });
  node.addEventListener("dragleave", () => node.classList.remove("drag"));
  node.addEventListener("drop", (e) => { e.preventDefault(); node.classList.remove("drag"); onFiles(e.dataTransfer.files); });
}
dropZone(viewer, addPhotos);

// ---------- tabs ----------
function showView(v) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.view === v));
  $("#edit").hidden = v !== "edit"; $("#learn").hidden = v !== "learn";
  if (v === "edit") paint();
}
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => showView(b.dataset.view)));

// ---------- Learn a look ----------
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
    if (Math.abs(a.w / a.h - b.w / b.h) > 0.02) continue;
    cand.push([corr(a.fp, b.fp), a, b]);
  }
  cand.sort((x, y) => y[0] - x[0]);
  for (const [c, a, b] of cand) {
    if (c < 0.75 || used.has(a) || used.has(b)) continue;
    const [o, e] = orderPair(a, b);
    L.pairs.push({ id: uid(), orig: o, edit: e }); used.add(a); used.add(b);
  }
  // 3) leftovers: drop into open slots, or start a pair with an empty slot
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
  const inp = el("input"); inp.type = "file"; inp.accept = "image/*"; inp.hidden = true;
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
    if (p.orig && p.edit && Math.abs(p.orig.w / p.orig.h - p.edit.w / p.edit.h) > 0.01)
      row.append(el("p", "warn", "These two aren't the same shape. Cropped edits don't work here yet, so export the edit uncropped."));
    box.append(row);
  }
  const add = el("button", "link", "+ Add a pair by hand"); add.type = "button";
  add.onclick = () => { L.pairs.push({ id: uid(), orig: null, edit: null }); renderPairs(); };
  box.append(add);
  const ready = L.pairs.filter(pairReady);
  $("#learnBtn").disabled = !ready.length || L.busy;
  $("#pairCount").textContent = ready.length ? `${ready.length} pair${ready.length > 1 ? "s" : ""} ready` : "";
}
const pairReady = (p) => p.orig && p.edit && Math.abs(p.orig.w / p.orig.h - p.edit.w / p.edit.h) <= 0.01;

function learnMsg(t, err = false) { const m = $("#learnMsg"); m.textContent = t || ""; m.classList.toggle("err", !!err); }
function progress(text, frac) { $("#progress").hidden = false; $("#progText").textContent = text; $("#progBar").style.width = Math.round(frac * 100) + "%"; }

function preparePair(p) {
  const E = p.edit, O = p.orig;
  const [w, h] = fitSize(E.w, E.h, WORK_SIDE);
  const ed = drawData(E.im, w, h), od = drawData(O.im, w, h);
  // Same photo? correlation of the two luma images
  const fa = new Float32Array(w * h), fb = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { fa[i] = ed.data[i * 4 + 1]; fb[i] = od.data[i * 4 + 1]; }
  const W = E.w, H = E.h, cs = Math.min(1024, W, H), x0 = Math.floor((W - cs) / 2), y0 = Math.floor((H - cs) / 2);
  const ec = drawData(E.im, cs, cs, -x0, -y0, W, H);
  const oc = drawData(O.im, cs, cs, -x0, -y0, W, H);
  return {
    msg: { orig: toFloat(od), edit: toFloat(ed), full: { orig: toFloat(oc), edit: toFloat(ec), fullWidth: W, fullHeight: H, x0, y0 } },
    same: pearson(fa, fb), work: { w, h, orig: od, edit: ed },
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
  try {
    progress("Lining up your photos", 0.02);
    const prepped = [];
    for (let i = 0; i < ready.length; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const pp = preparePair(ready[i]);
      if (pp.same < 0.5) throw new Error(`${ready[i].orig.name} and ${ready[i].edit.name} don't look like the same photo. Swap or fix that pair and try again.`);
      prepped.push(pp);
    }
    const transfer = [];
    for (const p of prepped) { transfer.push(p.msg.orig.buf, p.msg.edit.buf, p.msg.full.orig.buf, p.msg.full.edit.buf); }
    const r = await fitW({ type: "fit", pairs: prepped.map((p) => p.msg) }, transfer, progress);
    L.result = { ...r.result, lut: new Float32Array(r.result.lut), pairs: ready, work: prepped.map((p) => p.work) };
    progress("Done", 1);
    await showResult();
  } catch (e) { learnMsg(e.message, true); }
  finally { L.busy = false; $("#progress").hidden = true; renderPairs(); }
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
  $("#result").hidden = false;
  $("#lookName").focus();
}

$("#saveLook").onclick = async () => {
  const R = L.result; if (!R) return;
  const look = { id: uid(), name: $("#lookName").value.trim() || "My look", lut: R.lut, vignette: R.vignette, grain: R.grain, strength: 1, deltaE: R.deltaE, created: Date.now() };
  await storeLook(look);
  S.looks.push(look);
  selectLook(look.id);
  learnMsg(storageOk ? "" : "Saved for now. This browser won't keep it after you close the page.");
  showView("edit");
  editMsg(`Saved ${look.name}. Add photos to try it.`);
};

$("#pickPairs").onchange = (e) => { addPairFiles(e.target.files); e.target.value = ""; };
dropZone($("#pairDrop"), addPairFiles);
$("#pairDrop").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#pickPairs").click(); } };

// ---------- start ----------
(async () => {
  const preset = presetLook();
  const saved = (await loadLooks()).sort((a, b) => a.created - b.created);
  S.looks = [...(preset ? [preset] : []), ...saved];
  renderLookList(); renderPairs(); renderStrip(); updateButtons();
  selectLook(S.looks[0] ? S.looks[0].id : null);
})();
}
