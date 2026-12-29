// Web Worker: fits looks and renders photos off the main thread. core.js and align.js are prepended at build.
const C = self.DumpCore;
const img = (o) => ({ w: o.w, h: o.h, d: new Float32Array(o.buf) });
const luts = new Map(); // color tables, sent once each

self.onmessage = (ev) => {
  const m = ev.data;
  try {
    if (m.type === "fit") {
      const pairs = m.pairs.map((p) => ({
        orig: img(p.orig),
        edit: img(p.edit),
        mask: p.mask && new Uint8Array(p.mask),
        full: p.full && { orig: img(p.full.orig), edit: img(p.full.edit), fullWidth: p.full.fullWidth, fullHeight: p.full.fullHeight, x0: p.full.x0, y0: p.full.y0 },
      }));
      const r = C.fitPairs(pairs, { onStep: (text, frac) => self.postMessage({ id: m.id, type: "progress", text, frac }) });
      self.postMessage({ id: m.id, type: "done", result: r }, [r.lut.buffer]);
    } else if (m.type === "align") {
      self.postMessage({ id: m.id, type: "done", result: self.DumpAlign.align(img(m.orig), img(m.edit)) });
    } else if (m.type === "pairUp") {
      self.postMessage({ id: m.id, type: "done", result: self.DumpAlign.pairUp(m.images.map(img)) });
    } else if (m.type === "render") {
      const px = new Uint8ClampedArray(m.buf);
      if (m.lut) luts.set(m.lutKey, m.lut);
      C.renderRGBA(px, m.w, m.h, { lut: luts.get(m.lutKey), vignette: m.vignette, grain: m.grain }, m.strength, m.seed || 0);
      self.postMessage({ id: m.id, type: "done", buf: px.buffer }, [px.buffer]);
    }
  } catch (e) {
    self.postMessage({ id: m.id, type: "error", message: String((e && e.message) || e) });
  }
};
