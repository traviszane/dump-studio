// Dump Builder core tests (run by tests/test_dump_core.py, or `node browser/tests/dump.test.js`).
const assert = require("assert");
const D = require("../src/dump.js");

const results = [];
function test(name, fn) { try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: String(e && e.stack || e) }); } }

const sum = (a) => a.reduce((x, y) => x + y, 0);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

test("67 items over 20 slides: sizes differ by at most 1", () => {
  const s = D.splitSizes(67, 20);
  assert.strictEqual(s.length, 20); assert.strictEqual(sum(s), 67);
  assert.ok(Math.max(...s) - Math.min(...s) <= 1, s.join(","));
  assert.strictEqual(s.filter((x) => x === 4).length, 7);
});

test("every N from 1 to 180 and S up to 20 is balanced", () => {
  for (let n = 1; n <= 180; n += 7) for (let S = 1; S <= 20; S += 3) {
    const s = D.splitSizes(n, S), want = Math.min(S, n);
    assert.strictEqual(s.length, want); assert.strictEqual(sum(s), n);
    assert.ok(Math.max(...s) - Math.min(...s) <= 1, `${n}/${S}: ${s}`);
  }
});

test("17 videos among 67 items never share a slide", () => {
  const r = D.drng(5), video = Array.from({ length: 67 }, () => false);
  let placed = 0; while (placed < 17) { const i = Math.floor(r() * 67); if (!video[i]) { video[i] = true; placed++; } }
  const items = video.map((v, i) => ({ id: "v" + i, time: i * 30000, video: v, name: "m" + i }));
  const slides = D.planSlides(items, 20);
  assert.strictEqual(slides.length, 20); assert.strictEqual(new Set(slides.flat()).size, 67);
  for (const s of slides) { const v = s.filter((id) => video[+id.slice(1)]).length; assert.ok(v <= 1, `slide with ${v} videos`); }
  const sizes = slides.map((s) => s.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
});

function momentItems(sizes, gapMin = 240) {
  const items = []; let t = Date.UTC(2026, 5, 1, 12), id = 0;
  for (const m of sizes) { for (let i = 0; i < m; i++) { items.push({ id: "p" + id++, time: t, name: `IMG_${id}.jpg`, a: null }); t += 20000; } t += gapMin * 60000; }
  return items;
}

test("moments stay together when sizes allow", () => {
  const items = momentItems([3, 3, 3, 3, 4, 4]);
  const { moment } = D.findMoments(items);
  assert.strictEqual(new Set(moment).size, 6);
  const slides = D.planSlides(items, 6);
  const byId = new Map(items.map((it, i) => [it.id, moment[i]]));
  for (const s of slides) assert.strictEqual(new Set(s.map((id) => byId.get(id))).size, 1);
});

test("a long moment is cut at its biggest gap", () => {
  const items = []; let t = 0;
  const gaps = [10, 10, 10, 50, 10, 10, 10];
  for (let i = 0; i < 8; i++) { items.push({ id: "x" + i, time: t * 1000, name: "a" + i }); t += gaps[i] || 10; }
  const s = D.planSlides(items, 2);
  assert.deepStrictEqual(s.map((x) => x.length), [4, 4]);
  assert.strictEqual(s[0][3], "x3");
});

test("near-duplicates are never split from each other", () => {
  const items = momentItems([2, 2, 2]);
  items.forEach((it, i) => { it.a = { dhash: i % 2 ? "ffffffffffffffff" : "fffffffffffffffe" }; it.time = i * 3600 * 1000 * 5; });
  const { moment } = D.findMoments(items);
  assert.strictEqual(moment[0], moment[1]);
});

test("locked slides and pinned items survive a reshuffle", () => {
  const items = momentItems([4, 4, 4, 4, 4]).map((it, i) => ({ ...it, score: i / 20 }));
  const first = D.planSlides(items, 5);
  const locked = [{ index: 2, ids: first[2] }];
  const pinId = first[4][1];
  for (let seed = 1; seed < 6; seed++) {
    const again = D.planSlides(items, 5, { lockedSlides: locked, pinned: { [pinId]: 4 }, seed, jitter: 3 });
    assert.deepStrictEqual(again[2], first[2]);
    assert.ok(again[4].includes(pinId));
    assert.strictEqual(sum(again.map((s) => s.length)), 20);
    assert.strictEqual(new Set(again.flat()).size, 20);
  }
});

test("adding photos keeps locked and hand-changed slides while the rest fits", () => {
  const slide = (k, n, more) => ({ ids: Array.from({ length: n }, (_, i) => `s${k}_${i}`), ...more });
  const some = [slide(0, 3), slide(1, 2, { edited: true }), slide(2, 3, { locked: true }), slide(3, 3)];
  let r = D.slidesToKeep(some, 11 + 5);
  assert.deepStrictEqual(r.keep.map((s) => s.index), [1, 2]); assert.strictEqual(r.room, 18 * 9);
  // 20 hand-changed slides: the smallest one gives way, never the locked one
  const full = Array.from({ length: 20 }, (_, k) => slide(k, k === 7 ? 1 : 3, k === 7 ? { locked: true } : k === 4 ? { ids: ["a", "b"], edited: true } : { edited: true }));
  r = D.slidesToKeep(full, full.reduce((a, s) => a + s.ids.length, 0) + 4);
  assert.strictEqual(r.keep.length, 19); assert.ok(r.keep.some((s) => s.index === 7)); assert.ok(!r.keep.some((s) => s.index === 4));
  // every slide locked: no room at all
  assert.strictEqual(D.slidesToKeep(full.map((s) => ({ ...s, locked: true })), 90).room, 0);
});

test("no slide is ever asked to hold more than 9, and there are never more than 20", () => {
  for (let kept = 0; kept <= 19; kept++) for (const per of [1, 3, 9]) for (const add of [1, 5, 40, 120]) for (const want of [0, 1, 12, 20]) {
    const old = Array.from({ length: kept }, (_, k) => ({ ids: Array.from({ length: per }, (_, i) => `k${k}_${i}`), edited: true }));
    const n = kept * per + add; if (n > 180) continue;
    const { keep, room } = D.slidesToKeep(old, n), held = keep.reduce((a, s) => a + s.ids.length, 0);
    assert.ok(n - held <= room, `kept ${kept}x${per} + ${add}`);
    const S = D.slideTotal(n, keep, want), ids = [...old.flatMap((s) => s.ids), ...Array.from({ length: add }, (_, i) => "new" + i)];
    const plan = D.planSlides(ids.map((id, i) => ({ id, time: i * 6e5, name: id, a: null })), S, { lockedSlides: keep });
    assert.ok(plan.length <= 20, `${plan.length} slides`); assert.strictEqual(new Set(plan.flat()).size, n);
    assert.ok(Math.max(...plan.map((s) => s.length)) <= 9, `kept ${kept}x${per} + ${add}, want ${want}: ${plan.map((s) => s.length)}`);
    for (const s of keep) assert.ok(plan.some((p) => p.join() === s.ids.join()), "a kept slide changed");
  }
});

test("color flow keeps moments whole and returns every item", () => {
  const items = momentItems([3, 3, 3, 3]).map((it, i) => ({ ...it, a: { meanLab: [[80, 0, 0], [20, 0, 0], [60, 40, 40], [30, -30, 0]][Math.floor(i / 3)], dhash: null } }));
  const out = D.orderItems(items, "color");
  assert.strictEqual(out.length, 12);
  for (let k = 0; k < 4; k++) { const L = out.slice(k * 3, k * 3 + 3).map((x) => x.a.meanLab[0]); assert.strictEqual(new Set(L).size, 1); }
});

test("trimToFit drops near-duplicates first", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ id: "t" + i, time: i, score: 0.5, a: { dhash: i === 5 ? "0000000000000001" : i === 4 ? "0000000000000000" : ["0f0f0f0f0f0f0f0f", "ff00ff00ff00ff00", "123456789abcdef0", "fedcba9876543210", "x", "y", "a5a5a5a5a5a5a5a5", "5a5a5a5a5a5a5a5a", "0000ffff0000ffff", "ffff0000ffff0000"][i] } }));
  const keep = D.trimToFit(items, 9);
  assert.strictEqual(keep.length, 9); assert.ok(!keep.includes("t5"));
});

// a fake analysis with a saliency blob and optional face
function fakeA(w, h, blob, faces = []) {
  const gw = w >= h ? 32 : Math.round((32 * w) / h), gh = w >= h ? Math.round((32 * h) / w) : 32, d = [];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) d.push(Math.exp(-(((x + 0.5) / gw - blob.x) ** 2 + ((y + 0.5) / gh - blob.y) ** 2) / 0.005));
  return { w, h, faces, sal: { w: gw, h: gh, d } };
}

test("smart crop keeps an off-center face fully inside", () => {
  const face = { x: 0.8, y: 0.3, w: 0.12, h: 0.16 };
  const c = D.smartCrop(fakeA(4032, 3024, { x: 0.2, y: 0.5 }, [face]), 4 / 5);
  assert.ok(c.x <= face.x && c.x + c.w >= face.x + face.w, JSON.stringify(c));
  assert.ok(Math.abs(c.w / c.h * 4032 / 3024 - 0.8) < 1e-6);
});

test("smart crop follows the subject when there is no face", () => {
  const c = D.smartCrop(fakeA(4032, 3024, { x: 0.85, y: 0.5 }), 1);
  assert.ok(c.x + c.w / 2 > 0.6, JSON.stringify(c));
  const f = D.smartCrop(fakeA(4032, 3024, { x: 0.85, y: 0.5 }), 1, { x: 0.1, y: 0.5 });
  assert.strictEqual(f.x, 0);
});

const inside = (c, W, H) => c.x >= -0.5 && c.y >= -0.5 && c.x + c.w <= W + 0.5 && c.y + c.h <= H + 0.5;
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

test("every layout places every item once, inside the slide", () => {
  const r = D.drng(9);
  for (const style of D.STYLES) for (let n = 1; n <= 9; n++) for (const caption of [false, true]) {
    const ars = Array.from({ length: n }, () => [4 / 3, 3 / 4, 1, 16 / 9, 9 / 16][Math.floor(r() * 5)]);
    const L = D.layoutSlide(ars, Math.floor(r() * n), { style, W: 1080, H: 1350, gutter: 12, margin: 36, caption, seed: n });
    assert.strictEqual(L.cells.length, n, style + n);
    assert.deepStrictEqual([...L.cells.map((c) => c.i)].sort((a, b) => a - b), ars.map((_, i) => i));
    for (const c of L.cells) { assert.ok(c.w > 20 && c.h > 20, `${style} ${n} tiny cell`); assert.ok(inside(c.frame || c, 1080 * 1.06, 1350 * 1.06), `${style} ${n} outside`); }
    if (style === "grid" || style === "mosaic") {
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(overlap(L.cells[i], L.cells[j]) < 1, `${style} ${n} overlap`);
      for (const c of L.cells) assert.ok(inside(c, 1080, 1350));
    }
  }
});

test("mosaic gives the hero the biggest cell", () => {
  for (let n = 3; n <= 9; n++) {
    const ars = Array.from({ length: n }, (_, i) => (i % 2 ? 4 / 3 : 3 / 4));
    const L = D.layoutSlide(ars, 1, { style: "mosaic", W: 1080, H: 1350, gutter: 10, margin: 20, seed: 3 });
    const area = (c) => c.w * c.h, hero = L.cells.find((c) => c.i === 1);
    assert.ok(L.cells.every((c) => area(c) <= area(hero) + 1), "n=" + n);
  }
});

/** Minimal little-endian TIFF: IFD0 with ExifIFD pointer -> DateTimeOriginal, and the UTC offset if given. */
function tiff(date, zone) {
  const b = []; const w16 = (v) => b.push(v & 255, v >> 8); const w32 = (v) => b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24);
  const n = zone ? 2 : 1, data = 26 + 2 + 12 * n + 4;
  b.push(0x49, 0x49); w16(42); w32(8);
  w16(1); w16(0x8769); w16(4); w32(1); w32(26); w32(0);
  w16(n); w16(0x9003); w16(2); w32(20); w32(data);
  if (zone) { w16(0x9011); w16(2); w32(7); w32(data + 20); }
  w32(0);
  for (const ch of date + "\0" + (zone ? zone + "\0" : "")) b.push(ch.charCodeAt(0));
  return b;
}

test("a photo from another time zone sorts by the real moment and keeps its own date", () => {
  const t = D.exifTime(new Uint8Array([...ascii("junk"), 0, ...ascii("Exif"), 0, 0, ...tiff("2026:12:20 08:15:00", "+09:00")]).buffer);
  assert.strictEqual(t.time, Date.UTC(2026, 11, 19, 23, 15)); // the same moment a video's UTC clock would say
  assert.strictEqual(new Date(t.wall).getUTCDate(), 20); // the day it was where you were
  assert.strictEqual(D.exifTime(new Uint8Array([...ascii("Exif"), 0, 0, ...tiff("2026:07:04 18:30:05", "-05:30")]).buffer).time, Date.UTC(2026, 6, 5, 0, 0, 5));
  assert.strictEqual(D.exifTime(new Uint8Array([...ascii("eXIf"), ...tiff("2026:07:04 18:30:05")]).buffer).wall, Date.UTC(2026, 6, 4, 18, 30, 5)); // a PNG screenshot
});

test("EXIF is found in a HEIC file, wherever its index says", () => {
  const u16 = (v) => [v >> 8, v & 255], u32 = (v) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
  const box = (type, ...parts) => { const p = parts.flat(); return [...u32(p.length + 8), ...ascii(type), ...p]; };
  const infe = (id, kind) => box("infe", [2, 0, 0, 0], u16(id), u16(0), ascii(kind), [0]);
  const exif = [...u32(6), ...ascii("Exif"), 0, 0, ...tiff("2026:12:19 15:04:05", "+00:00")];
  for (const ver of [0, 1, 2]) {
    const make = (at) => {
      const id = (v) => (ver < 2 ? u16(v) : u32(v)), spot = (n, a, len) => [...id(n), ...(ver ? u16(0) : []), ...u16(0), ...u16(1), ...u32(a), ...u32(len)];
      return [...box("ftyp", ascii("heic"), u32(0), ascii("mif1heic")), ...box("meta", [0, 0, 0, 0], box("hdlr", [0, 0, 0, 0]),
        box("iinf", [0, 0, 0, 0], u16(2), infe(1, "hvc1"), infe(49, "Exif")), box("iloc", [ver, 0, 0, 0], [0x44, 0x00], id(2), spot(1, 9000, 10), spot(49, at, exif.length)))];
    };
    const head = make(0).length, file = [...make(head + 5000), ...new Array(5000).fill(7), ...exif, ...new Array(300).fill(9)];
    const spot = D.heicExifSpot(new Uint8Array(file).buffer);
    assert.deepStrictEqual(spot, { at: head + 5000, len: exif.length }, "version " + ver);
    const part = new Uint8Array(file.slice(spot.at, spot.at + spot.len)).buffer;
    assert.strictEqual(D.exifTime(part, 4 + new DataView(part).getUint32(0)).time, Date.UTC(2026, 11, 19, 15, 4, 5));
    assert.strictEqual(D.heicExifSpot(new Uint8Array(file.slice(0, head - 6)).buffer), null); // cut short
  }
  assert.strictEqual(D.heicExifSpot(new Uint8Array(40).buffer), null);
});

test("EXIF capture date is read from a JPEG", () => {
  const b = tiff("2026:07:04 18:30:05");
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...b];
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1, 0xff, 0xd9]);
  const t = D.exifTime(jpg.buffer);
  assert.strictEqual(t.time, new Date(2026, 6, 4, 18, 30, 5).getTime()); // no offset written: this computer's time zone
  assert.strictEqual(D.exifTime(new Uint8Array([1, 2, 3]).buffer), null);
});

test("analysis finds a bright subject and fills every field", () => {
  const w = 320, h = 240, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const q = (y * w + x) * 4, inBlob = (x - 250) ** 2 + (y - 120) ** 2 < 30 ** 2;
    px[q] = inBlob ? 240 : 40 + (x % 7); px[q + 1] = inBlob ? 60 : 70; px[q + 2] = inBlob ? 40 : 90; px[q + 3] = 255;
  }
  const a = D.analyze(px, w, h);
  assert.strictEqual(a.dhash.length, 16);
  assert.ok(a.palette.length >= 2 && a.sharpness > 0 && a.subject > 0);
  const c = D.smartCrop(a, 0.6);
  assert.ok(c.x + c.w > 250 / 320 && c.x < 250 / 320, JSON.stringify(c));
  assert.ok(/^#[0-9a-f]{6}$/.test(D.slideBackground([a])));
});

test("default slide count", () => {
  assert.strictEqual(D.defaultSlideCount(67), 20);
  assert.strictEqual(D.defaultSlideCount(12), 4);
  assert.strictEqual(D.defaultSlideCount(1), 1);
});


// ---------- video ----------
const flatA = (over = {}) => ({ w: 1920, h: 1080, sharpness: 3, exposure: 0.8, subject: 0.3, faces: [], sal: { w: 8, h: 8, d: Array(64).fill(0.1) }, ...over });
function salAt(x, y) { const d = Array(64).fill(0.05); d[y * 8 + x] = 1; return { w: 8, h: 8, d }; }

test("best stretch picks the clip's strongest part; a short video is used whole", () => {
  const samples = D.sampleTimes(20).map((t) => ({ t }));
  const scores = samples.map((s) => (s.t > 12 && s.t < 18 ? 1 : 0.1));
  const b = D.bestStretch(samples, scores, 20, 5);
  assert.ok(b.start >= 12 && b.start + b.len <= 18.6, JSON.stringify(b));
  assert.deepStrictEqual(D.bestStretch(samples.slice(0, 4), [1, 1, 1, 1], 3.2, 10), { start: 0, len: 3.2 });
});

test("frame scores favour faces, sharpness and moderate motion", () => {
  const base = { t: 0, a: flatA(), change: 0.05 };
  const s = D.scoreVideoSamples([
    base,
    { t: 1, a: flatA({ faces: [{ x: 0.4, y: 0.3, w: 0.2, h: 0.25 }] }), change: 0.05 },
    { t: 2, a: flatA(), change: 0 },
    { t: 3, a: flatA(), change: 0.6 },
    { t: 4, a: flatA({ sharpness: 1 }), change: 0.05 },
  ]);
  assert.ok(s[1] > s[0] && s[0] > s[2] && s[0] > s[3] && s[0] > s[4], s.join(","));
});

test("the crop follows the subject smoothly and never faster than the limit", () => {
  const samples = [0, 1, 2, 3, 4, 5, 6, 7].map((t) => ({ t, a: flatA({ sal: salAt(t < 4 ? 1 : 6, 4) }) }));
  const path = D.subjectPath(samples, 0, 8, 0.12);
  for (let k = 1; k < path.length; k++) {
    const dt = path[k].t - path[k - 1].t;
    assert.ok(Math.abs(path[k].x - path[k - 1].x) <= 0.12 * dt + 1e-3, `step ${k}`);
  }
  assert.ok(path[0].x < 0.3 && path[path.length - 1].x > 0.55, `${path[0].x} -> ${path[path.length - 1].x}`);
  const mid = D.pathAt(path, 4.1);
  assert.ok(mid.x > path[0].x && mid.x < path[path.length - 1].x);
  const face = D.subjectCenter(flatA({ faces: [{ x: 0.7, y: 0.1, w: 0.2, h: 0.2 }] }));
  assert.ok(Math.abs(face.x - 0.8) < 1e-6 && Math.abs(face.y - 0.22) < 1e-6);
});

test("a slide's clips share the shortest length, at most 60 seconds", () => {
  assert.strictEqual(D.slideClipLength([{ len: 8 }, { len: 5.5 }]), 5.5);
  assert.strictEqual(D.slideClipLength([{ len: 90 }]), 60);
  assert.strictEqual(D.slideClipLength([]), 0);
  const g1 = D.tinyGray(new Uint8ClampedArray(32 * 32 * 4).fill(0), 32, 32), g2 = D.tinyGray(new Uint8ClampedArray(32 * 32 * 4).fill(255), 32, 32);
  assert.ok(Math.abs(D.frameChange(g1, g2) - 1) < 1e-6 && D.frameChange(g1, g1) === 0);
});

const failed = results.filter((r) => !r.ok);
process.stdout.write(JSON.stringify({ passed: results.length - failed.length, failed }, null, 1) + "\n");
process.exitCode = failed.length ? 1 : 0;
