{
// Carousel maker (Dump Builder), photos only. Uses DumpBuilder (dump.js) for the math and
// window.DumpApp (app.js) for looks, rendering and saving. Photos never leave the browser.
const B = self.DumpBuilder, A = window.DumpApp;
const $ = (s) => document.querySelector(s);
const el = A.el;
const RATIOS = { "4:5": [1080, 1350], "3:4": [1080, 1440] };
const PREVIEW_W = 720, THUMB_W = 96;
const MAX_ITEMS = B.DUMP.maxSlides * B.DUMP.maxPerSlide;
const VIDEO = /\.(mov|mp4|m4v|webm|avi|3gp)$/i;
const DEFAULTS = { ratio: "4:5", slides: 0, order: "time", style: "mosaic", gutter: 14, margin: 40, radius: 12, bg: "auto", color: "#f4f1ec", palette: ["#f4f1ec", "#e8d9c8", "#d9e4dc"], caption: false, lookId: null, strength: 1 };
const KEY = "dump-studio:carousel";

let set = { ...DEFAULTS };
try { set = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
const saveSet = () => { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch { /* ignore */ } };

const C = {
  all: new Map(), items: [], slides: [], pinned: {}, focus: {}, zoom: {}, hero: {}, seed: 0,
  sel: null, swap: false, cur: 0, busy: false, looked: new Map(), lookKey: "", layouts: new Map(), crops: new Map(),
};
const hist = [], fut = [];
const item = (id) => C.all.get(id);
const size = () => RATIOS[set.ratio] || RATIOS["4:5"];

// ---------- history ----------
function snap() {
  return JSON.stringify({ items: C.items.map((it) => it.id), slides: C.slides, pinned: C.pinned, focus: C.focus, zoom: C.zoom, hero: C.hero, seed: C.seed, set });
}
function restore(s) {
  const o = JSON.parse(s);
  C.items = o.items.map(item).filter(Boolean); C.slides = o.slides; C.pinned = o.pinned; C.focus = o.focus; C.zoom = o.zoom; C.hero = o.hero; C.seed = o.seed;
  const lookChanged = o.set.lookId !== set.lookId || o.set.strength !== set.strength;
  set = o.set; saveSet(); syncControls(); C.sel = null; C.swap = false;
  if (lookChanged) applyLook(); else renderAll();
}
function remember() { hist.push(snap()); if (hist.length > 100) hist.shift(); fut.length = 0; updateUndo(); }
function undo() { if (!hist.length || C.busy) return; fut.push(snap()); restore(hist.pop()); updateUndo(); }
function redo() { if (!fut.length || C.busy) return; hist.push(snap()); restore(fut.pop()); updateUndo(); }
function updateUndo() { $("#dUndo").disabled = !hist.length; $("#dRedo").disabled = !fut.length; }

// ---------- messages ----------
function msg(t, err = false) { const m = $("#dumpMsg"); m.textContent = t || ""; m.classList.toggle("err", !!err); }
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------- adding photos ----------
let faceDetector = null;
try { if ("FaceDetector" in self) faceDetector = new self.FaceDetector({ fastMode: true, maxDetectedFaces: 12 }); } catch { faceDetector = null; }

async function findFaces(cv) {
  if (!faceDetector) return [];
  try {
    const found = await faceDetector.detect(cv);
    return found.map((f) => { const b = f.boundingBox; return { x: b.x / cv.width, y: b.y / cv.height, w: b.width / cv.width, h: b.height / cv.height }; });
  } catch { return []; }
}

async function addFiles(list) {
  if (C.busy) return;
  const files = [...list];
  const videos = files.filter((f) => (f.type || "").startsWith("video/") || VIDEO.test(f.name));
  const photos = files.filter((f) => !videos.includes(f) && ((f.type || "").startsWith("image/") || /\.(jpe?g|png|heic|heif|webp|gif|avif)$/i.test(f.name)));
  if (!photos.length) { msg(videos.length ? "Videos aren't in the carousel maker yet. Photos work now, and video comes next." : "Those don't look like photos.", !!videos.length); return; }
  C.busy = true; updateButtons();
  const failed = [];
  try {
    for (let i = 0; i < photos.length; i++) {
      msg(`Reading photo ${i + 1} of ${photos.length}…`);
      const f = photos[i];
      let time = null;
      try { time = B.exifDate(await f.slice(0, 1 << 20).arrayBuffer()); } catch { /* no date */ }
      let im;
      try { im = await A.loadImage(f); } catch { failed.push(f.name); continue; }
      const [pw, ph] = A.fitSize(im.w, im.h, B.DUMP.proxyLongEdge);
      const proxy = A.canvas(pw, ph), g = A.ctx2d(proxy);
      g.imageSmoothingQuality = "high"; g.drawImage(im.im, 0, 0, pw, ph);
      URL.revokeObjectURL(im.url);
      const faces = await findFaces(proxy);
      const a = B.analyze(g.getImageData(0, 0, pw, ph).data, pw, ph, faces);
      a.w = im.w; a.h = im.h;
      const it = { id: "d" + Math.random().toString(36).slice(2, 10), name: f.name, file: f, w: im.w, h: im.h, time: time ?? (f.lastModified || null), exif: time != null, proxy, a, video: false, score: 0 };
      C.all.set(it.id, it);
      if (i === 0) remember();
      C.items.push(it);
      if (i % 4 === 3) await tick();
    }
    const scores = B.scoreItems(C.items);
    C.items.forEach((it, i) => { it.score = scores[i]; });
    if (C.items.length > MAX_ITEMS) {
      const keep = new Set(B.trimToFit(C.items, MAX_ITEMS));
      const dropped = C.items.length - keep.size;
      C.items = C.items.filter((it) => keep.has(it.id));
      failed.push(`${dropped} extra photo${dropped > 1 ? "s" : ""} (20 slides hold ${MAX_ITEMS}; I left out the closest repeats)`);
    }
    regenerate();
    await applyLook(true);
    const notes = [];
    if (videos.length) notes.push(`${videos.length} video${videos.length > 1 ? "s" : ""} left out, since video comes in the next version`);
    if (failed.length) notes.push(`couldn't open ${failed.length > 3 ? failed.length + " files" : failed.join(", ")}${failed.some((n) => /hei[cf]$/i.test(n)) ? " (this browser can't read HEIC; Safari can)" : ""}`);
    msg(notes.map((t) => t[0].toUpperCase() + t.slice(1) + ".").join(" "), !!failed.length);
  } finally { C.busy = false; updateButtons(); }
}

// ---------- planning ----------
function regenerate() {
  const ordered = B.orderItems(C.items, set.order);
  const n = ordered.length;
  if (!n) { C.slides = []; syncControls(); renderAll(); return; }
  const S = Math.min(n, set.slides || B.defaultSlideCount(n));
  const have = new Set(C.items.map((it) => it.id));
  const locked = C.slides.map((s, index) => (s.locked ? { index, ids: s.ids.filter((id) => have.has(id)) } : null)).filter((l) => l && l.ids.length);
  const pinned = {};
  for (const [id, k] of Object.entries(C.pinned)) if (have.has(id)) pinned[id] = k;
  const plan = B.planSlides(ordered, Math.max(S, locked.length + (n > locked.reduce((s, l) => s + l.ids.length, 0) ? 1 : 0)), { lockedSlides: locked, pinned, seed: C.seed, jitter: C.seed ? 1.2 : 0 });
  const lockKeys = new Set(locked.map((l) => [...l.ids].sort().join(",")));
  C.slides = plan.map((ids) => ({ ids, locked: lockKeys.has([...ids].sort().join(",")) }));
  C.cur = Math.min(C.cur, C.slides.length - 1);
  syncControls();
  renderAll();
}

function heroIndex(s) {
  const pref = s.ids.findIndex((id) => C.hero[id]);
  if (pref >= 0) return pref;
  let best = 0;
  s.ids.forEach((id, i) => { if ((item(id).score || 0) > (item(s.ids[best]).score || 0)) best = i; });
  return best;
}

function layoutFor(i) {
  const s = C.slides[i], [W, H] = size(), hero = heroIndex(s);
  const o = { style: set.style, W, H, gutter: set.gutter, margin: set.margin, caption: set.caption, seed: C.seed * 31 + i + 1 };
  const key = JSON.stringify([s.ids, hero, o]);
  let L = C.layouts.get(key);
  if (!L) {
    L = B.layoutSlide(s.ids.map((id) => item(id).w / item(id).h), hero, o);
    if (C.layouts.size > 400) C.layouts.clear();
    C.layouts.set(key, L);
  }
  return L;
}

function cropFor(it, cell) {
  const ar = cell.w / cell.h, f = C.focus[it.id] || null, z = C.zoom[it.id] || 1;
  const key = `${it.id}|${ar.toFixed(3)}|${f ? f.x.toFixed(4) + "," + f.y.toFixed(4) : ""}|${z}`;
  let c = C.crops.get(key);
  if (!c) { c = B.smartCrop(it.a, ar, f, z); if (C.crops.size > 2000) C.crops.clear(); C.crops.set(key, c); }
  return c;
}

function background(i) {
  const s = C.slides[i];
  if (set.bg === "solid") return set.color;
  if (set.bg === "palette") return set.palette[i % set.palette.length];
  return B.slideBackground(s.ids.map((id) => item(id).a), "auto", set.bg === "autodark");
}
const isDark = (hexc) => { const v = parseInt(hexc.slice(1), 16), r = v >> 16, g = (v >> 8) & 255, b = v & 255; return 0.299 * r + 0.587 * g + 0.114 * b < 128; };

// ---------- painting ----------
function rr(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
}

function cellRadius(cell) {
  if (cell.radius != null) return cell.radius;
  if (cell.frame) return 1;
  return set.radius;
}

/**
 * Paint slide i into g at scale k (layout px -> canvas px). src(cell, it) gives
 * {img, sx, sy, sw, sh}: what to draw in that cell.
 */
function paintSlide(g, i, k, src) {
  const [W, H] = size(), L = layoutFor(i), s = C.slides[i], bg = background(i);
  g.save(); g.setTransform(k, 0, 0, k, 0, 0);
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  for (const d of L.decor) {
    if (d.type !== "strip") continue;
    g.fillStyle = "#121110"; rr(g, d.x, d.y, d.w, d.h, 6); g.fill();
    const hw = d.hole * 0.42, hh = d.hole * 0.6, step = d.hole * 1.25;
    g.fillStyle = bg;
    for (let y = d.y + step * 0.4; y + hh < d.y + d.h; y += step) {
      rr(g, d.x + (d.hole - hw) / 2, y, hw, hh, 3); g.fill();
      rr(g, d.x + d.w - d.hole + (d.hole - hw) / 2, y, hw, hh, 3); g.fill();
    }
  }
  for (const cell of L.cells) {
    const it = item(s.ids[cell.i]);
    g.save();
    if (cell.rot) { g.translate(cell.cx, cell.cy); g.rotate(cell.rot); g.translate(-cell.cx, -cell.cy); }
    if (cell.frame) {
      g.shadowColor = "rgba(0,0,0,.28)"; g.shadowBlur = 22; g.shadowOffsetY = 8;
      g.fillStyle = cell.frame.color; rr(g, cell.frame.x, cell.frame.y, cell.frame.w, cell.frame.h, 3); g.fill();
      g.shadowColor = "transparent";
    }
    rr(g, cell.x, cell.y, cell.w, cell.h, cellRadius(cell)); g.clip();
    const p = src(cell, it);
    g.imageSmoothingQuality = "high";
    g.drawImage(p.img, p.sx, p.sy, p.sw, p.sh, cell.x, cell.y, cell.w, cell.h);
    g.restore();
    for (const t of cell.tape || []) {
      g.save(); g.translate(t.x + t.w / 2, t.y + t.h / 2); g.rotate(t.rot);
      g.fillStyle = "rgba(236,226,196,.86)"; g.fillRect(-t.w / 2, -t.h / 2, t.w, t.h);
      g.restore();
    }
  }
  if (L.caption) {
    const first = s.ids.map(item).find((it) => it.exif && it.time);
    const text = first ? new Date(first.time).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(first.time).getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "";
    if (text) {
      g.fillStyle = isDark(bg) ? "rgba(255,255,255,.86)" : "rgba(20,18,16,.82)";
      g.font = `600 ${Math.round(L.caption.h * 0.42)}px Figtree, system-ui, sans-serif`;
      g.textBaseline = "middle";
      g.fillText(text, L.caption.x + 2, L.caption.y + L.caption.h * 0.55);
    }
  }
  g.restore();
}

function previewSrc(cell, it) {
  const img = C.looked.get(it.id) || it.proxy, c = cropFor(it, cell);
  return { img, sx: c.x * img.width, sy: c.y * img.height, sw: c.w * img.width, sh: c.h * img.height };
}

function outline(g, i, k) {
  if (!C.sel || C.sel.slide !== i) return;
  const L = layoutFor(i), s = C.slides[i], cell = L.cells.find((c) => s.ids[c.i] === C.sel.id);
  if (!cell) return;
  g.save(); g.setTransform(k, 0, 0, k, 0, 0);
  if (cell.rot) { g.translate(cell.cx, cell.cy); g.rotate(cell.rot); g.translate(-cell.cx, -cell.cy); }
  g.lineWidth = 6; g.strokeStyle = "#ff6a3d"; if (C.swap) g.setLineDash([18, 12]);
  rr(g, cell.x - 3, cell.y - 3, cell.w + 6, cell.h + 6, cellRadius(cell) + 3); g.stroke();
  g.restore();
}

function drawPreview(i) {
  const wrap = $("#car").children[i];
  if (!wrap) return;
  const cv = wrap.querySelector("canvas"), g = cv.getContext("2d");
  const [W] = size(), k = cv.width / W;
  paintSlide(g, i, k, previewSrc);
  outline(g, i, k);
  const th = $("#sStrip").children[i];
  if (th) {
    const tc = th.querySelector("canvas"), tg = tc.getContext("2d");
    tg.imageSmoothingQuality = "high"; tg.drawImage(cv, 0, 0, tc.width, tc.height);
    th.classList.toggle("locked", !!C.slides[i].locked);
    th.setAttribute("aria-current", i === C.cur ? "true" : "false");
  }
}

let built = "";
function renderAll() {
  const has = C.slides.length > 0;
  $("#dumpEmpty").hidden = has; $("#dumpStage").hidden = !has;
  updateButtons();
  if (!has) { built = ""; return; }
  const [W, H] = size(), ph = Math.round((PREVIEW_W * H) / W), sig = `${C.slides.length}|${set.ratio}`;
  if (sig !== built) {
    const car = $("#car"), strip = $("#sStrip");
    car.replaceChildren(); strip.replaceChildren();
    C.slides.forEach((_, i) => {
      const wrap = el("div", "cs"), cv = A.canvas(PREVIEW_W, ph);
      cv.setAttribute("role", "img"); cv.setAttribute("aria-label", `Slide ${i + 1}`);
      wrap.append(cv); car.append(wrap); bindCanvas(cv, i);
      const b = el("button", "sthumb"), tc = A.canvas(THUMB_W, Math.round((THUMB_W * H) / W));
      b.dataset.slide = i; b.title = `Slide ${i + 1}`;
      b.append(tc, el("span", "n", String(i + 1)), el("span", "lk", "Locked"));
      b.onclick = () => goTo(i);
      strip.append(b);
    });
    built = sig;
    requestAnimationFrame(() => goTo(C.cur, true));
  }
  C.slides.forEach((_, i) => drawPreview(i));
  updateBar();
}

// ---------- navigation ----------
function goTo(i, instant = false) {
  i = Math.max(0, Math.min(C.slides.length - 1, i));
  const car = $("#car");
  car.scrollTo({ left: i * car.clientWidth, behavior: instant || matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  setCur(i);
}
function setCur(i) {
  if (i === C.cur && $("#sStrip").children[i] && $("#sStrip").children[i].getAttribute("aria-current") === "true") return updateBar();
  const prev = C.cur; C.cur = i;
  [prev, i].forEach((k) => { const th = $("#sStrip").children[k]; if (th) th.setAttribute("aria-current", k === i ? "true" : "false"); });
  const th = $("#sStrip").children[i];
  if (th) th.scrollIntoView({ block: "nearest", inline: "nearest" });
  updateBar();
}
$("#car").addEventListener("scroll", () => {
  const car = $("#car"); if (!car.clientWidth) return;
  const i = Math.round(car.scrollLeft / car.clientWidth);
  if (i !== C.cur) setCur(i);
}, { passive: true });
$("#dPrev").onclick = () => goTo(C.cur - 1);
$("#dNext").onclick = () => goTo(C.cur + 1);
$("#car").addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") { e.preventDefault(); goTo(C.cur - 1); }
  if (e.key === "ArrowRight") { e.preventDefault(); goTo(C.cur + 1); }
});

function updateBar() {
  if (!C.slides.length) return;
  const s = C.slides[C.cur];
  $("#slideNo").textContent = `Slide ${C.cur + 1} of ${C.slides.length} · ${s.ids.length} photo${s.ids.length > 1 ? "s" : ""}`;
  $("#lockSlide").textContent = s.locked ? "Unlock slide" : "Lock slide";
  $("#lockSlide").setAttribute("aria-pressed", s.locked ? "true" : "false");
  $("#dPrev").disabled = C.cur === 0; $("#dNext").disabled = C.cur >= C.slides.length - 1;
  updateTool();
}

// ---------- selecting and editing ----------
function hit(i, x, y) {
  const L = layoutFor(i), s = C.slides[i];
  for (let k = L.cells.length - 1; k >= 0; k--) {
    const c = L.cells[k];
    let px = x, py = y;
    if (c.rot) { const dx = x - c.cx, dy = y - c.cy, co = Math.cos(-c.rot), si = Math.sin(-c.rot); px = c.cx + dx * co - dy * si; py = c.cy + dx * si + dy * co; }
    const r = c.frame || c;
    if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return { cell: c, id: s.ids[c.i] };
  }
  return null;
}

function where(id) { for (let i = 0; i < C.slides.length; i++) { const j = C.slides[i].ids.indexOf(id); if (j >= 0) return [i, j]; } return null; }

function select(i, id) { const old = C.sel; C.sel = id ? { slide: i, id } : null; C.swap = false; if (old && old.slide !== i) drawPreview(old.slide); drawPreview(i); updateTool(); }

function swapItems(a, b) {
  const pa = where(a), pb = where(b);
  if (!pa || !pb || a === b) return;
  remember();
  C.slides[pa[0]].ids[pa[1]] = b; C.slides[pb[0]].ids[pb[1]] = a;
  delete C.pinned[a]; delete C.pinned[b];
  C.sel = { slide: pb[0], id: a }; C.swap = false;
  drawPreview(pa[0]); if (pb[0] !== pa[0]) drawPreview(pb[0]);
  updateBar();
}

function moveItem(id, to) {
  const p = where(id);
  if (!p || to < 0 || to >= C.slides.length || to === p[0]) return;
  if (C.slides[to].ids.length >= B.DUMP.maxPerSlide) { msg(`Slide ${to + 1} is full (${B.DUMP.maxPerSlide} photos at most).`); return; }
  remember();
  C.slides[p[0]].ids.splice(p[1], 1);
  const t = C.slides[to].ids; t.push(id);
  t.sort((x, y) => (item(x).time ?? 0) - (item(y).time ?? 0));
  delete C.pinned[id];
  if (!C.slides[p[0]].ids.length) { C.slides.splice(p[0], 1); if (to > p[0]) to--; }
  C.sel = { slide: to, id };
  renderAll(); goTo(to);
}

function removeItem(id) {
  const p = where(id); if (!p) return;
  remember();
  C.items = C.items.filter((it) => it.id !== id);
  C.slides[p[0]].ids.splice(p[1], 1);
  if (!C.slides[p[0]].ids.length) C.slides.splice(p[0], 1);
  delete C.pinned[id]; delete C.hero[id];
  C.sel = null;
  renderAll();
}

function updateTool() {
  const t = $("#tool"), hint = $("#dHint");
  const on = !!C.sel && !!where(C.sel.id);
  t.hidden = !on; hint.hidden = on;
  if (!on) { C.sel = null; $("#car").classList.remove("editing"); return; }
  $("#car").classList.add("editing");
  const id = C.sel.id, p = where(id), it = item(id);
  $("#tName").textContent = it.name;
  $("#tSwap").setAttribute("aria-pressed", C.swap ? "true" : "false");
  $("#tSwap").textContent = C.swap ? "Tap a photo to swap…" : "Swap";
  $("#tHero").disabled = heroIndex(C.slides[p[0]]) === p[1];
  $("#tPin").textContent = C.pinned[id] != null ? "Unpin" : "Keep on this slide";
  $("#tLeft").disabled = p[0] === 0; $("#tRight").disabled = p[0] === C.slides.length - 1;
  $("#tZoom").value = String(C.zoom[id] || 1);
}

$("#tSwap").onclick = () => { C.swap = !C.swap; updateTool(); if (C.sel) drawPreview(C.sel.slide); };
$("#tHero").onclick = () => {
  const id = C.sel.id, p = where(id); remember();
  for (const x of C.slides[p[0]].ids) delete C.hero[x];
  C.hero[id] = true; drawPreview(p[0]); updateTool();
};
$("#tPin").onclick = () => { const id = C.sel.id; remember(); if (C.pinned[id] != null) delete C.pinned[id]; else C.pinned[id] = where(id)[0]; updateTool(); };
$("#tLeft").onclick = () => moveItem(C.sel.id, where(C.sel.id)[0] - 1);
$("#tRight").onclick = () => moveItem(C.sel.id, where(C.sel.id)[0] + 1);
$("#tReset").onclick = () => { const id = C.sel.id; remember(); delete C.focus[id]; delete C.zoom[id]; drawPreview(where(id)[0]); updateTool(); };
$("#tRemove").onclick = () => removeItem(C.sel.id);
$("#tDone").onclick = () => select(C.cur, null);
let zoomMark = false;
$("#tZoom").addEventListener("pointerdown", () => { if (!zoomMark) { remember(); zoomMark = true; } });
$("#tZoom").addEventListener("change", () => { zoomMark = false; });
$("#tZoom").oninput = (e) => {
  if (!C.sel) return;
  if (!zoomMark) { remember(); zoomMark = true; }
  const z = +e.target.value; if (z <= 1.001) delete C.zoom[C.sel.id]; else C.zoom[C.sel.id] = z;
  drawPreview(where(C.sel.id)[0]);
};
$("#lockSlide").onclick = () => { remember(); const s = C.slides[C.cur]; s.locked = !s.locked; drawPreview(C.cur); updateBar(); };

function bindCanvas(cv, i) {
  let drag = null;
  const pt = (e) => { const r = cv.getBoundingClientRect(), [W, H] = size(); return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H]; };
  cv.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || C.busy) return;
    const [x, y] = pt(e), h = hit(i, x, y);
    drag = { x, y, cx: e.clientX, cy: e.clientY, h, moved: false, mode: null, id: e.pointerId };
    if (h && C.sel && C.sel.id === h.id && !C.swap) { drag.mode = "focus"; cv.setPointerCapture(e.pointerId); e.preventDefault(); }
    else if (h && e.pointerType === "mouse") { drag.mode = "move"; cv.setPointerCapture(e.pointerId); }
  });
  cv.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dist = Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy);
    if (!drag.moved && dist < 6) return;
    if (drag.mode === "focus") {
      const [x, y] = pt(e), it = item(drag.h.id), cell = layoutFor(i).cells.find((c) => C.slides[i].ids[c.i] === it.id);
      if (!cell) return;
      if (!drag.moved) remember();
      drag.moved = true;
      const c = cropFor(it, cell), f = C.focus[it.id] || B.cropCenter(c);
      let dx = x - drag.x, dy = y - drag.y;
      if (cell.rot) { const co = Math.cos(-cell.rot), si = Math.sin(-cell.rot); [dx, dy] = [dx * co - dy * si, dx * si + dy * co]; }
      C.focus[it.id] = { x: Math.min(1 - c.w / 2, Math.max(c.w / 2, f.x - (dx / cell.w) * c.w)), y: Math.min(1 - c.h / 2, Math.max(c.h / 2, f.y - (dy / cell.h) * c.h)) };
      drag.x = x; drag.y = y;
      if (!drag.raf) drag.raf = requestAnimationFrame(() => { if (drag) drag.raf = 0; drawPreview(i); });
    } else if (drag.mode === "move") {
      drag.moved = true; cv.style.cursor = "grabbing";
      document.querySelectorAll(".sthumb.drop").forEach((n) => n.classList.remove("drop"));
      const t = document.elementFromPoint(e.clientX, e.clientY), th = t && t.closest(".sthumb");
      if (th) th.classList.add("drop");
    } else drag.moved = true;
  });
  const end = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag; drag = null; cv.style.cursor = "";
    document.querySelectorAll(".sthumb.drop").forEach((n) => n.classList.remove("drop"));
    if (e.type === "pointercancel") return;
    if (d.mode === "move" && d.moved) {
      const t = document.elementFromPoint(e.clientX, e.clientY), th = t && t.closest(".sthumb");
      if (th) { moveItem(d.h.id, +th.dataset.slide); return; }
      if (t === cv) { const [x, y] = pt(e), h2 = hit(i, x, y); if (h2 && h2.id !== d.h.id) swapItems(d.h.id, h2.id); }
      return;
    }
    if (d.moved) return;
    if (C.swap && C.sel && d.h && d.h.id !== C.sel.id) { swapItems(C.sel.id, d.h.id); return; }
    select(i, d.h && !(C.sel && C.sel.id === d.h.id && !C.swap) ? d.h.id : null);
  };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
}

// ---------- looks ----------
function looks() { return A.looks(); }
function curLook() { return looks().find((l) => l.id === set.lookId) || null; }

async function applyLook(quiet = false) {
  const look = curLook(), key = look ? `${look.id}|${set.strength}` : "";
  if (key === C.lookKey && C.looked.size >= C.items.length) { renderAll(); return; }
  C.lookKey = key; C.looked = new Map();
  renderAll();
  if (!look) return;
  const todo = C.items.slice();
  for (let i = 0; i < todo.length; i++) {
    if (C.lookKey !== key) return;
    const it = todo[i];
    if (!quiet || i % 8 === 0) msg(`Putting ${look.name} on your photos (${i + 1} of ${todo.length})…`);
    try {
      const g = A.ctx2d(it.proxy), data = g.getImageData(0, 0, it.proxy.width, it.proxy.height);
      const out = await A.renderImageData(data, look, set.strength);
      const cv = A.canvas(it.proxy.width, it.proxy.height); A.ctx2d(cv).putImageData(out, 0, 0);
      if (C.lookKey !== key) return;
      C.looked.set(it.id, cv);
    } catch (e) { msg("Couldn't put the look on: " + ((e && e.message) || e), true); return; }
    if (i % 6 === 5) { const p = where(it.id); if (p) drawPreview(p[0]); }
  }
  if (C.lookKey === key) { msg(""); C.slides.forEach((_, i) => drawPreview(i)); }
}

function fillLooks() {
  const sel = $("#dLook"), list = looks();
  if (set.lookId === null) { set.lookId = A.curLookId() || ""; saveSet(); }
  sel.replaceChildren(el("option", null, "No look"));
  sel.firstChild.value = "";
  for (const l of list) { const o = el("option", null, l.name); o.value = l.id; sel.append(o); }
  if (set.lookId && !list.some((l) => l.id === set.lookId)) set.lookId = "";
  sel.value = set.lookId || "";
  $("#dStrengthRow").hidden = !set.lookId;
}

// ---------- export ----------
async function exportSlides(mode) {
  if (!C.slides.length || C.busy) return;
  C.busy = true; updateButtons();
  const look = curLook(), [W, H] = size(), files = [];
  try {
    for (let i = 0; i < C.slides.length; i++) {
      msg(`Making slide ${i + 1} of ${C.slides.length} at full size…`);
      const L = layoutFor(i), s = C.slides[i], ready = new Map();
      for (const cell of L.cells) {
        const it = item(s.ids[cell.i]), c = cropFor(it, cell);
        const cw = Math.max(1, Math.round(cell.w)), ch = Math.max(1, Math.round(cell.h));
        const im = await A.loadImage(it.file);
        const tmp = A.canvas(cw, ch), g = A.ctx2d(tmp);
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
        g.drawImage(im.im, c.x * im.w, c.y * im.h, c.w * im.w, c.h * im.h, 0, 0, cw, ch);
        URL.revokeObjectURL(im.url);
        if (look) g.putImageData(await A.renderImageData(g.getImageData(0, 0, cw, ch), look, set.strength), 0, 0);
        ready.set(cell, tmp);
      }
      const out = A.canvas(W, H), og = out.getContext("2d");
      paintSlide(og, i, 1, (cell) => { const t = ready.get(cell); return { img: t, sx: 0, sy: 0, sw: t.width, sh: t.height }; });
      const blob = await new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the JPEG."))), "image/jpeg", 0.95));
      out.width = out.height = 0; ready.forEach((t) => { t.width = t.height = 0; });
      const name = String(i + 1).padStart(2, "0") + ".jpg";
      if (mode === "share") files.push(new File([blob], name, { type: "image/jpeg" }));
      else if (!(await A.saveFile(blob, name))) { msg("Download cancelled."); return; }
      await tick();
    }
    if (mode === "share") { msg(""); await navigator.share({ files }); }
    msg(mode === "share" ? "" : `Downloaded ${C.slides.length} slide${C.slides.length > 1 ? "s" : ""}, named 01 to ${String(C.slides.length).padStart(2, "0")}. Post them in that order.`);
  } catch (e) {
    if (e && e.name === "AbortError") msg(""); else msg((e && e.message) || "Something went wrong.", true);
  } finally { C.busy = false; updateButtons(); }
}

function updateButtons() {
  const has = C.slides.length > 0;
  for (const id of ["#dExport", "#dShuffle"]) $(id).disabled = !has || C.busy;
  const sh = $("#dShare");
  sh.hidden = !(navigator.canShare && navigator.canShare({ files: [new File([new Blob()], "a.jpg", { type: "image/jpeg" })] }));
  sh.disabled = !has || C.busy;
  $("#dCount").textContent = C.items.length ? `${C.items.length} photo${C.items.length > 1 ? "s" : ""}` : "";
  $("#dClear").hidden = !C.items.length;
}

// ---------- settings ----------
function syncControls() {
  $("#dRatio").value = set.ratio; $("#dOrder").value = set.order; $("#dStyle").value = set.style;
  $("#dGutter").value = set.gutter; $("#dMargin").value = set.margin; $("#dRadius").value = set.radius;
  $("#dBg").value = set.bg; $("#dColor").value = set.color; $("#dCaption").checked = !!set.caption;
  document.querySelectorAll(".pal").forEach((n, k) => { n.value = set.palette[k]; });
  $("#dColorRow").hidden = set.bg !== "solid"; $("#dPalRow").hidden = set.bg !== "palette";
  $("#dRadiusRow").hidden = !["grid", "mosaic"].includes(set.style);
  const n = C.items.length, auto = B.defaultSlideCount(n || 1), max = Math.max(1, Math.min(B.DUMP.maxSlides, n || B.DUMP.maxSlides));
  $("#dSlides").max = String(max); $("#dSlides").value = String(Math.min(max, set.slides || auto));
  $("#dSlidesOut").textContent = set.slides ? String(Math.min(max, set.slides)) : `${Math.min(max, auto)} (auto)`;
  $("#dStrength").value = String(Math.round(set.strength * 100)); $("#dStrengthOut").textContent = Math.round(set.strength * 100) + "%";
  if ($("#dLook").options.length) $("#dLook").value = set.lookId || "";
  $("#dStrengthRow").hidden = !set.lookId;
}

function bindSetting(sel, key, { parse = (v) => v, regen = false, look = false, live = false } = {}) {
  const node = $(sel);
  let marked = false;
  const apply = () => {
    if (!marked) { remember(); marked = true; }
    set[key] = parse(node.type === "checkbox" ? node.checked : node.value); saveSet(); syncControls();
    if (look) return applyLook();
    if (regen) regenerate(); else renderAll();
  };
  node.addEventListener(live ? "input" : "change", apply);
  node.addEventListener("change", () => { marked = false; });
}
bindSetting("#dRatio", "ratio");
bindSetting("#dOrder", "order", { regen: true });
bindSetting("#dStyle", "style");
bindSetting("#dGutter", "gutter", { parse: Number, live: true });
bindSetting("#dMargin", "margin", { parse: Number, live: true });
bindSetting("#dRadius", "radius", { parse: Number, live: true });
bindSetting("#dBg", "bg");
bindSetting("#dColor", "color", { live: true });
bindSetting("#dCaption", "caption", { parse: Boolean });
bindSetting("#dLook", "lookId", { look: true });
document.querySelectorAll(".pal").forEach((n, k) => n.addEventListener("input", () => { set.palette[k] = n.value; saveSet(); renderAll(); }));
$("#dSlides").addEventListener("input", (e) => { $("#dSlidesOut").textContent = e.target.value; });
$("#dSlides").addEventListener("change", (e) => { remember(); set.slides = +e.target.value; saveSet(); regenerate(); syncControls(); });
$("#dAuto").onclick = () => { remember(); set.slides = 0; saveSet(); regenerate(); syncControls(); };
$("#dStrength").addEventListener("input", (e) => { $("#dStrengthOut").textContent = e.target.value + "%"; });
$("#dStrength").addEventListener("change", (e) => { remember(); set.strength = +e.target.value / 100; saveSet(); applyLook(); });
$("#dStrength").addEventListener("dblclick", () => { remember(); set.strength = 1; saveSet(); syncControls(); applyLook(); });

$("#dShuffle").onclick = () => { if (C.busy) return; remember(); C.seed = 1 + Math.floor(Math.random() * 1e6); C.sel = null; regenerate(); };
$("#dUndo").onclick = undo;
$("#dRedo").onclick = redo;
$("#dExport").onclick = () => exportSlides("save");
$("#dShare").onclick = () => exportSlides("share");
$("#dClear").onclick = () => { if (C.busy) return; remember(); C.items = []; C.slides = []; C.sel = null; C.pinned = {}; C.hero = {}; C.focus = {}; C.zoom = {}; msg(""); renderAll(); };
document.addEventListener("keydown", (e) => {
  if ($("#dump").hidden || e.target.closest("input, select, textarea")) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
  else if (e.key === "Escape" && C.sel) select(C.cur, null);
});

// ---------- files in ----------
const pick = (e) => { addFiles(e.target.files); e.target.value = ""; };
$("#dPick").onchange = pick; $("#dPickMore").onchange = pick;
const zone = $("#dump");
zone.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); zone.classList.add("drag"); } });
zone.addEventListener("dragleave", (e) => { if (e.target === zone || !zone.contains(e.relatedTarget)) zone.classList.remove("drag"); });
zone.addEventListener("drop", (e) => { if (!e.dataTransfer || !e.dataTransfer.files.length) return; e.preventDefault(); zone.classList.remove("drag"); addFiles(e.dataTransfer.files); });

window.addEventListener("dumpview", (e) => {
  if (e.detail !== "dump") return;
  fillLooks(); syncControls();
  const look = curLook(), key = look ? `${look.id}|${set.strength}` : "";
  if (key !== C.lookKey) applyLook(); else renderAll();
});
window.addEventListener("resize", () => { if (!$("#dump").hidden && C.slides.length) goTo(C.cur, true); });

syncControls(); updateUndo(); renderAll();
}
