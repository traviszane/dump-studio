// Runs the browser's alignment and look fit on one pair written by tests/test_browser_align.py.
// Prints {M, method, inliers, deltaE, vignette, other} (other: inliers against an unrelated photo).
const fs = require("fs");
const C = require("../src/core.js"), A = require("../src/align.js");
const dir = process.argv[2], meta = JSON.parse(fs.readFileSync(`${dir}/meta.json`));
const read = (n) => { const b = fs.readFileSync(`${dir}/${n}.f32`); return { w: meta[n][0], h: meta[n][1], d: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)) }; };
const gray = (im) => ({ w: im.w, h: im.h, d: C.luminance(im) });
const orig = read("orig"), edit = read("edit"), t0 = Date.now();
const r = A.align(gray(orig), gray(edit)), ms = Date.now() - t0;
const other = meta.other ? A.align(gray(read("other")), gray(edit)) : null;
if (!r) { console.log(JSON.stringify({ M: null, other })); process.exit(0); }
const I = A.invert(r.M), warped = { w: edit.w, h: edit.h, d: new Float32Array(edit.d.length) };
const planes = [0, 1, 2].map((c) => ({ w: orig.w, h: orig.h, d: orig.d.filter((_, i) => i % 3 === c) }));
for (let y = 0, k = 0; y < edit.h; y++) for (let x = 0; x < edit.w; x++) for (let c = 0; c < 3; c++, k++)
  warped.d[k] = A.at(planes[c], I[0] * (x + 0.5) + I[1] * (y + 0.5) + I[2] - 0.5, I[3] * (x + 0.5) + I[4] * (y + 0.5) + I[5] - 0.5);
const mask = A.coverage(r.M, orig.w, orig.h, edit.w, edit.h);
const fit = C.fitPairs([{ orig: warped, edit, mask }]);
console.log(JSON.stringify({ ...r, ms, covered: mask.reduce((a, b) => a + b, 0) / mask.length, deltaE: fit.deltaE, vignette: fit.vignette, other }));
