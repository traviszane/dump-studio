// renderRGBA is written for speed. These tests hold it to the plain math it stands for: lookup(), then
// the vignette, then grain (run by tests/test_browser_core.py, or `node browser/tests/render.test.js`).
const assert = require("assert");
const C = require("../src/core.js");

const results = [];
function test(name, fn) { try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: String(e && e.stack || e) }); } }

const W = 97, H = 61;
/** Every kind of color, with the exact ends (0 and 255) and a see-through corner. */
function picture(seed = 1) {
  const r = C.rng(seed), px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < px.length; i++) px[i] = i % 4 === 3 ? 255 : Math.floor(r() * 256);
  px.set([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 0, 0, 255, 0]);
  return px;
}
/** A look that bends every channel and mixes them. */
function bent() {
  const lut = C.identityLut(33), at = (v) => Math.min(Math.max(v, 0), 1);
  for (let i = 0; i < lut.length; i += 3) {
    const [r, g, b] = [lut[i], lut[i + 1], lut[i + 2]];
    lut[i] = at(r ** 1.3 * 0.9 + 0.08 * g); lut[i + 1] = at(g ** 0.8 - 0.05 * Math.sin(5 * b)); lut[i + 2] = at(0.1 + 0.85 * b * (1 - 0.2 * r));
  }
  return lut;
}
const clamp01 = (v) => Math.min(Math.max(v, 0), 1);
function plain(px, look, strength, seed) {
  const s = C.clampStrength(strength), lut = C.blendLut(look.lut, s), n = C.lutSize(lut), o = [0, 0, 0], out = Uint8ClampedArray.from(px);
  const far = C.radiusMap(W, H), noise = look.grain ? C.grainField(W, H, look.grain, seed) : null;
  for (let i = 0; i < W * H; i++) {
    C.lookup(lut, n, px[i * 4] / 255, px[i * 4 + 1] / 255, px[i * 4 + 2] / 255, o);
    let f = 1;
    if (look.vignette) { const t = clamp01((far[i] - look.vignette.radius) / (1 - look.vignette.radius)); f = 1 - look.vignette.strength * s * t * t; }
    const c = o.map((v) => v * f), y = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    const d = noise ? noise[i] * look.grain.strength * s * (0.5 + 2 * y * (1 - y)) : 0;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = clamp01(c[k] + d) * 255;
  }
  return out;
}
/** Rounding can land one step apart now and then; anything more is a real difference. */
function same(a, b, what) {
  let worst = 0, off = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) off++; worst = Math.max(worst, d); }
  assert.ok(worst <= 1 && off <= a.length / 1000, `${what}: ${off} of ${a.length} values differ, by up to ${worst}`);
}

const grain = { strength: 0.05, size: 14 }, vignette = { strength: 0.35, radius: 0.3 };
const LOOKS = {
  "color only": { lut: bent() }, "with a vignette": { lut: bent(), vignette }, "with grain": { lut: bent(), grain },
  "with fine grain": { lut: bent(), grain: { strength: 0.08, size: 1 } }, "with both": { lut: bent(), vignette, grain },
};
for (const [name, look] of Object.entries(LOOKS)) test(`the fast renderer matches the plain math, ${name}`, () => {
  for (const s of [0.35, 1, 1.5]) for (const seed of [0, 9]) same(C.renderRGBA(picture(), W, H, look, s, seed), plain(picture(), look, s, seed), `strength ${s}, seed ${seed}`);
});

test("strength 0, or a look that changes nothing, leaves every pixel alone", () => {
  assert.deepStrictEqual(C.renderRGBA(picture(), W, H, LOOKS["with both"], 0), picture());
  for (const s of [0.5, 1, 1.5]) assert.deepStrictEqual(C.renderRGBA(picture(), W, H, { lut: C.identityLut(33) }, s), picture());
});

test("plain byte arrays come out like canvas pixels, and see-through stays see-through", () => {
  const a = C.renderRGBA(picture(), W, H, LOOKS["with both"], 1, 3), b = C.renderRGBA(Uint8Array.from(picture()), W, H, LOOKS["with both"], 1, 3);
  same(a, b, "byte array"); assert.strictEqual(a[15], 0); assert.strictEqual(a[3], 255);
});

test("kept grain gives the same picture every time, and each seed and size its own", () => {
  const look = LOOKS["with both"], draw = (seed, w = W, h = H) => C.renderRGBA(picture(), w, h, look, 1, seed).slice(0, 80).join();
  const first = draw(4);
  for (let i = 0; i < 12; i++) draw(i); // pushes the first one along
  assert.strictEqual(draw(4), first);
  assert.notStrictEqual(draw(5), first); assert.notStrictEqual(draw(4, H, W), first);
});

const bad = results.filter((r) => !r.ok);
console.log(JSON.stringify({ passed: results.length - bad.length, failed: bad }));
process.exit(bad.length ? 1 : 0);
