// Dump Builder core: photo analysis, moments, ordering, splitting into slides, hero pick, layouts and
// smart crop. Pure functions with no DOM, so the same file runs in the browser and in Node (tests).
// Videos are planned like photos (from a poster frame), plus a best clip and a crop path that
// follows the subject.

const DUMP = {
  maxSlides: 20,
  maxPerSlide: 9,
  proxyLongEdge: 640,
  salGrid: 32,          // saliency map long side, in cells
  wSize: 4,             // cost per (items - target)^2 on a slide
  wMoment: 1.5,         // cost of cutting through a moment
  wVideo: 3,            // cost per video above the fair share on a slide (a swap pass fixes the rest)
  dupHamming: 10,       // dHash bits apart that still count as the same shot
  maxVideoSeconds: 60,  // longest clip on a slide
  clipSeconds: 10,      // default clip length
  videoSamples: 24,     // frames looked at per video
  fps: 30,              // exported video slides
  panSpeed: 0.12,       // most the crop may move per second, as a share of the frame
};

// ---------- small helpers ----------
function drng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clampN = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
function medianOf(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

// sRGB 0..255 -> CIELAB (D65)
function rgbToLab(r, g, b) {
  const L = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const R = L(r), G = L(g), B = L(b);
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const f = (t) => (t > 0.008856451679035631 ? Math.cbrt(t) : t / 0.12841854934601665 + 4 / 29);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function labToRgb(L, a, b) {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const fi = (t) => (t > 6 / 29 ? t * t * t : 0.12841854934601665 * (t - 4 / 29));
  const x = fi(fx) * 0.95047, y = fi(fy), z = fi(fz) * 1.08883;
  const R = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const G = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const B = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  const g = (c) => Math.round(255 * clampN(c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055, 0, 1));
  return [g(R), g(G), g(B)];
}
const labDist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");

// ---------- capture time ----------
/**
 * When a photo was taken, from the EXIF block in a JPEG's or PNG's first bytes: {time, wall} or null.
 * time is ms since epoch, using the camera's UTC offset when it wrote one, so photos and videos from
 * another time zone sort together. wall is what the camera's own clock said, as if that clock ran on
 * UTC, for printing the date. tiffAt: where the EXIF data starts, when that's known (HEIC).
 */
function exifTime(buf, tiffAt = -1) {
  const u = new Uint8Array(buf), n = Math.min(u.length, 1 << 20);
  const isTiff = (t) => (u[t] === 0x49 && u[t + 1] === 0x49 && u[t + 2] === 0x2a && u[t + 3] === 0) || (u[t] === 0x4d && u[t + 1] === 0x4d && u[t + 2] === 0 && u[t + 3] === 0x2a);
  let tiff = tiffAt >= 0 && isTiff(tiffAt) ? tiffAt : -1;
  for (let i = 0; tiff < 0 && i + 10 < n; i++) {
    if (u[i + 3] !== 0x66) continue;
    if (u[i] === 0x45 && u[i + 1] === 0x78 && u[i + 2] === 0x69 && u[i + 4] === 0 && u[i + 5] === 0 && isTiff(i + 6)) tiff = i + 6; // "Exif", in a JPEG
    else if (u[i] === 0x65 && u[i + 1] === 0x58 && u[i + 2] === 0x49 && isTiff(i + 4)) tiff = i + 4; // "eXIf", in a PNG
  }
  if (tiff < 0) return null;
  const le = u[tiff] === 0x49;
  const r16 = (o) => (o + 2 > u.length ? 0 : le ? u[o] | (u[o + 1] << 8) : (u[o] << 8) | u[o + 1]);
  const r32 = (o) => (o + 4 > u.length ? 0 : le ? (u[o] | (u[o + 1] << 8) | (u[o + 2] << 16) | (u[o + 3] << 24)) >>> 0 : ((u[o] << 24) | (u[o + 1] << 16) | (u[o + 2] << 8) | u[o + 3]) >>> 0);
  const str = (o, len) => { let s = ""; for (let i = 0; i < len && o + i < u.length && u[o + i]; i++) s += String.fromCharCode(u[o + i]); return s; };
  const readIfd = (off) => {
    const out = {}, p = tiff + off, cnt = r16(p);
    if (!cnt || cnt > 500) return out;
    for (let k = 0; k < cnt; k++) {
      const e = p + 2 + k * 12, tag = r16(e), type = r16(e + 2), count = r32(e + 4);
      if (type === 2) out[tag] = str(count > 4 ? tiff + r32(e + 8) : e + 8, count);
      else if (type === 4 || type === 3) out[tag] = type === 4 ? r32(e + 8) : r16(e + 8);
    }
    return out;
  };
  const ifd0 = readIfd(r32(tiff + 4));
  const exif = ifd0[0x8769] ? readIfd(ifd0[0x8769]) : {};
  const s = exif[0x9003] || exif[0x9004] || ifd0[0x0132];
  const m = s && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m || m[1] === "0000") return null;
  const sub = parseInt(exif[0x9291] || "0", 10) || 0;
  const at = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]], z = /^([+-])(\d{2}):(\d{2})/.exec(exif[0x9011] || exif[0x9012] || exif[0x9010] || "");
  const wall = Date.UTC(...at) + Math.min(sub, 999);
  const time = z ? wall - (z[1] === "-" ? -1 : 1) * (+z[2] * 60 + +z[3]) * 60000 : new Date(...at).getTime() + Math.min(sub, 999);
  return Number.isFinite(time) ? { time, wall } : null;
}

/** Where a HEIC file keeps its EXIF block, from the file's first bytes: {at, len} in the file, or null. */
function heicExifSpot(buf) {
  const v = new DataView(buf), type = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  function* boxes(from, to) {
    while (from + 8 <= to) {
      const len = v.getUint32(from) || to - from;
      if (len < 8) return;
      yield { type: type(from + 4), at: from + 8, end: Math.min(from + len, to) };
      from += len;
    }
  }
  try {
    if (type(4) !== "ftyp") return null;
    let meta = null, id = null, loc = null;
    for (const b of boxes(0, buf.byteLength)) if (b.type === "meta") { meta = b; break; }
    if (!meta) return null;
    for (const b of boxes(meta.at + 4, meta.end)) {
      if (b.type === "iloc") loc = b;
      if (b.type !== "iinf") continue;
      for (const e of boxes(b.at + (v.getUint8(b.at) ? 8 : 6), b.end)) { // each item's id and kind
        const ver = v.getUint8(e.at), wide = ver > 2 ? 4 : 2, p = e.at + 4;
        if (e.type === "infe" && ver > 1 && type(p + wide + 2) === "Exif") id = wide === 4 ? v.getUint32(p) : v.getUint16(p);
      }
    }
    if (id == null || !loc) return null;
    let p = loc.at + 4;
    const num = (size) => { let x = 0; while (size-- > 0) x = x * 256 + v.getUint8(p++); return x; };
    const ver = v.getUint8(loc.at), s1 = num(1), s2 = num(1), wide = ver < 2 ? 2 : 4; // field sizes, then where each item is
    for (let i = num(wide); i > 0; i--) {
      const item = num(wide), inFile = !ver || (num(2) & 15) === 0;
      num(2);
      const base = num(s2 >> 4), parts = num(2);
      for (let k = 0; k < parts; k++) {
        if (ver) num(s2 & 15);
        const at = num(s1 >> 4), len = num(s1 & 15);
        if (item === id && inFile) return { at: base + at, len };
      }
    }
  } catch { /* cut short or not what it seems */ }
  return null;
}

// ---------- analysis ----------
function boxDown(px, w, h, maxSide) {
  const s = Math.min(1, maxSide / Math.max(w, h)), dw = Math.max(1, Math.round(w * s)), dh = Math.max(1, Math.round(h * s));
  const out = new Float32Array(dw * dh * 3), cnt = new Float32Array(dw * dh);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(dh - 1, Math.floor((y * dh) / h));
    for (let x = 0; x < w; x++) {
      const tx = Math.min(dw - 1, Math.floor((x * dw) / w)), t = ty * dw + tx, q = (y * w + x) * 4;
      out[t * 3] += px[q]; out[t * 3 + 1] += px[q + 1]; out[t * 3 + 2] += px[q + 2]; cnt[t]++;
    }
  }
  for (let t = 0; t < dw * dh; t++) { const c = cnt[t] || 1; out[t * 3] /= c; out[t * 3 + 1] /= c; out[t * 3 + 2] /= c; }
  return { w: dw, h: dh, d: out };
}

function blurGrid(a, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += a[y * w + xx]; c++; } }
    tmp[y * w + x] = s / c;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; c++; } }
    out[y * w + x] = s / c;
  }
  return out;
}

function kmeansLab(labs, k, iters = 8) {
  const n = labs.length / 3;
  if (!n) return [];
  const idx = Array.from({ length: n }, (_, i) => i).sort((p, q) => labs[p * 3] - labs[q * 3]);
  let C = Array.from({ length: k }, (_, j) => { const i = idx[Math.min(n - 1, Math.floor(((j + 0.5) * n) / k))]; return [labs[i * 3], labs[i * 3 + 1], labs[i * 3 + 2]]; });
  const cnt = new Array(k).fill(0);
  for (let it = 0; it < iters; it++) {
    const S = C.map(() => [0, 0, 0]); cnt.fill(0);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let j = 0; j < k; j++) { const d = (labs[i * 3] - C[j][0]) ** 2 + (labs[i * 3 + 1] - C[j][1]) ** 2 + (labs[i * 3 + 2] - C[j][2]) ** 2; if (d < bd) { bd = d; best = j; } }
      S[best][0] += labs[i * 3]; S[best][1] += labs[i * 3 + 1]; S[best][2] += labs[i * 3 + 2]; cnt[best]++;
    }
    C = C.map((c, j) => (cnt[j] ? S[j].map((v) => v / cnt[j]) : c));
  }
  return C.map((c, j) => ({ lab: c, share: cnt[j] / n })).filter((c) => c.share > 0).sort((p, q) => q.share - p.share);
}

/**
 * Analyze a proxy photo (8-bit RGBA). `faces` are boxes from a face detector in 0..1 image
 * coordinates ({x, y, w, h}); pass [] when none is available.
 */
function analyze(px, w, h, faces = []) {
  // sharpness: variance of the Laplacian on gray, at proxy size
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  let ls = 0, ls2 = 0, ln = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
    ls += v; ls2 += v * v; ln++;
  }
  const sharpness = ln ? Math.log1p(ls2 / ln - (ls / ln) ** 2) : 0;

  // small RGB, Lab, stats
  const sm = boxDown(px, w, h, 64), n = sm.w * sm.h, lab = new Float32Array(n * 3);
  let sumL = 0, clipLo = 0, clipHi = 0, rgA = 0, rgA2 = 0, ybA = 0, ybA2 = 0;
  for (let i = 0; i < n; i++) {
    const r = sm.d[i * 3], g = sm.d[i * 3 + 1], b = sm.d[i * 3 + 2], L = rgbToLab(r, g, b);
    lab[i * 3] = L[0]; lab[i * 3 + 1] = L[1]; lab[i * 3 + 2] = L[2]; sumL += L[0];
    if (L[0] < 4) clipLo++; if (L[0] > 97) clipHi++;
    const rg = r - g, yb = 0.5 * (r + g) - b; rgA += rg; rgA2 += rg * rg; ybA += yb; ybA2 += yb * yb;
  }
  const meanL = sumL / n;
  const sRG = Math.sqrt(Math.max(0, rgA2 / n - (rgA / n) ** 2)), sYB = Math.sqrt(Math.max(0, ybA2 / n - (ybA / n) ** 2));
  const colorfulness = Math.hypot(sRG, sYB) + 0.3 * Math.hypot(rgA / n, ybA / n);
  const exposure = clampN(1 - Math.abs(meanL - 52) / 52 - 2 * (clipLo + clipHi) / n, 0, 1);
  const meanLab = [0, 0, 0];
  for (let i = 0; i < n; i++) { meanLab[0] += lab[i * 3]; meanLab[1] += lab[i * 3 + 1]; meanLab[2] += lab[i * 3 + 2]; }
  meanLab[0] /= n; meanLab[1] /= n; meanLab[2] /= n;
  const palette = kmeansLab(lab, 4).map((c) => ({ lab: c.lab.map((v) => Math.round(v * 10) / 10), share: Math.round(c.share * 1000) / 1000 }));

  // dHash: 9x8 gray, 64 bits as 16 hex chars
  const dh = new Float32Array(72);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) {
    const x0 = Math.floor((x * w) / 9), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / 9)), y0 = Math.floor((y * h) / 8), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / 8));
    let s = 0, c = 0;
    for (let yy = y0; yy < y1; yy += Math.max(1, (y1 - y0) >> 3)) for (let xx = x0; xx < x1; xx += Math.max(1, (x1 - x0) >> 3)) { s += gray[yy * w + xx]; c++; }
    dh[y * 9 + x] = s / c;
  }
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += dh[y * 9 + x] < dh[y * 9 + x + 1] ? "1" : "0";
  let dhash = "";
  for (let i = 0; i < 64; i += 4) dhash += parseInt(bits.slice(i, i + 4), 2).toString(16);

  // saliency on a grid: local + global color contrast, skin boost, center prior, faces
  const sg = boxDown(px, w, h, DUMP.salGrid), gw = sg.w, gh = sg.h, m = gw * gh;
  const gl = [new Float32Array(m), new Float32Array(m), new Float32Array(m)], skin = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    const r = sg.d[i * 3], g = sg.d[i * 3 + 1], b = sg.d[i * 3 + 2], L = rgbToLab(r, g, b);
    gl[0][i] = L[0]; gl[1][i] = L[1]; gl[2][i] = L[2];
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    skin[i] = cb > 77 && cb < 127 && cr > 135 && cr < 173 && r > 60 && r > b ? 1 : 0;
  }
  const rad = Math.max(2, Math.round(Math.max(gw, gh) / 6));
  const bl = gl.map((c) => blurGrid(c, gw, gh, rad));
  const sal = new Float32Array(m);
  let smax = 1e-6;
  for (let y = 0, i = 0; y < gh; y++) for (let x = 0; x < gw; x++, i++) {
    const loc = Math.hypot(gl[0][i] - bl[0][i], gl[1][i] - bl[1][i], gl[2][i] - bl[2][i]);
    const glob = Math.hypot(gl[0][i] - meanLab[0], gl[1][i] - meanLab[1], gl[2][i] - meanLab[2]);
    const dx = (x + 0.5) / gw - 0.5, dy = (y + 0.5) / gh - 0.45, center = Math.exp(-(dx * dx + dy * dy) / 0.18);
    sal[i] = (0.6 * loc + 0.4 * glob) * (0.55 + 0.45 * center) * (1 + 0.8 * skin[i]);
    smax = Math.max(smax, sal[i]);
  }
  for (let i = 0; i < m; i++) sal[i] /= smax;
  const sal2 = blurGrid(sal, gw, gh, 1);
  for (const f of faces) {
    const x0 = Math.floor(f.x * gw), x1 = Math.ceil((f.x + f.w) * gw), y0 = Math.floor(f.y * gh), y1 = Math.ceil((f.y + f.h) * gh);
    for (let y = Math.max(0, y0); y < Math.min(gh, y1); y++) for (let x = Math.max(0, x0); x < Math.min(gw, x1); x++) sal2[y * gw + x] = Math.max(sal2[y * gw + x], 1.5);
  }
  // subject strength: share of saliency in the top fifth of cells
  const sorted = [...sal2].sort((a, b) => b - a), tot = sorted.reduce((a, b) => a + b, 0) || 1;
  const top = sorted.slice(0, Math.max(1, Math.round(m / 5))).reduce((a, b) => a + b, 0);
  const subject = clampN((top / tot - 0.2) / 0.5, 0, 1);

  return {
    w, h, sharpness, exposure, colorfulness, meanLab, palette, dhash, subject,
    faces: faces.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h })),
    sal: { w: gw, h: gh, d: Array.from(sal2, (v) => Math.round(v * 1000) / 1000) },
  };
}

function hamming(a, b) {
  if (!a || !b) return 64;
  let d = 0;
  for (let i = 0; i < 16; i++) { let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { d += x & 1; x >>= 1; } }
  return d;
}

// ---------- scores, moments, order ----------
/** Score every item 0..1 for picking heroes: faces, sharpness, subject, exposure, colorfulness (ranked within the batch). */
function scoreItems(items) {
  const rank = (key) => {
    const v = items.map((it) => (it.a ? it.a[key] : 0)), s = [...v].sort((a, b) => a - b);
    return v.map((x) => (s.length > 1 ? s.indexOf(x) / (s.length - 1) : 0.5));
  };
  const sharp = rank("sharpness"), col = rank("colorfulness");
  return items.map((it, i) => {
    const a = it.a || {};
    const faceArea = (a.faces || []).reduce((s, f) => s + f.w * f.h, 0);
    const face = (a.faces || []).length ? clampN(0.6 + faceArea * 4, 0, 1) : 0;
    return 0.3 * face + 0.25 * sharp[i] + 0.2 * (a.subject || 0) + 0.15 * (a.exposure || 0) + 0.1 * col[i];
  });
}

/**
 * Group items (already sorted by time) into moments: a new moment starts when the gap is much
 * longer than usual for this batch. Near-duplicates always stay with the shot before them.
 * Returns {moment: id per item, cut: cost of cutting before item i (0 for i = 0)}.
 */
function findMoments(items) {
  const n = items.length, gaps = [];
  for (let i = 1; i < n; i++) {
    const a = items[i - 1].time, b = items[i].time;
    gaps.push(a != null && b != null ? Math.abs(b - a) / 1000 : null);
  }
  const known = gaps.filter((g) => g != null && g > 0);
  const thr = known.length ? clampN(5 * medianOf(known), 90, 3 * 3600) : 90;
  const moment = new Array(n).fill(0), cut = new Array(n).fill(0);
  let id = 0;
  for (let i = 1; i < n; i++) {
    const g = gaps[i - 1];
    const dup = hamming(items[i - 1].a && items[i - 1].a.dhash, items[i].a && items[i].a.dhash) <= DUMP.dupHamming;
    const same = dup || (g != null && g <= thr);
    if (!same) id++;
    moment[i] = id;
    // inside a moment, prefer cutting at its bigger gaps; never between near-duplicates
    cut[i] = !same ? 0 : dup ? DUMP.wMoment * 2 : DUMP.wMoment * (1 - 0.6 * clampN((g || 0) / thr, 0, 1));
  }
  return { moment, cut };
}

/** Item order: "time" (capture time, then name) or "color" (moments chained by color, kept whole). */
function orderItems(items, mode = "time") {
  const byTime = [...items].sort((p, q) => (p.time ?? Infinity) - (q.time ?? Infinity) || String(p.name).localeCompare(String(q.name)) || 0);
  if (mode !== "color" || byTime.length < 3) return byTime;
  const { moment } = findMoments(byTime);
  const groups = [];
  byTime.forEach((it, i) => { (groups[moment[i]] = groups[moment[i]] || []).push(it); });
  const cols = groups.map((g) => {
    const c = [0, 0, 0]; g.forEach((it) => { const m = (it.a && it.a.meanLab) || [50, 0, 0]; c[0] += m[0]; c[1] += m[1]; c[2] += m[2]; });
    return c.map((v) => v / g.length);
  });
  const k = groups.length;
  if (k < 3) return byTime;
  const dist = (i, j) => { const p = cols[i], q = cols[j]; return Math.hypot(0.6 * (p[0] - q[0]), p[1] - q[1], p[2] - q[2]); };
  // start at the moment farthest from the average color, then nearest neighbour
  const avg = [0, 1, 2].map((c) => cols.reduce((s, v) => s + v[c], 0) / k);
  let start = 0, far = -1;
  cols.forEach((c, i) => { const d = Math.hypot(0.6 * (c[0] - avg[0]), c[1] - avg[1], c[2] - avg[2]); if (d > far) { far = d; start = i; } });
  const path = [start], used = new Set([start]);
  while (path.length < k) {
    const last = path[path.length - 1]; let best = -1, bd = Infinity;
    for (let j = 0; j < k; j++) if (!used.has(j) && dist(last, j) < bd) { bd = dist(last, j); best = j; }
    path.push(best); used.add(best);
  }
  // 2-opt on an open path
  let improved = true, guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let i = 0; i < k - 2; i++) for (let j = i + 2; j < k; j++) {
      const a = path[i], b = path[i + 1], c = path[j], d = j + 1 < k ? path[j + 1] : -1;
      const before = dist(a, b) + (d >= 0 ? dist(c, d) : 0), after = dist(a, c) + (d >= 0 ? dist(b, d) : 0);
      if (after + 1e-9 < before) { path.splice(i + 1, j - i, ...path.slice(i + 1, j + 1).reverse()); improved = true; }
    }
  }
  return path.flatMap((g) => groups[g]);
}

// ---------- splitting into slides ----------
/**
 * Cut n ordered items into S consecutive slides with dynamic programming, minimizing uneven
 * sizes, cuts through moments (`cut[i]` = cost of a cut before item i) and slides holding more
 * than their fair share of videos. `jitter` > 0 adds seeded noise to cut costs (for Shuffle).
 * Returns slide sizes.
 */
function splitSizes(n, S, { cut = [], video = [], maxPer = DUMP.maxPerSlide, seed = 0, jitter = 0 } = {}) {
  if (n <= 0) return [];
  S = clampN(Math.round(S) || 1, 1, n);
  maxPer = Math.max(maxPer, Math.ceil(n / S));
  const target = n / S, V = video.filter(Boolean).length, fair = Math.ceil(V / S);
  const vpre = [0]; for (let i = 0; i < n; i++) vpre.push(vpre[i] + (video[i] ? 1 : 0));
  const r = drng(seed), noise = Array.from({ length: n }, () => (jitter ? r() * jitter : 0));
  const INF = 1e18, dp = Array.from({ length: S + 1 }, () => new Float64Array(n + 1).fill(INF)), from = Array.from({ length: S + 1 }, () => new Int32Array(n + 1).fill(-1));
  dp[0][0] = 0;
  for (let s = 1; s <= S; s++) {
    for (let i = s; i <= n - (S - s); i++) {
      for (let j = Math.max(s - 1, i - maxPer); j <= i - 1; j++) {
        if (dp[s - 1][j] >= INF) continue;
        const size = i - j, v = vpre[i] - vpre[j];
        let c = dp[s - 1][j] + DUMP.wSize * (size - target) ** 2 + DUMP.wVideo * Math.max(0, v - fair);
        if (j > 0) c += (cut[j] || 0) + noise[j];
        if (c < dp[s][i]) { dp[s][i] = c; from[s][i] = j; }
      }
    }
  }
  const sizes = [];
  for (let s = S, i = n; s > 0; s--) { const j = from[s][i]; sizes.unshift(i - j); i = j; }
  return sizes;
}

/**
 * Plan the slides. `items` are in display order and carry {id, time, video, a, score}.
 * Locked slides keep exactly their items at their position; pinned items stay on their slide.
 * Returns an array of slides, each an array of item ids.
 */
function planSlides(items, S, { lockedSlides = [], pinned = {}, seed = 0, jitter = 0 } = {}) {
  const lockedIds = new Set(lockedSlides.flatMap((l) => l.ids));
  const free = items.filter((it) => !lockedIds.has(it.id));
  const freeS = Math.max(free.length ? 1 : 0, Math.min(free.length, S - lockedSlides.length));
  const { cut } = findMoments(free);
  const sizes = splitSizes(free.length, freeS, { cut, video: free.map((it) => !!it.video), seed, jitter });
  const groups = []; let k = 0;
  for (const s of sizes) { groups.push(free.slice(k, k + s).map((it) => it.id)); k += s; }
  spreadVideos(groups, new Set(free.filter((it) => it.video).map((it) => it.id)));
  const total = groups.length + lockedSlides.length, slides = new Array(total).fill(null);
  for (const l of [...lockedSlides].sort((a, b) => a.index - b.index)) {
    let at = clampN(l.index, 0, total - 1);
    while (slides[at]) at = (at + 1) % total;
    slides[at] = { ids: [...l.ids], locked: true };
  }
  let g = 0;
  for (let i = 0; i < total; i++) if (!slides[i]) slides[i] = { ids: groups[g++], locked: false };
  // pinned items go back to their slide, swapping with the weakest unpinned item there
  const score = new Map(items.map((it) => [it.id, it.score || 0]));
  for (const [id, want] of Object.entries(pinned)) {
    if (lockedIds.has(id) || want == null || want >= total || slides[want].locked) continue;
    const now = slides.findIndex((s) => s.ids.includes(id));
    if (now < 0 || now === want) continue;
    const cand = slides[want].ids.filter((x) => pinned[x] !== want).sort((a, b) => score.get(a) - score.get(b));
    const out = slides[now].ids.indexOf(id);
    if (cand.length) {
      const victim = cand[0];
      slides[want].ids[slides[want].ids.indexOf(victim)] = id;
      slides[now].ids[out] = victim;
    } else { slides[now].ids.splice(out, 1); slides[want].ids.push(id); }
  }
  return slides.filter((s) => s.ids.length).map((s) => s.ids);
}

/**
 * Which slides stay as they are when photos are added: locked ones always, and the ones changed by
 * hand (`edited`) while everything else still fits on the slides left over. `n` counts all photos,
 * the new ones too. Returns {keep: [{index, ids, locked, edited}], room: photos that fit on the rest}.
 */
function slidesToKeep(slides, n, { max = DUMP.maxSlides, per = DUMP.maxPerSlide } = {}) {
  const keep = slides.map((s, index) => ({ index, ids: s.ids, locked: !!s.locked, edited: !!s.edited })).filter((s) => s.locked || s.edited);
  const left = () => n - keep.reduce((a, s) => a + s.ids.length, 0), room = () => Math.max(0, max - keep.length) * per;
  while (left() > room()) {
    let k = -1;
    keep.forEach((s, i) => { if (!s.locked && (k < 0 || s.ids.length <= keep[k].ids.length)) k = i; });
    if (k < 0) break;
    keep.splice(k, 1); // the smallest hand-changed slide makes the most room
  }
  return { keep, room: room() };
}

/** How many slides to make: `want` (0 for automatic) stretched so no slide has to hold more than 9. */
function slideTotal(n, keep, want = 0, { max = DUMP.maxSlides, per = DUMP.maxPerSlide } = {}) {
  const free = n - keep.reduce((a, s) => a + s.ids.length, 0);
  const least = keep.length + Math.ceil(free / per), auto = keep.length ? keep.length + (free ? defaultSlideCount(free) : 0) : defaultSlideCount(n);
  return Math.min(max, n, Math.max(least, want || auto));
}

/**
 * When the time order packs videos too tightly for any even split, swap the extra videos with
 * photos on the nearest slides that are under their share. Changes `groups` in place.
 */
function spreadVideos(groups, isVideo) {
  const fair = Math.ceil([...isVideo].length / Math.max(1, groups.length));
  const count = (g) => g.filter((id) => isVideo.has(id)).length;
  for (let guard = 0; guard < 400; guard++) {
    const over = groups.findIndex((g) => count(g) > fair);
    if (over < 0) return;
    let to = -1;
    for (let d = 1; d < groups.length && to < 0; d++) for (const k of [over - d, over + d]) if (k >= 0 && k < groups.length && count(groups[k]) < fair && groups[k].some((id) => !isVideo.has(id))) { to = k; break; }
    if (to < 0) return;
    // move the video at the edge facing the target, take the target's photo at the facing edge
    const vids = groups[over].map((id, i) => [id, i]).filter(([id]) => isVideo.has(id));
    const [vid, vi] = to > over ? vids[vids.length - 1] : vids[0];
    const photos = groups[to].map((id, i) => [id, i]).filter(([id]) => !isVideo.has(id));
    const [ph, pi] = to > over ? photos[0] : photos[photos.length - 1];
    groups[over][vi] = ph; groups[to][pi] = vid;
  }
}

/** Default slide count: about 3 items a slide, at most 20. */
const defaultSlideCount = (n) => clampN(Math.ceil(n / 3.4), 1, DUMP.maxSlides);

/**
 * When there are more items than slides can hold (20 x 9), drop the weakest near-duplicates first,
 * then the weakest shots. Returns the ids to keep.
 */
function trimToFit(items, limit) {
  if (items.length <= limit) return items.map((it) => it.id);
  const sorted = [...items].sort((p, q) => (p.time ?? 0) - (q.time ?? 0));
  const dupOf = new Map();
  for (let i = 1; i < sorted.length; i++) if (hamming(sorted[i - 1].a && sorted[i - 1].a.dhash, sorted[i].a && sorted[i].a.dhash) <= DUMP.dupHamming) dupOf.set(sorted[i].id, true);
  const order = [...items].sort((p, q) => (dupOf.has(q.id) - dupOf.has(p.id)) || (p.score || 0) - (q.score || 0));
  const drop = new Set(order.slice(0, items.length - limit).map((it) => it.id));
  return items.filter((it) => !drop.has(it.id)).map((it) => it.id);
}

// ---------- smart crop ----------
/**
 * Crop of aspect `ar` (w/h) from an image, as {x, y, w, h} in 0..1 image coordinates.
 * Keeps faces inside (with padding) and as much of the subject as possible. `focus` ({x, y} in
 * 0..1) overrides: the crop centers on it. `zoom` >= 1 crops tighter.
 */
function smartCrop(a, ar, focus = null, zoom = 1) {
  const iar = a.w / a.h;
  let cw, ch;
  if (ar > iar) { cw = 1; ch = iar / ar; } else { ch = 1; cw = ar / iar; }
  cw /= zoom; ch /= zoom;
  if (focus) return { x: clampN(focus.x - cw / 2, 0, 1 - cw), y: clampN(focus.y - ch / 2, 0, 1 - ch), w: cw, h: ch };
  const S = a.sal, faces = a.faces || [];
  const score = (x, y) => {
    let s = 0;
    const x0 = x * S.w, x1 = (x + cw) * S.w, y0 = y * S.h, y1 = (y + ch) * S.h;
    for (let gy = Math.floor(y0); gy < Math.ceil(y1); gy++) for (let gx = Math.floor(x0); gx < Math.ceil(x1); gx++) {
      if (gx < 0 || gy < 0 || gx >= S.w || gy >= S.h) continue;
      const ox = Math.min(gx + 1, x1) - Math.max(gx, x0), oy = Math.min(gy + 1, y1) - Math.max(gy, y0);
      if (ox > 0 && oy > 0) s += S.d[gy * S.w + gx] * ox * oy;
    }
    for (const f of faces) {
      const px = f.w * 0.25, py = f.h * 0.3;
      const fx0 = f.x - px, fx1 = f.x + f.w + px, fy0 = f.y - py * 1.4, fy1 = f.y + f.h + py;
      const inside = Math.max(0, Math.min(fx1, x + cw) - Math.max(fx0, x)) * Math.max(0, Math.min(fy1, y + ch) - Math.max(fy0, y));
      const area = (fx1 - fx0) * (fy1 - fy0);
      s += 1000 * (area ? inside / area : 0);
    }
    return s;
  };
  const steps = 48;
  let best = { x: (1 - cw) / 2, y: (1 - ch) / 2 }, bs = -Infinity;
  for (let yi = 0; yi <= (ch < 1 ? steps : 0); yi++) for (let xi = 0; xi <= (cw < 1 ? steps : 0); xi++) {
    const x = cw < 1 ? ((1 - cw) * xi) / steps : 0, y = ch < 1 ? ((1 - ch) * yi) / steps : 0;
    // small pull to the center so empty scenes stay centered
    const s = score(x, y) - 0.02 * (Math.abs(x + cw / 2 - 0.5) + Math.abs(y + ch / 2 - 0.5)) * S.w * S.h / 10;
    if (s > bs + 1e-9) { bs = s; best = { x, y }; }
  }
  return { x: best.x, y: best.y, w: cw, h: ch };
}

/** Where a crop's center sits, for showing and editing the focus point. */
const cropCenter = (c) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });

// ---------- layouts ----------
const STYLES = ["grid", "mosaic", "polaroid", "filmstrip", "scrapbook"];
const STYLE_NAMES = { grid: "Clean grid", mosaic: "Mosaic", polaroid: "Polaroid", filmstrip: "Film strip", scrapbook: "Scrapbook" };

const cropLoss = (cellAr, imgAr) => Math.abs(Math.log(cellAr / imgAr));

function contentBox(W, H, o) {
  const m = o.margin, cap = o.caption ? Math.round(H * 0.07) : 0;
  return { x: m, y: m, w: W - 2 * m, h: H - 2 * m - cap, cap: cap ? { x: m, y: H - m - cap, w: W - 2 * m, h: cap } : null };
}

/** Rank-match items to cells by aspect, hero to the biggest cell. Returns item index per cell. */
function assignCells(cells, ars, hero) {
  const order = cells.map((c, i) => i);
  const biggest = order.reduce((b, i) => (cells[i].w * cells[i].h > cells[b].w * cells[b].h ? i : b), 0);
  const rest = order.filter((i) => i !== biggest).sort((p, q) => cells[p].w / cells[p].h - cells[q].w / cells[q].h);
  const items = ars.map((ar, i) => i).filter((i) => i !== hero).sort((p, q) => ars[p] - ars[q]);
  const out = new Array(cells.length);
  out[biggest] = hero;
  rest.forEach((c, k) => { out[c] = items[k]; });
  return out;
}

function gridCells(ars, hero, box, g) {
  const n = ars.length;
  const avgAr = Math.exp(ars.reduce((s, a) => s + Math.log(a), 0) / n);
  let best = null;
  for (let r = 1; r <= n; r++) {
    const base = Math.floor(n / r), extra = n % r;
    // rows with fewer items (bigger cells) first, so the hero sits up top
    const rows = Array.from({ length: r }, (_, i) => base + (i < r - extra ? 0 : 1));
    if (rows.some((k) => k === 0)) continue;
    const rh = (box.h - (r - 1) * g) / r;
    let loss = 0;
    for (const k of rows) { const cw = (box.w - (k - 1) * g) / k; loss += k * cropLoss(cw / rh, avgAr); }
    loss += 0.15 * Math.abs(Math.max(...rows) - Math.min(...rows));
    if (!best || loss < best.loss) best = { loss, rows };
  }
  const cells = [], r = best.rows.length, rh = (box.h - (r - 1) * g) / r;
  best.rows.forEach((k, ri) => {
    const cw = (box.w - (k - 1) * g) / k;
    for (let c = 0; c < k; c++) cells.push({ x: box.x + c * (cw + g), y: box.y + ri * (rh + g), w: cw, h: rh });
  });
  // keep reading order; hero takes the first cell of the roomiest row
  const idx = ars.map((_, i) => i).filter((i) => i !== hero);
  return cells.map((c, i) => ({ ...c, i: i === 0 ? hero : idx[i - 1] }));
}

function mosaicCells(ars, hero, box, g, rand, tries = 260) {
  const n = ars.length;
  if (n === 1) return [{ ...box, i: 0 }];
  const heroW = n >= 3 ? 2.6 : 1.35, minHero = n >= 3 ? 0.36 : 0.5;
  let best = null;
  for (let t = 0; t < tries; t++) {
    const slots = Array.from({ length: n }, (_, i) => ({ hero: i === 0, wt: i === 0 ? heroW : 1 }));
    // shuffle slot order so the hero lands in different places
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
    const leaves = [];
    const build = (list, rect) => {
      if (list.length === 1) { leaves.push({ ...rect, hero: list[0].hero }); return; }
      const k = 1 + Math.floor(rand() * (list.length - 1));
      const A = list.slice(0, k), B = list.slice(k), wa = A.reduce((s, x) => s + x.wt, 0), wb = B.reduce((s, x) => s + x.wt, 0), f = wa / (wa + wb);
      const horiz = rect.h > rect.w ? rand() < 0.78 : rand() < 0.22; // horizontal cut = stack vertically
      if (horiz) {
        const h1 = (rect.h - g) * f;
        build(A, { x: rect.x, y: rect.y, w: rect.w, h: h1 });
        build(B, { x: rect.x, y: rect.y + h1 + g, w: rect.w, h: rect.h - g - h1 });
      } else {
        const w1 = (rect.w - g) * f;
        build(A, { x: rect.x, y: rect.y, w: w1, h: rect.h });
        build(B, { x: rect.x + w1 + g, y: rect.y, w: rect.w - g - w1, h: rect.h });
      }
    };
    build(slots, { x: box.x, y: box.y, w: box.w, h: box.h });
    const heroLeaf = leaves.findIndex((l) => l.hero);
    // hero goes in the hero leaf; others rank-matched by aspect
    const others = leaves.map((_, i) => i).filter((i) => i !== heroLeaf).sort((p, q) => leaves[p].w / leaves[p].h - leaves[q].w / leaves[q].h);
    const items = ars.map((_, i) => i).filter((i) => i !== hero).sort((p, q) => ars[p] - ars[q]);
    const assign = new Array(n); assign[heroLeaf] = hero; others.forEach((c, k) => { assign[c] = items[k]; });
    let cost = 0;
    const total = box.w * box.h;
    leaves.forEach((l, i) => {
      const car = l.w / l.h;
      cost += cropLoss(car, ars[assign[i]]) * (i === heroLeaf ? 2 : 1);
      if (car > 2.4 || car < 0.42) cost += 2;
      if ((l.w * l.h) / total < 0.35 / n) cost += 1.5;
    });
    cost += 6 * Math.max(0, minHero - (leaves[heroLeaf].w * leaves[heroLeaf].h) / total);
    if (!best || cost < best.cost) best = { cost, cells: leaves.map((l, i) => ({ x: l.x, y: l.y, w: l.w, h: l.h, i: assign[i] })) };
  }
  return best.cells;
}

function framed(cells, rand, { tilt, shrink, pad, padBottom, color, tape = false, expand = 1 }) {
  return cells.map((c) => {
    const s = shrink * expand, fw = c.w * s, fh = c.h * s;
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const p = Math.min(fw, fh) * pad, pb = Math.min(fw, fh) * padBottom;
    const rot = ((rand() * 2 - 1) * tilt * Math.PI) / 180;
    const frame = { x: cx - fw / 2, y: cy - fh / 2, w: fw, h: fh, color };
    const photo = { x: frame.x + p, y: frame.y + p, w: fw - 2 * p, h: fh - p - pb };
    const out = { ...photo, i: c.i, rot, cx, cy, frame, shadow: true };
    if (tape) {
      const tw = Math.min(fw * 0.32, 150), th = tw * 0.28;
      out.tape = [{ x: cx - tw / 2 + (rand() - 0.5) * fw * 0.3, y: frame.y - th * 0.45, w: tw, h: th, rot: ((rand() * 2 - 1) * 8 * Math.PI) / 180 }];
    }
    return out;
  });
}

function filmstripCells(n, box, g) {
  const cols = n <= 3 ? 1 : n <= 8 ? 2 : 3, per = Math.ceil(n / cols);
  const sw = (box.w - (cols - 1) * g) / cols, hole = sw * 0.085, gap = Math.max(6, sw * 0.03);
  const cells = [], decor = [];
  for (let c = 0; c < cols; c++) {
    const k = Math.min(per, n - c * per);
    if (k <= 0) break;
    const x = box.x + c * (sw + g);
    decor.push({ type: "strip", x, y: box.y, w: sw, h: box.h, hole });
    const fh = (box.h - 2 * gap - (k - 1) * gap) / k;
    for (let j = 0; j < k; j++) cells.push({ x: x + hole + gap * 0.5, y: box.y + gap + j * (fh + gap), w: sw - 2 * hole - gap, h: fh, i: c * per + j, radius: 2 });
  }
  return { cells, decor };
}

/**
 * Lay out one slide. `ars` are the items' aspect ratios (w/h) in slide order, `hero` the index of
 * the hero. Options: style, W, H, gutter, margin, radius, caption (bool), seed.
 * Returns {cells, decor, caption}: cells hold {i, x, y, w, h, rot?, cx?, cy?, frame?, tape?, radius?}.
 */
function layoutSlide(ars, hero, o) {
  const W = o.W, H = o.H, g = o.gutter, rand = drng((o.seed || 0) * 7919 + ars.length * 31 + 1);
  const box = contentBox(W, H, o), n = ars.length;
  let cells, decor = [];
  if (!n) return { cells: [], decor, caption: box.cap };
  switch (o.style) {
    case "grid": cells = gridCells(ars, hero, box, g); break;
    case "polaroid": {
      const base = n === 1 ? [{ ...box, i: 0 }] : mosaicCells(ars.map(() => 0.88), hero, box, Math.max(g, W * 0.03), rand, 120);
      cells = framed(base, rand, { tilt: n === 1 ? 2.5 : 5, shrink: 0.94, pad: 0.06, padBottom: 0.2, color: "#fbfaf6" });
      break;
    }
    case "filmstrip": ({ cells, decor } = filmstripCells(n, box, Math.max(g, W * 0.02))); break;
    case "scrapbook": {
      const base = mosaicCells(ars, hero, box, Math.max(g, W * 0.025), rand, 160);
      cells = framed(base, rand, { tilt: n === 1 ? 2 : 6, shrink: 0.9, pad: 0.03, padBottom: 0.03, color: "#ffffff", tape: true, expand: n === 1 ? 1 : 1.08 });
      cells.sort((p, q) => (p.i === hero) - (q.i === hero)); // hero on top
      break;
    }
    default: cells = mosaicCells(ars, hero, box, g, rand);
  }
  return { cells, decor, caption: box.cap };
}

// ---------- background ----------
/** Background for a slide: "auto" pulls a soft color from the slide's photos (light or dark). */
function slideBackground(analyses, mode = "auto", dark = false) {
  const cols = [];
  for (const a of analyses) for (const p of (a && a.palette) || []) cols.push({ lab: p.lab, w: p.share });
  if (!cols.length) return dark ? "#141413" : "#f4f1ec";
  // the most colorful of the common colors, softened
  let best = cols[0], bs = -1;
  for (const c of cols) { const chroma = Math.hypot(c.lab[1], c.lab[2]), s = c.w * (8 + chroma); if (s > bs) { bs = s; best = c; } }
  const ch = Math.hypot(best.lab[1], best.lab[2]) || 1, k = Math.min(1, (dark ? 10 : 9) / ch);
  return hex(labToRgb(dark ? 13 : 94, best.lab[1] * k, best.lab[2] * k));
}


// ---------- video ----------
/** Where the subject sits in one frame (0..1): faces first, else the strongest saliency. */
function subjectCenter(a) {
  if (a.faces && a.faces.length) {
    let sx = 0, sy = 0, sw = 0;
    for (const f of a.faces) { const w = Math.max(1e-4, f.w * f.h); sx += (f.x + f.w / 2) * w; sy += (f.y + f.h * 0.6) * w; sw += w; }
    return { x: sx / sw, y: sy / sw };
  }
  const S = a.sal;
  let mx = 0;
  for (const v of S.d) mx = Math.max(mx, v);
  const thr = 0.55 * mx;
  let sx = 0, sy = 0, sw = 0;
  for (let y = 0; y < S.h; y++) for (let x = 0; x < S.w; x++) {
    const v = S.d[y * S.w + x];
    if (v >= thr) { const w = v - thr + 1e-3; sx += ((x + 0.5) / S.w) * w; sy += ((y + 0.5) / S.h) * w; sw += w; }
  }
  return sw ? { x: sx / sw, y: sy / sw } : { x: 0.5, y: 0.5 };
}

/** A tiny gray copy of a frame, for telling how much changed between two frames. */
function tinyGray(px, w, h, n = 24) {
  const b = boxDown(px, w, h, n), d = new Float32Array(b.w * b.h);
  for (let i = 0; i < d.length; i++) d[i] = 0.299 * b.d[i * 3] + 0.587 * b.d[i * 3 + 1] + 0.114 * b.d[i * 3 + 2];
  return { w: b.w, h: b.h, d };
}

/** How much two tiny frames differ, 0 (same) to 1. */
function frameChange(p, q) {
  if (!p || !q || p.d.length !== q.d.length) return 0;
  let s = 0;
  for (let i = 0; i < p.d.length; i++) s += Math.abs(p.d[i] - q.d[i]);
  return s / p.d.length / 255;
}

/**
 * Score sampled frames of one video, 0..1: faces, sharpness (within this video), moderate
 * motion (not frozen, not a whip pan) and exposure. samples: [{t, a, change}].
 */
function scoreVideoSamples(samples) {
  const sh = samples.map((s) => s.a.sharpness), lo = Math.min(...sh), hi = Math.max(...sh);
  return samples.map((s) => {
    const a = s.a, area = (a.faces || []).reduce((t, f) => t + f.w * f.h, 0);
    const face = (a.faces || []).length ? clampN(0.6 + area * 4, 0, 1) : 0;
    const sharp = hi - lo > 1e-6 ? (a.sharpness - lo) / (hi - lo) : 0.5;
    const g = Math.log(((s.change || 0) + 0.004) / 0.05), motion = Math.exp((-g * g) / 1.2);
    return 0.35 * face + 0.25 * sharp + 0.25 * motion + 0.15 * (a.exposure || 0) + 0.1 * (a.subject || 0);
  });
}

/**
 * The best stretch of a video: the `len` seconds whose sampled frames score highest.
 * Returns {start, len}; a video shorter than len is used whole.
 */
function bestStretch(samples, scores, duration, len) {
  len = Math.max(0.1, Math.min(len, duration));
  if (duration - len < 0.05 || !samples.length) return { start: 0, len };
  const span = duration / samples.length;
  const at = (s) => {
    let num = 0, den = 0;
    samples.forEach((p, i) => {
      const ov = Math.min(p.t + span / 2, s + len) - Math.max(p.t - span / 2, s);
      if (ov > 0) { num += ov * scores[i]; den += ov; }
    });
    return den ? num / den : 0;
  };
  const room = duration - len, steps = Math.max(1, Math.min(240, Math.ceil(room / 0.25)));
  let best = 0, bs = -Infinity;
  for (let k = 0; k <= steps; k++) {
    const s = (room * k) / steps, v = at(s);
    if (v > bs + 1e-9) { bs = v; best = s; }
  }
  return { start: Math.round(best * 1000) / 1000, len };
}

/**
 * The crop center over a clip: follows the subject, smoothed, and never faster than
 * `speed` of the frame per second so it moves gently. Returns [{t, x, y}] with t from 0.
 */
function subjectPath(samples, start, len, speed = DUMP.panSpeed) {
  const pts = samples.map((s) => ({ t: s.t, ...subjectCenter(s.a) })).sort((p, q) => p.t - q.t);
  const raw = (t) => {
    if (!pts.length) return { x: 0.5, y: 0.5 };
    if (t <= pts[0].t) return { x: pts[0].x, y: pts[0].y };
    for (let i = 1; i < pts.length; i++) if (t <= pts[i].t) {
      const p = pts[i - 1], q = pts[i], u = (t - p.t) / (q.t - p.t || 1);
      return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u };
    }
    const z = pts[pts.length - 1]; return { x: z.x, y: z.y };
  };
  const dt = 0.25, n = Math.max(1, Math.ceil(len / dt));
  let path = [];
  for (let k = 0; k <= n; k++) { const t = Math.min(len, k * dt); path.push({ t, ...raw(start + t) }); }
  // smooth both ways, then cap the speed
  const al = 0.35;
  for (let k = 1; k < path.length; k++) { path[k].x = path[k - 1].x + al * (path[k].x - path[k - 1].x); path[k].y = path[k - 1].y + al * (path[k].y - path[k - 1].y); }
  for (let k = path.length - 2; k >= 0; k--) { path[k].x = path[k + 1].x + al * (path[k].x - path[k + 1].x); path[k].y = path[k + 1].y + al * (path[k].y - path[k + 1].y); }
  for (let k = 1; k < path.length; k++) {
    const m = speed * (path[k].t - path[k - 1].t);
    path[k].x = clampN(path[k].x, path[k - 1].x - m, path[k - 1].x + m);
    path[k].y = clampN(path[k].y, path[k - 1].y - m, path[k - 1].y + m);
  }
  path = path.map((p) => ({ t: p.t, x: Math.round(p.x * 1e4) / 1e4, y: Math.round(p.y * 1e4) / 1e4 }));
  return path;
}

/** The crop center at time t (seconds from the clip's start). */
function pathAt(path, t) {
  if (!path || !path.length) return { x: 0.5, y: 0.5 };
  if (t <= path[0].t) return { x: path[0].x, y: path[0].y };
  for (let i = 1; i < path.length; i++) if (t <= path[i].t) {
    const p = path[i - 1], q = path[i], u = (t - p.t) / (q.t - p.t || 1);
    return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u };
  }
  const z = path[path.length - 1]; return { x: z.x, y: z.y };
}

/** Sample times for a video: about one a second, at most DUMP.videoSamples. */
function sampleTimes(duration, most = DUMP.videoSamples) {
  const n = clampN(Math.round(duration), 2, most), out = [];
  for (let k = 0; k < n; k++) out.push(Math.round(((k + 0.5) * duration * 1000) / n) / 1000);
  return out;
}

/** How long a slide's video plays: every clip on it trimmed to the shortest, at most 60 seconds. */
function slideClipLength(clips) {
  if (!clips.length) return 0;
  return Math.min(DUMP.maxVideoSeconds, ...clips.map((c) => c.len));
}

const DumpBuilder = {
  DUMP, STYLES, STYLE_NAMES, drng, rgbToLab, labToRgb, labDist, hex, exifTime, heicExifSpot, analyze, hamming, scoreItems,
  findMoments, orderItems, splitSizes, planSlides, slidesToKeep, slideTotal, defaultSlideCount, trimToFit, smartCrop, cropCenter,
  layoutSlide, slideBackground, subjectCenter, tinyGray, frameChange, scoreVideoSamples, bestStretch,
  subjectPath, pathAt, sampleTimes, slideClipLength,
};
if (typeof module !== "undefined") module.exports = DumpBuilder;
else self.DumpBuilder = DumpBuilder;
