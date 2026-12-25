{
// Carousel maker (Dump Builder). Uses DumpBuilder (dump.js) for the math and
// window.DumpApp (app.js) for looks, rendering and saving. Photos never leave the browser.
const B = self.DumpBuilder, A = window.DumpApp, M = self.Mp4;
const $ = (s) => document.querySelector(s);
const el = A.el;
const RATIOS = { "4:5": [1080, 1350], "3:4": [1080, 1440] };
const PREVIEW_W = 720, THUMB_W = 96;
const MAX_ITEMS = B.DUMP.maxSlides * B.DUMP.maxPerSlide;
const VIDEO = /\.(mov|mp4|m4v|webm|avi|3gp)$/i;
const DEFAULTS = { ratio: "4:5", slides: 0, order: "time", style: "mosaic", gutter: 14, margin: 40, radius: 12, bg: "auto", color: "#f4f1ec", palette: ["#f4f1ec", "#e8d9c8", "#d9e4dc"], caption: false, lookId: null, strength: 1, clip: 10, sound: true };
const KEY = "dump-studio:carousel";

let set = { ...DEFAULTS };
try { set = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* defaults */ }
const saveSet = () => { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch { /* ignore */ } };

const C = {
  all: new Map(), items: [], slides: [], pinned: {}, focus: {}, zoom: {}, hero: {}, seed: 0,
  sel: null, swap: false, cur: 0, busy: false, play: null, looked: new Map(), lookKey: "", layouts: new Map(), crops: new Map(),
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
  const lookChanged = o.set.lookId !== set.lookId || o.set.strength !== set.strength, clipChanged = o.set.clip !== set.clip;
  set = o.set;
  if (clipChanged) { for (const it of C.all.values()) if (it.video) setClip(it); C.crops.clear(); } saveSet(); syncControls(); C.sel = null; C.swap = false;
  if (lookChanged) applyLook(); else renderAll();
}
function remember() { stopPlay(); touched(); hist.push(snap()); if (hist.length > 100) hist.shift(); fut.length = 0; updateUndo(); }
function undo() { if (!hist.length || C.busy) return; fut.push(snap()); restore(hist.pop()); updateUndo(); }
function redo() { if (!fut.length || C.busy) return; hist.push(snap()); restore(fut.pop()); updateUndo(); }
function updateUndo() { $("#dUndo").disabled = !hist.length; $("#dRedo").disabled = !fut.length; }

// ---------- messages ----------
// Before there are slides, the message shows under the pick button instead.
function msg(t, err = false) { for (const s of ["#dumpMsg", "#dEmptyMsg"]) { const m = $(s); m.textContent = t || ""; m.classList.toggle("err", !!err); } }
/** Keep a phone's screen on while something long runs. Returns a function that lets it sleep again. */
function stayAwake() {
  let lock = null, over = false;
  if (navigator.wakeLock) navigator.wakeLock.request("screen").then((l) => { if (over) l.release(); else lock = l; }).catch(() => {});
  return () => { over = true; if (lock) lock.release().catch(() => {}); };
}
function loading(frac) { $("#dLoad").hidden = frac == null; $("#dPickBtn").hidden = frac != null; $("#dLoadBar").style.width = Math.round((frac || 0) * 100) + "%"; }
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

// ---------- videos ----------
const vidBox = document.createElement("div");
vidBox.setAttribute("aria-hidden", "true");
vidBox.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1";
document.body.append(vidBox);

/** Open a video file muted, ready to seek and draw. Resolves {v, url, w, h, dur}. */
function openVideo(file) {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video"), url = URL.createObjectURL(file);
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
    let done = false;
    const fail = () => {
      if (done) return; done = true; clearTimeout(timer);
      v.removeAttribute("src"); try { v.load(); } catch { /* gone */ } v.remove(); URL.revokeObjectURL(url);
      reject(new Error(`Couldn't open ${file.name}.`));
    };
    const timer = setTimeout(fail, 20000);
    v.onerror = fail;
    v.onloadedmetadata = () => { const p = v.play(); if (p && p.then) p.then(() => v.pause()).catch(() => {}); };
    v.onloadeddata = () => {
      if (done) return;
      if (!v.videoWidth || !v.videoHeight || !Number.isFinite(v.duration) || v.duration <= 0) return fail();
      done = true; clearTimeout(timer); v.pause();
      resolve({ v, url, w: v.videoWidth, h: v.videoHeight, dur: v.duration });
    };
    vidBox.append(v); v.src = url;
  });
}
function closeVideo(o) {
  if (!o) return;
  try { o.v.pause(); o.v.removeAttribute("src"); o.v.load(); } catch { /* gone */ }
  o.v.remove(); URL.revokeObjectURL(o.url);
}
function seekTo(v, t) {
  return new Promise((res) => {
    t = Math.max(0, Math.min(t, (v.duration || t + 1) - 0.02));
    if (Math.abs(v.currentTime - t) < 0.002 && v.readyState >= 2) return res();
    let ok = false;
    const fin = () => { if (ok) return; ok = true; clearTimeout(timer); v.removeEventListener("seeked", fin); res(); };
    const timer = setTimeout(fin, 4000);
    v.addEventListener("seeked", fin);
    v.currentTime = t;
  });
}
/** Play forward until the video reaches `target` seconds, then pause on that frame. */
async function advance(v, target) {
  target = Math.min(target, v.duration - 0.02);
  if (v.currentTime >= target - 0.002) return;
  if (target - v.currentTime > 0.6) return seekTo(v, target);
  try { await v.play(); } catch { return seekTo(v, target); }
  await new Promise((res) => {
    const start = performance.now();
    const chk = () => {
      if (v.currentTime >= target - 0.002 || v.ended || v.paused || performance.now() - start > 2000) res();
      else setTimeout(chk, 6);
    };
    chk();
  });
  v.pause();
}

function setClip(it) {
  it.clip = B.bestStretch(it.samples, it.vscores, it.dur, Math.min(set.clip, B.DUMP.maxVideoSeconds));
  it.path = B.subjectPath(it.samples, it.clip.start, it.clip.len);
}

async function readVideo(f) {
  const o = await openVideo(f);
  try {
    let time = null;
    try { time = await M.movieTime(async (off, n) => new Uint8Array(await f.slice(off, off + n).arrayBuffer()), f.size); } catch { /* no date */ }
    const [sw, sh] = A.fitSize(o.w, o.h, 160), sc = A.canvas(sw, sh), sg = A.ctx2d(sc);
    const samples = [];
    let prev = null;
    for (const t of B.sampleTimes(o.dur)) {
      await seekTo(o.v, t);
      sg.drawImage(o.v, 0, 0, sw, sh);
      const px = sg.getImageData(0, 0, sw, sh).data, faces = await findFaces(sc);
      const a = B.analyze(px, sw, sh, faces), tg = B.tinyGray(px, sw, sh);
      samples.push({ t, a: { sharpness: a.sharpness, exposure: a.exposure, subject: a.subject, faces: a.faces, sal: a.sal }, change: prev ? B.frameChange(prev, tg) : null });
      prev = tg;
    }
    if (samples.length > 1) samples[0].change = samples[1].change;
    const vscores = B.scoreVideoSamples(samples);
    let bi = 0; vscores.forEach((v, i) => { if (v > vscores[bi]) bi = i; });
    const it = { id: "v" + Math.random().toString(36).slice(2, 10), name: f.name, file: f, w: o.w, h: o.h, time: time ?? (f.lastModified || null), exif: time != null, video: true, dur: o.dur, samples, vscores, posterT: samples[bi].t, score: 0 };
    setClip(it);
    await seekTo(o.v, it.posterT);
    const [pw, ph] = A.fitSize(o.w, o.h, B.DUMP.proxyLongEdge), proxy = A.canvas(pw, ph), g = A.ctx2d(proxy);
    g.imageSmoothingQuality = "high"; g.drawImage(o.v, 0, 0, pw, ph);
    it.proxy = proxy;
    it.a = B.analyze(g.getImageData(0, 0, pw, ph).data, pw, ph, await findFaces(proxy));
    it.a.w = o.w; it.a.h = o.h;
    return it;
  } finally { closeVideo(o); }
}

async function readPhoto(f) {
  let time = null;
  try { time = B.exifDate(await f.slice(0, 1 << 20).arrayBuffer()); } catch { /* no date */ }
  const im = await A.loadImage(f);
  const [pw, ph] = A.fitSize(im.w, im.h, B.DUMP.proxyLongEdge);
  const proxy = A.canvas(pw, ph), g = A.ctx2d(proxy);
  g.imageSmoothingQuality = "high"; g.drawImage(im.im, 0, 0, pw, ph);
  URL.revokeObjectURL(im.url);
  const faces = await findFaces(proxy);
  const a = B.analyze(g.getImageData(0, 0, pw, ph).data, pw, ph, faces);
  a.w = im.w; a.h = im.h;
  return { id: "d" + Math.random().toString(36).slice(2, 10), name: f.name, file: f, w: im.w, h: im.h, time: time ?? (f.lastModified || null), exif: time != null, proxy, a, video: false, score: 0 };
}

const isVideoFile = (f) => (f.type || "").startsWith("video/") || VIDEO.test(f.name);
const isPhotoFile = (f) => (f.type || "").startsWith("image/") || /\.(jpe?g|png|heic|heif|webp|gif|avif)$/i.test(f.name);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
function countText(items) {
  const v = items.filter((it) => it.video).length, p = items.length - v;
  return [p ? plural(p, "photo") : "", v ? plural(v, "video") : ""].filter(Boolean).join(", ");
}

async function addFiles(list) {
  list = [...list]; // the file input is cleared right after this
  if (K.opening) { msg("Opening your last carousel first…"); await K.opening; }
  if (C.busy) { msg("Still working on the last thing. Try again in a moment."); return; }
  stopPlay();
  const files = [...list].filter((f) => isVideoFile(f) || isPhotoFile(f));
  if (!files.length) { msg("Those don't look like photos or videos.", true); return; }
  C.busy = true; updateButtons();
  const failed = [], badVideo = [], sleep = stayAwake();
  try {
    let first = true;
    for (let i = 0; i < files.length; i++) {
      const f = files[i], vid = isVideoFile(f);
      loading(i / files.length);
      msg(`Reading ${vid ? "video" : "photo"} ${i + 1} of ${files.length}${vid ? ", finding its best part" : ""}…`);
      let it;
      try { it = vid ? await readVideo(f) : await readPhoto(f); } catch { (vid ? badVideo : failed).push(f.name); continue; }
      C.all.set(it.id, it);
      if (first) { remember(); first = false; }
      C.items.push(it);
      if (i % 4 === 3) await tick();
    }
    const scores = B.scoreItems(C.items);
    C.items.forEach((it, i) => { it.score = scores[i]; });
    if (C.items.length > MAX_ITEMS) {
      const keep = new Set(B.trimToFit(C.items, MAX_ITEMS));
      const dropped = C.items.length - keep.size;
      C.items = C.items.filter((it) => keep.has(it.id));
      failed.push(`${dropped} extra item${dropped > 1 ? "s" : ""} (20 slides hold ${MAX_ITEMS}; I left out the closest repeats)`);
    }
    regenerate();
    await applyLook(true);
    const notes = [];
    if (failed.length) notes.push(`couldn't open ${failed.length > 3 ? failed.length + " files" : failed.join(", ")}${failed.some((n) => /hei[cf]$/i.test(n)) ? " (this browser can't read HEIC; Safari can)" : ""}`);
    if (badVideo.length) notes.push(`couldn't play ${badVideo.length > 3 ? badVideo.length + " videos" : badVideo.join(", ")} in this browser (Safari, or Chrome on a Mac, plays iPhone video)`);
    msg(notes.map((t) => t[0].toUpperCase() + t.slice(1) + ".").join(" "), !!notes.length);
  } finally { sleep(); loading(null); C.busy = false; updateButtons(); }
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

/** Where a crop is centered: your own focus, or for a video the subject at time t of its clip. */
function focusFor(it, t) {
  if (C.focus[it.id]) return C.focus[it.id];
  if (it.video) return B.pathAt(it.path, t == null ? it.posterT - it.clip.start : t);
  return null;
}
function cropFor(it, cell, t) {
  const ar = cell.w / cell.h, f = focusFor(it, t), z = C.zoom[it.id] || 1;
  if (t != null) return B.smartCrop(it.a, ar, f, z);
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
const slideVideos = (i) => C.slides[i].ids.map(item).filter((it) => it && it.video);
const slideLen = (i) => B.slideClipLength(slideVideos(i).map((it) => it.clip));
const secs = (t) => (t >= 9.95 ? String(Math.round(t)) : t.toFixed(1).replace(/\.0$/, "")) + " s";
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
  const done = C.looked.get(it.id), img = done ? done.cv : it.proxy, c = cropFor(it, cell);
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

/** A small "play, 8 s" tag on each video in the preview (never in the download). */
function badges(g, i, k) {
  const L = layoutFor(i), s = C.slides[i], len = slideLen(i);
  g.save(); g.setTransform(k, 0, 0, k, 0, 0);
  for (const cell of L.cells) {
    const it = item(s.ids[cell.i]);
    if (!it || !it.video) continue;
    g.save();
    if (cell.rot) { g.translate(cell.cx, cell.cy); g.rotate(cell.rot); g.translate(-cell.cx, -cell.cy); }
    const fs = Math.max(22, Math.min(34, cell.w * 0.09)), text = secs(len);
    g.font = `600 ${fs}px Figtree, system-ui, sans-serif`;
    const tw = g.measureText(text).width, h = fs * 1.6, w = tw + fs * 2.1, x = cell.x + fs * 0.6, y = cell.y + fs * 0.6;
    g.fillStyle = "rgba(0,0,0,.55)"; rr(g, x, y, w, h, h / 2); g.fill();
    g.fillStyle = "#fff"; g.beginPath(); g.moveTo(x + fs * 0.6, y + h * 0.28); g.lineTo(x + fs * 0.6, y + h * 0.72); g.lineTo(x + fs * 1.25, y + h * 0.5); g.closePath(); g.fill();
    g.textBaseline = "middle"; g.fillText(text, x + fs * 1.55, y + h * 0.53);
    g.restore();
  }
  g.restore();
}

function drawPreview(i) {
  touched();
  const wrap = $("#car").children[i];
  if (!wrap) return;
  if (C.play && C.play.slide === i) return;
  const cv = wrap.querySelector("canvas"), g = cv.getContext("2d");
  const [W] = size(), k = cv.width / W;
  paintSlide(g, i, k, previewSrc);
  badges(g, i, k);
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
  updateButtons(); touched();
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
  const len = slideLen(C.cur);
  $("#slideNo").replaceChildren(el("span", "desk", "Slide "), `${C.cur + 1} of ${C.slides.length}`, el("span", "desk", ` · ${countText(s.ids.map(item))}${len ? " · " + secs(len) : ""}`));
  $("#dEarlier").disabled = C.cur === 0; $("#dLater").disabled = C.cur >= C.slides.length - 1;
  drawLookChips();
  $("#dPlay").hidden = !len;
  $("#dPlay").textContent = C.play && C.play.slide === C.cur ? "Pause" : "Play";
  if (C.play && C.play.slide !== C.cur) stopPlay();
  for (const b of [$("#lockSlide"), $("#dLock2")]) { b.textContent = s.locked ? "Unlock" : "Lock"; b.setAttribute("aria-pressed", s.locked ? "true" : "false"); }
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
  if (C.slides[to].ids.length >= B.DUMP.maxPerSlide) { msg(`Slide ${to + 1} is full (it holds ${B.DUMP.maxPerSlide} at most).`); return; }
  remember();
  C.slides[p[0]].ids.splice(p[1], 1);
  const t = C.slides[to].ids; t.push(id);
  t.sort((x, y) => (item(x).time ?? 0) - (item(y).time ?? 0));
  delete C.pinned[id];
  if (!C.slides[p[0]].ids.length) { C.slides.splice(p[0], 1); if (to > p[0]) to--; }
  C.sel = { slide: to, id };
  renderAll(); goTo(to);
}

/** Swap the slide you're on with its neighbor. */
function moveSlide(d) {
  const i = C.cur, j = i + d;
  if (C.busy || j < 0 || j >= C.slides.length) return;
  remember();
  [C.slides[i], C.slides[j]] = [C.slides[j], C.slides[i]];
  for (const k of [i, j]) for (const id of C.slides[k].ids) if (C.pinned[id] != null) C.pinned[id] = k;
  C.sel = null;
  renderAll(); goTo(j);
}
$("#dEarlier").onclick = () => moveSlide(-1);
$("#dLater").onclick = () => moveSlide(1);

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
  $("#tSwap").textContent = C.swap ? "Tap one…" : "Swap";
  $("#tHero").disabled = heroIndex(C.slides[p[0]]) === p[1];
  $("#tPin").textContent = C.pinned[id] != null ? "Unpin" : "Keep here";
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
$("#lockSlide").onclick = $("#dLock2").onclick = () => { remember(); const s = C.slides[C.cur]; s.locked = !s.locked; drawPreview(C.cur); updateBar(); };

function bindCanvas(cv, i) {
  let drag = null, pinch = null;
  const fingers = new Map(), gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const pt = (e) => { const r = cv.getBoundingClientRect(), [W, H] = size(); return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H]; };
  cv.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || C.busy) return;
    if (e.pointerType === "touch") {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size === 2 && C.sel && C.sel.slide === i) { // two fingers: zoom the photo you picked
        if (!drag || !drag.moved) remember();
        drag = null; pinch = { d: Math.max(20, gap()), z: C.zoom[C.sel.id] || 1 };
        for (const id of fingers.keys()) try { cv.setPointerCapture(id); } catch { /* finger already up */ }
      }
      if (fingers.size > 1) return;
    }
    const [x, y] = pt(e), h = hit(i, x, y);
    drag = { x, y, cx: e.clientX, cy: e.clientY, h, moved: false, mode: null, id: e.pointerId };
    if (h && C.sel && C.sel.id === h.id && !C.swap) { drag.mode = "focus"; cv.setPointerCapture(e.pointerId); e.preventDefault(); }
    else if (h && e.pointerType === "mouse") { drag.mode = "move"; cv.setPointerCapture(e.pointerId); }
  });
  cv.addEventListener("pointermove", (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      if (fingers.size < 2 || !C.sel) return;
      const z = Math.min(2.5, Math.max(1, (pinch.z * gap()) / pinch.d));
      if (z <= 1.001) delete C.zoom[C.sel.id]; else C.zoom[C.sel.id] = z;
      $("#tZoom").value = String(z);
      if (!pinch.raf) pinch.raf = requestAnimationFrame(() => { if (pinch) pinch.raf = 0; drawPreview(i); });
      return;
    }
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
    fingers.delete(e.pointerId);
    if (pinch) { if (!fingers.size) { pinch = null; drawPreview(i); } return; }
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
    if (d.moved) {
      // With a photo picked the page doesn't scroll by touch here, so a swipe elsewhere on the slide turns the page.
      const dx = e.clientX - d.cx;
      if (!d.mode && C.sel && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - d.cy)) { if (!C.swap) select(i, null); goTo(i + (dx < 0 ? 1 : -1)); }
      return;
    }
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
  C.lookKey = key;
  if (!look) C.looked.clear();
  renderAll();
  if (!look) return;
  // Photos keep their last version until the new one is ready, and the slide you're on goes first.
  const here = new Set(C.slides[C.cur] ? C.slides[C.cur].ids : []);
  const todo = C.items.filter((it) => (C.looked.get(it.id) || {}).key !== key).sort((a, b) => here.has(b.id) - here.has(a.id));
  for (let i = 0; i < todo.length; i++) {
    if (C.lookKey !== key) return;
    const it = todo[i];
    if (!quiet || i % 8 === 0) msg(`Putting ${look.name} on your photos (${i + 1} of ${todo.length})…`);
    try {
      const cv = await lookOn(it, look, set.strength);
      if (C.lookKey !== key) return;
      C.looked.set(it.id, { cv, key });
    } catch (e) { msg("Couldn't put the look on: " + ((e && e.message) || e), true); return; }
    if (i === here.size - 1) drawPreview(C.cur);
    if (i % 6 === 5) { const p = where(it.id); if (p) drawPreview(p[0]); }
  }
  if (C.lookKey === key) { msg(""); C.slides.forEach((_, i) => drawPreview(i)); }
}

async function lookOn(it, look, strength) {
  const { width: w, height: h } = it.proxy;
  const out = await A.renderImageData(A.ctx2d(it.proxy).getImageData(0, 0, w, h), look, strength);
  const cv = A.canvas(w, h); A.ctx2d(cv).putImageData(out, 0, 0);
  return cv;
}

/** While the strength slider moves: only the slide you're on, one pass at a time. */
let live = false, liveAgain = false;
async function liveLook() {
  if (live) { liveAgain = true; return; }
  live = true;
  try {
    do {
      liveAgain = false;
      const look = curLook(), s = C.slides[C.cur], strength = set.strength;
      if (!look || !s) break;
      const key = C.lookKey = `${look.id}|${strength}`;
      for (const it of s.ids.map(item)) C.looked.set(it.id, { cv: await lookOn(it, look, strength), key });
      if (set.lookId === look.id) drawPreview(C.cur); else C.looked.clear();
    } while (liveAgain);
  } catch { /* the full pass after the slider stops reports any problem */ } finally { live = false; }
}

/** The look buttons, each showing the current photo with that look on it. */
let chipTicket = 0, chipKey = "";
async function drawLookChips() {
  const s = C.slides[C.cur], it = s && item(s.ids[heroIndex(s)]), box = $("#dLooks");
  if (!it || chipKey === it.id + box.dataset.key) return;
  chipKey = it.id + box.dataset.key;
  const ticket = ++chipTicket, w = 84, h = 84;
  const c = B.smartCrop(it.a, 1, focusFor(it), 1), base = A.canvas(w, h), g = A.ctx2d(base);
  g.imageSmoothingQuality = "high";
  g.drawImage(it.proxy, c.x * it.proxy.width, c.y * it.proxy.height, c.w * it.proxy.width, c.h * it.proxy.height, 0, 0, w, h);
  const data = g.getImageData(0, 0, w, h);
  for (const b of box.children) {
    const look = looks().find((l) => l.id === b.value), cv = b.querySelector("canvas");
    const out = look ? await A.renderImageData(new ImageData(data.data.slice(), w, h), { ...look, grain: null }, look.strength) : data;
    if (ticket !== chipTicket) return;
    cv.getContext("2d").putImageData(out, 0, 0);
  }
}

function fillLooks() {
  const box = $("#dLooks"), list = looks();
  if (set.lookId === null) { set.lookId = A.curLookId() || ""; saveSet(); }
  box.replaceChildren(...[{ id: "", name: "No look" }, ...list].map((l) => {
    const b = el("button", "look-chip"); b.type = "button"; b.value = l.id;
    b.append(A.canvas(84, 84), el("span", null, l.name));
    b.onclick = () => {
      if (set.lookId === l.id) return;
      remember(); set.lookId = l.id;
      if (l.id) set.strength = l.strength ?? 1; // each look opens at its own strength, as in Edit Photos
      saveSet(); syncControls(); applyLook();
    };
    return b;
  }));
  box.dataset.key = list.map((l) => l.id + l.name).join("|");
  if (set.lookId && !list.some((l) => l.id === set.lookId)) set.lookId = "";
  $("#dStrengthRow").hidden = !set.lookId;
  drawLookChips();
}

// ---------- playing a slide ----------
async function startPlay(i) {
  stopPlay();
  const vids = slideVideos(i);
  if (!vids.length || C.busy) return;
  const P = { slide: i, open: new Map(), raf: 0, t0: 0 };
  C.play = P; updateBar();
  try {
    for (const it of vids) {
      const o = await openVideo(it.file);
      if (C.play !== P) { closeVideo(o); return; }
      P.open.set(it.id, o);
      await seekTo(o.v, it.clip.start);
    }
  } catch (e) { if (C.play === P) { stopPlay(); msg((e && e.message) || "Couldn't play this slide.", true); } return; }
  if (C.play !== P) return;
  const len = slideLen(i), cv = $("#car").children[i] && $("#car").children[i].querySelector("canvas");
  if (!cv) { stopPlay(); return; }
  const restart = () => { P.t0 = performance.now(); for (const [id, o] of P.open) { o.v.currentTime = item(id).clip.start; o.v.play().catch(() => {}); } };
  restart();
  if (curLook()) msg("Playing without your look so it stays smooth. The download has it.");
  const frame = () => {
    if (C.play !== P) return;
    if ((performance.now() - P.t0) / 1000 >= len) restart();
    const g = cv.getContext("2d"), [W] = size(), k = cv.width / W;
    paintSlide(g, i, k, (cell, it) => {
      const o = P.open.get(it.id);
      if (!o) return previewSrc(cell, it);
      const c = cropFor(it, cell, Math.max(0, o.v.currentTime - it.clip.start));
      return { img: o.v, sx: c.x * o.w, sy: c.y * o.h, sw: c.w * o.w, sh: c.h * o.h };
    });
    outline(g, i, k);
    P.raf = requestAnimationFrame(frame);
  };
  P.raf = requestAnimationFrame(frame);
}
function stopPlay() {
  const P = C.play;
  if (!P) return;
  C.play = null; cancelAnimationFrame(P.raf);
  for (const o of P.open.values()) closeVideo(o);
  drawPreview(P.slide); updateBar();
}
$("#dPlay").onclick = () => { if (C.play && C.play.slide === C.cur) stopPlay(); else startPlay(C.cur); };

// ---------- export ----------
/** One cell at full size: the photo, or a video's poster frame, cropped and with the look. */
async function stillCell(it, cell, look) {
  const c = cropFor(it, cell), cw = Math.max(1, Math.round(cell.w)), ch = Math.max(1, Math.round(cell.h));
  const tmp = A.canvas(cw, ch), g = A.ctx2d(tmp);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  if (it.video) {
    const o = await openVideo(it.file);
    try { await seekTo(o.v, it.posterT); g.drawImage(o.v, c.x * o.w, c.y * o.h, c.w * o.w, c.h * o.h, 0, 0, cw, ch); } finally { closeVideo(o); }
  } else {
    const im = await A.loadImage(it.file);
    g.drawImage(im.im, c.x * im.w, c.y * im.h, c.w * im.w, c.h * im.h, 0, 0, cw, ch);
    URL.revokeObjectURL(im.url);
  }
  if (look) g.putImageData(await A.renderImageData(g.getImageData(0, 0, cw, ch), look, set.strength), 0, 0);
  return tmp;
}

const canEncode = () => typeof self.VideoEncoder === "function" && typeof self.VideoFrame === "function";

/** An H.264 encoder that collects what it makes for muxMp4. Null if this browser can't. */
async function makeEncoder(W, H, fps) {
  if (!canEncode()) return null;
  let config = null;
  for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.42e028"]) {
    for (const extra of [{ latencyMode: "quality" }, {}]) {
      const c = { codec, width: W, height: H, bitrate: 14e6, framerate: fps, avc: { format: "avc" }, ...extra };
      try { const r = await VideoEncoder.isConfigSupported(c); if (r && r.supported) { config = c; break; } } catch { /* next */ }
    }
    if (config) break;
  }
  if (!config) return null;
  const samples = [], step = 1e6 / fps;
  let avcC = null, error = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta && meta.decoderConfig && meta.decoderConfig.description;
      if (d && !avcC) avcC = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d).slice();
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      samples.push({ data, duration: 1000, key: chunk.type === "key", ts: chunk.timestamp });
    },
    error: (e) => { error = e; },
  });
  enc.configure(config);
  return {
    async encode(frame, key) {
      if (error) throw error;
      while (enc.encodeQueueSize > 3) await new Promise((r) => setTimeout(r, 3));
      enc.encode(frame, { keyFrame: key });
    },
    async finish() {
      await enc.flush(); enc.close();
      if (error) throw error;
      if (!avcC) throw new Error("This browser's video encoder didn't describe its stream.");
      // frames come in decode order; if the encoder reordered them, note each one's display offset
      const t0 = Math.min(...samples.map((x) => x.ts));
      const raw = samples.map((x, i) => Math.round(((x.ts - t0) / step - i) * 1000));
      const lo = Math.min(0, ...raw);
      samples.forEach((x, i) => { x.offset = raw[i] - lo; });
      return { avcC, samples };
    },
  };
}

// ---------- sound ----------
const AAC = { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
// Silent frames the AAC encoder puts first: 2112 from Apple's, 1024 from the others.
const AAC_SKIP = /Mac|iPhone|iPad/.test(navigator.platform) ? 2112 : 1024;
const SOUND_MAX = 600 * 1024 * 1024; // reading the sound loads the whole file, so skip huge ones
let aacOk = null;
async function canEncodeSound() {
  if (aacOk == null) {
    try { aacOk = typeof self.AudioEncoder === "function" && typeof self.AudioData === "function" && !!(await AudioEncoder.isConfigSupported(AAC)).supported; } catch { aacOk = false; }
  }
  return aacOk;
}
/** `len` seconds of a video's sound from `start`, as [left, right] at 48 kHz, or null if it has none. */
async function readSound(file, start, len) {
  if (file.size > SOUND_MAX) return null;
  let buf;
  try { buf = await new OfflineAudioContext(2, 1, AAC.sampleRate).decodeAudioData(await file.arrayBuffer()); } catch { return null; }
  const n = Math.round(len * AAC.sampleRate), from = Math.round(start * AAC.sampleRate), fade = Math.min(960, n >> 1);
  return [0, 1].map((c) => {
    const out = new Float32Array(n + AAC_SKIP); // the encoder holds back its last frames, so end with silence
    out.set(buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)).subarray(from, from + n));
    for (let k = 0; k < fade; k++) { out[k] *= k / fade; out[n - 1 - k] *= k / fade; } // no click when it loops
    return out;
  });
}
async function encodeSound([left, right]) {
  const samples = [], n = left.length;
  let config = null, error = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const d = meta && meta.decoderConfig && meta.decoderConfig.description;
      if (d && !config) config = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d).slice();
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      samples.push({ data, duration: 1024 });
    },
    error: (e) => { error = e; },
  });
  enc.configure(AAC);
  for (let o = 0; o < n && !error; o += 4800) {
    const k = Math.min(4800, n - o), data = new Float32Array(k * 2);
    data.set(left.subarray(o, o + k), 0); data.set(right.subarray(o, o + k), k);
    const ad = new AudioData({ format: "f32-planar", sampleRate: AAC.sampleRate, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round((o * 1e6) / AAC.sampleRate), data });
    enc.encode(ad); ad.close();
  }
  if (!error) await enc.flush();
  if (enc.state !== "closed") enc.close();
  if (error) throw error;
  config = config || Uint8Array.of(0x11, 0x90); // AAC-LC, 48 kHz, stereo
  return samples.length ? { sampleRate: AAC.sampleRate, channels: 2, config, skip: AAC_SKIP, samples } : null;
}
/** The sound for slide i: its biggest video that has any. null when there's none to keep. */
async function slideSound(i, L, len) {
  if (!set.sound || !(await canEncodeSound())) return null;
  const s = C.slides[i], vids = L.cells.map((c) => ({ it: item(s.ids[c.i]), area: c.w * c.h })).filter((x) => x.it.video).sort((a, b) => b.area - a.area);
  for (const { it } of vids) {
    const pcm = await readSound(it.file, it.clip.start, len);
    if (pcm && pcm[0].some((v) => Math.abs(v) > 1e-4)) { try { return await encodeSound(pcm); } catch { return null; } }
  }
  return null;
}

/** A slide with video as a looping MP4: every clip trimmed to the slide's length, 30 fps. */
async function videoSlide(i, look, progress) {
  const [W, H] = size(), fps = B.DUMP.fps, L = layoutFor(i), s = C.slides[i], len = slideLen(i), N = Math.max(1, Math.round(len * fps));
  const enc = await makeEncoder(W, H, fps);
  if (!enc) return null;
  const still = new Map(), vids = [];
  try {
    for (const cell of L.cells) {
      const it = item(s.ids[cell.i]);
      if (!it.video) { still.set(cell, await stillCell(it, cell, look)); continue; }
      const o = await openVideo(it.file), cw = Math.max(1, Math.round(cell.w)), ch = Math.max(1, Math.round(cell.h));
      vids.push({ cell, it, o, cw, ch, tmp: A.canvas(cw, ch) });
      await seekTo(o.v, it.clip.start);
    }
    const out = A.canvas(W, H), og = A.ctx2d(out), yuv = new Uint8Array((W * H * 3) / 2);
    const cs = { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false };
    for (let k = 0; k < N; k++) {
      const t = k / fps;
      await Promise.all(vids.map((x) => advance(x.o.v, x.it.clip.start + t)));
      for (const x of vids) {
        const c = cropFor(x.it, x.cell, t), g = A.ctx2d(x.tmp);
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
        g.drawImage(x.o.v, c.x * x.o.w, c.y * x.o.h, c.w * x.o.w, c.h * x.o.h, 0, 0, x.cw, x.ch);
        if (look) g.putImageData(await A.renderImageData(g.getImageData(0, 0, x.cw, x.ch), look, set.strength), 0, 0);
      }
      const vmap = new Map(vids.map((x) => [x.cell, x.tmp]));
      paintSlide(og, i, 1, (cell) => { const t2 = still.get(cell) || vmap.get(cell); return { img: t2, sx: 0, sy: 0, sw: t2.width, sh: t2.height }; });
      M.rgbaToI420(og.getImageData(0, 0, W, H).data, W, H, yuv);
      const fr = new VideoFrame(yuv, { format: "I420", codedWidth: W, codedHeight: H, timestamp: Math.round((k * 1e6) / fps), duration: Math.round(1e6 / fps), colorSpace: cs });
      try { await enc.encode(fr, k % (fps * 2) === 0); } finally { fr.close(); }
      if (k % 6 === 0) progress(k / N);
    }
    const { avcC, samples } = await enc.finish();
    out.width = out.height = 0;
    const audio = await slideSound(i, L, N / fps);
    return new Blob([M.muxMp4({ width: W, height: H, timescale: fps * 1000, avcC, samples, audio })], { type: "video/mp4" });
  } finally {
    vids.forEach((x) => closeVideo(x.o));
    still.forEach((t) => { t.width = t.height = 0; });
  }
}

const sharer = A.makeSharer($("#dShare"), "Save to Photos", "Ready. Tap to save");
const phoneSave = () => A.PHONE && A.canShareFiles(); // the camera roll is the main way out on a phone
async function shareSlides(files, key, note) {
  const how = await sharer.share(files, key);
  msg((how === "tap" ? `Your ${plural(files.length, "slide")} ${files.length === 1 ? "is" : "are"} ready. Tap the button again to save.` : "") + note, !!note);
}

async function exportSlides(mode) {
  if (!C.slides.length || C.busy) return;
  const key = snap(), made = mode === "share" && sharer.files(key);
  if (made) { // already made: share before anything else, while the tap still counts
    try { await shareSlides(made, key, ""); } catch (e) { msg((e && e.message) || "Something went wrong.", true); }
    return;
  }
  stopPlay();
  C.busy = true; updateButtons();
  const sleep = stayAwake(), look = curLook(), [W, H] = size(), files = [], n = C.slides.length;
  let videos = 0, stills = 0;
  try {
    for (let i = 0; i < n; i++) {
      const base = String(i + 1).padStart(2, "0");
      let blob = null, name = base + ".jpg";
      if (mode === "share") sharer.busy(`Making ${i + 1} of ${n}…`);
      if (slideLen(i) > 0) {
        msg(`Making slide ${i + 1} of ${n}, a ${secs(slideLen(i))} video… Keep this tab open.`);
        blob = await videoSlide(i, look, (f) => msg(`Making slide ${i + 1} of ${n}, a ${secs(slideLen(i))} video (${Math.round(f * 100)}%)… Keep this tab open.`));
        if (blob) { name = base + ".mp4"; videos++; } else stills++;
      }
      if (!blob) {
        if (!slideLen(i)) msg(`Making slide ${i + 1} of ${n} at full size…`);
        const L = layoutFor(i), s = C.slides[i], ready = new Map();
        for (const cell of L.cells) ready.set(cell, await stillCell(item(s.ids[cell.i]), cell, look));
        const out = A.canvas(W, H), og = out.getContext("2d");
        paintSlide(og, i, 1, (cell) => { const t = ready.get(cell); return { img: t, sx: 0, sy: 0, sw: t.width, sh: t.height }; });
        blob = await new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the JPEG."))), "image/jpeg", 0.95));
        out.width = out.height = 0; ready.forEach((t) => { t.width = t.height = 0; });
      }
      if (mode === "share") files.push(new File([blob], name, { type: blob.type || "image/jpeg" }));
      else if (!(await A.saveFile(blob, name))) { msg("Download cancelled."); return; }
      await tick();
    }
    const what = videos ? ` (${plural(videos, "video")} as MP4)` : "";
    const still = stills ? ` This browser can't make video files, so ${plural(stills, "video slide")} came out as still photos; Chrome, Edge or Safari 16.4 and newer make them as MP4.` : "";
    if (mode === "share") {
      if (snap() !== key) msg("You changed something while the slides were being made. Tap Save to Photos again.");
      else await shareSlides(files, key, still);
      return;
    }
    msg(`Downloaded ${plural(n, "slide")}${what}, named 01 to ${String(n).padStart(2, "0")}. Post them in that order.` + still, !!stills);
  } catch (e) {
    if (e && e.name === "AbortError") msg(""); else msg((e && e.message) || "Something went wrong.", true);
  } finally { sleep(); C.busy = false; if (mode === "share") sharer.busy(""); updateButtons(); }
}

function updateButtons() {
  const has = C.slides.length > 0;
  for (const id of ["#dExport", "#dShuffle", "#dShuffle2"]) $(id).disabled = !has || C.busy;
  const sh = $("#dShare");
  sh.hidden = !A.canShareFiles();
  sh.disabled = !has || C.busy;
  $("#dCount").textContent = countText(C.items);
  $("#dClipRow").hidden = !C.items.some((it) => it.video);
  $("#dExport").hidden = phoneSave(); $("#dFiles").hidden = !phoneSave(); $("#dFiles").disabled = C.busy;
  $("#dExport").className = A.canShareFiles() ? "ghost" : "primary";
  $("#dump").classList.toggle("none", !has);
}

// ---------- settings ----------
function syncControls() {
  $("#dRatio").value = set.ratio; $("#dOrder").value = set.order; $("#dStyle").value = set.style;
  $("#dGutter").value = set.gutter; $("#dMargin").value = set.margin; $("#dRadius").value = set.radius;
  $("#dBg").value = set.bg; $("#dColor").value = set.color; $("#dCaption").checked = !!set.caption; $("#dSound").checked = !!set.sound;
  document.querySelectorAll(".pal").forEach((n, k) => { n.value = set.palette[k]; });
  $("#dColorRow").hidden = set.bg !== "solid"; $("#dPalRow").hidden = set.bg !== "palette";
  $("#dRadiusRow").hidden = !["grid", "mosaic"].includes(set.style);
  const n = C.items.length, auto = B.defaultSlideCount(n || 1), max = Math.max(1, Math.min(B.DUMP.maxSlides, n || B.DUMP.maxSlides));
  $("#dSlides").max = String(max); $("#dSlides").value = String(Math.min(max, set.slides || auto));
  $("#dSlidesOut").textContent = set.slides ? String(Math.min(max, set.slides)) : `${Math.min(max, auto)} (auto)`;
  $("#dStrength").value = String(Math.round(set.strength * 100)); $("#dStrengthOut").textContent = Math.round(set.strength * 100) + "%";
  for (const b of $("#dLooks").children) b.setAttribute("aria-pressed", b.value === (set.lookId || "") ? "true" : "false");
  document.querySelectorAll("select[data-chips]").forEach(syncChips);
  $("#dStrengthRow").hidden = !set.lookId;
  $("#dClip").value = String(set.clip); $("#dClipOut").textContent = secs(set.clip);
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
// A select with data-chips shows its choices as buttons, so each is one tap and the slide stays in view.
function syncChips(sel) { for (const b of sel.nextElementSibling.children) b.setAttribute("aria-pressed", b.value === sel.value ? "true" : "false"); }
document.querySelectorAll("select[data-chips]").forEach((sel) => {
  const row = el("div", "chips"); row.setAttribute("role", "group"); row.setAttribute("aria-label", document.querySelector(`label[for=${sel.id}]`).textContent);
  for (const o of sel.options) {
    const b = el("button", "chip", o.textContent); b.type = "button"; b.value = o.value;
    b.onclick = () => { if (sel.value === o.value) return; sel.value = o.value; sel.dispatchEvent(new Event("change")); };
    row.append(b);
  }
  sel.hidden = true; sel.after(row);
});
// On a phone the settings show one group at a time, under the slide.
document.querySelectorAll("#dPanels button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll("#dPanels button").forEach((x) => x.setAttribute("aria-selected", x === b ? "true" : "false"));
  document.querySelectorAll(".dump-side .panel").forEach((p) => p.classList.toggle("on", p.dataset.panel === b.dataset.panel));
}));
bindSetting("#dRatio", "ratio");
bindSetting("#dOrder", "order", { regen: true });
bindSetting("#dStyle", "style");
bindSetting("#dGutter", "gutter", { parse: Number, live: true });
bindSetting("#dMargin", "margin", { parse: Number, live: true });
bindSetting("#dRadius", "radius", { parse: Number, live: true });
bindSetting("#dBg", "bg");
bindSetting("#dColor", "color", { live: true });
bindSetting("#dCaption", "caption", { parse: Boolean });
bindSetting("#dSound", "sound", { parse: Boolean });
canEncodeSound().then((ok) => { if (ok) return; $("#dSound").disabled = true; $("#dSoundNote").textContent = "This browser can't save sound, so videos come out silent. Chrome and Edge can."; });
document.querySelectorAll(".pal").forEach((n, k) => n.addEventListener("input", () => { set.palette[k] = n.value; saveSet(); renderAll(); }));
$("#dSlides").addEventListener("input", (e) => { $("#dSlidesOut").textContent = e.target.value; });
$("#dSlides").addEventListener("change", (e) => { remember(); set.slides = +e.target.value; saveSet(); regenerate(); syncControls(); });
$("#dClip").addEventListener("input", (e) => { $("#dClipOut").textContent = secs(+e.target.value); });
$("#dClip").addEventListener("change", (e) => {
  remember(); set.clip = +e.target.value; saveSet();
  for (const it of C.items) if (it.video) setClip(it);
  C.crops.clear(); renderAll(); syncControls();
});
$("#dAuto").onclick = () => { remember(); set.slides = 0; saveSet(); regenerate(); syncControls(); };
let strengthMark = false;
$("#dStrength").addEventListener("input", (e) => {
  if (!strengthMark) { remember(); strengthMark = true; }
  set.strength = +e.target.value / 100; $("#dStrengthOut").textContent = e.target.value + "%"; liveLook();
});
$("#dStrength").addEventListener("change", () => { strengthMark = false; saveSet(); applyLook(); });
$("#dStrength").addEventListener("dblclick", () => { remember(); set.strength = 1; saveSet(); syncControls(); applyLook(); });

$("#dShuffle").onclick = $("#dShuffle2").onclick = () => { if (C.busy) return; remember(); C.seed = 1 + Math.floor(Math.random() * 1e6); C.sel = null; regenerate(); };
$("#dUndo").onclick = undo;
$("#dRedo").onclick = redo;
$("#dExport").onclick = () => exportSlides("save");
$("#dFiles").onclick = () => exportSlides("save");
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
// "Make a carousel" in Edit Photos: the same photos, look and strength.
window.addEventListener("dumpadd", async (e) => {
  const { files, lookId, strength } = e.detail, same = (f) => `${f.name}|${f.size}|${f.lastModified}`;
  if (K.opening) { msg("Opening your last carousel first…"); await K.opening; }
  if (C.busy) { msg("Still working on the last thing. Try again in a moment."); return; }
  const have = new Set(C.items.map((it) => same(it.file))), add = files.filter((f) => !have.has(same(f)));
  if (C.items.length) remember();
  set.lookId = lookId || ""; set.strength = strength; saveSet(); syncControls();
  if (add.length) addFiles(add); else applyLook();
});
const zone = $("#dump");
zone.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); zone.classList.add("drag"); } });
zone.addEventListener("dragleave", (e) => { if (e.target === zone || !zone.contains(e.relatedTarget)) zone.classList.remove("drag"); });
zone.addEventListener("drop", (e) => { if (!e.dataTransfer || !e.dataTransfer.files.length) return; e.preventDefault(); zone.classList.remove("drag"); addFiles(e.dataTransfer.files); });

window.addEventListener("dumpview", (e) => {
  if (e.detail !== "dump") return;
  fillLooks(); syncControls();
  const look = curLook(), key = look ? `${look.id}|${set.strength}` : "";
  const shown = key !== C.lookKey ? applyLook() : renderAll();
  if (C.slides.length) goTo(C.cur, true); // a hidden carousel loses its scroll position
  if (K.note) Promise.resolve(shown).then(() => { msg(K.note); K.note = ""; });
});
window.addEventListener("resize", () => { if (!$("#dump").hidden && C.slides.length) goTo(C.cur, true); });

// ---------- keeping the carousel ----------
// The photos, videos and layout are copied into this browser's own storage (IndexedDB), so a
// refresh or a closed tab doesn't lose the work. Nothing is uploaded; "Start over" deletes it.
const Keep = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open("dump-studio-carousel", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("items", { keyPath: "id" }); r.result.createObjectStore("state"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => { const t = db.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error || new Error("Storage failed")); });
  };
  return {
    state: () => tx("state", "readonly", (s) => s.get("now")), setState: (v) => tx("state", "readwrite", (s) => s.put(v, "now")),
    ids: () => tx("items", "readonly", (s) => s.getAllKeys()), item: (id) => tx("items", "readonly", (s) => s.get(id)),
    put: (v) => tx("items", "readwrite", (s) => s.put(v)), del: (id) => tx("items", "readwrite", (s) => s.delete(id)),
  };
})();
const K = { opening: null, on: false, saved: new Set(), last: "", timer: 0, running: null, full: false, note: "" };
const toBlob = (cv) => new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't keep a preview."))), "image/jpeg", 0.92));

function touched() {
  if (K.check) return;
  K.check = setTimeout(() => { K.check = 0; if (!C.busy && sharer.check(snap())) msg(""); }, 0); // after the change lands
  clearTimeout(K.timer); K.timer = setTimeout(keepNow, 800);
}
async function keepNow() {
  if (!K.on || K.running) return;
  if (C.busy) { K.timer = setTimeout(keepNow, 800); return; }
  const now = snap();
  if (now === K.last) return;
  K.running = (async () => {
    const items = C.items.slice(), want = new Set(items.map((it) => it.id));
    // photos first, then the layout that uses them, then clear out what's no longer used
    for (const it of items) if (!K.saved.has(it.id)) {
      const { proxy, ...rest } = it;
      await Keep.put({ ...rest, proxyBlob: await toBlob(proxy) }); K.saved.add(it.id);
    }
    await Keep.setState({ v: 1, snap: now, cur: C.cur }); K.last = now;
    for (const id of [...K.saved]) if (!want.has(id)) { await Keep.del(id); K.saved.delete(id); }
  })();
  let ok = true;
  try { await K.running; K.full = false; } catch {
    ok = false; // the last version that fit is still there; the next change tries again
    if (!K.full) msg("There isn't enough room in this browser to keep your latest changes. Download your slides before you close this page.", true);
    K.full = true;
  } finally { K.running = null; }
  if (ok && snap() !== K.last) { clearTimeout(K.timer); K.timer = setTimeout(keepNow, 800); }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") keepNow(); });

async function reopen() {
  const st = await Keep.state(), ids = new Set(await Keep.ids());
  K.saved = ids;
  if (!st || st.v !== 1) return;
  const o = JSON.parse(st.snap);
  if (!o.items.length) return;
  const got = [];
  for (const id of o.items) {
    const r = ids.has(id) && (await Keep.item(id));
    if (!r) continue;
    const { proxyBlob, ...it } = r, im = await A.loadImage(proxyBlob);
    it.proxy = A.canvas(im.w, im.h); A.ctx2d(it.proxy).drawImage(im.im, 0, 0); URL.revokeObjectURL(im.url);
    got.push(it);
  }
  if (!got.length) return;
  for (const it of got) C.all.set(it.id, it);
  const have = new Set(got.map((it) => it.id));
  o.slides = o.slides.map((s) => ({ ...s, ids: s.ids.filter((id) => have.has(id)) })).filter((s) => s.ids.length);
  o.set = { ...DEFAULTS, ...o.set };
  C.cur = Math.max(0, Math.min(st.cur || 0, o.slides.length - 1));
  K.last = st.snap;
  restore(JSON.stringify(o));
  K.note = "Here's the carousel you were working on. Start over clears it from this device.";
  if (!$("#dump").hidden) { msg(K.note); K.note = ""; }
}

// Only one tab keeps the carousel, so two tabs can't overwrite each other.
async function startKeeping() {
  C.busy = true; updateButtons();
  let opened; K.opening = new Promise((r) => { opened = r; });
  try { await reopen(); K.on = true; } catch { /* no storage here (a private window, say): it works, just isn't kept */ }
  finally { C.busy = false; K.opening = null; updateButtons(); opened(); }
  if (C.items.length && !$("#dump").hidden && looks().length) applyLook();
}
syncControls(); updateUndo(); renderAll();
if (navigator.locks) navigator.locks.request("dump-studio-carousel", { ifAvailable: true }, async (lock) => {
  if (!lock) { msg("Your carousel is open in another tab. Changes here won't be kept."); return; }
  await startKeeping();
  await new Promise(() => {}); // hold the lock until the tab closes
}).catch(() => {});
else startKeeping();
}
