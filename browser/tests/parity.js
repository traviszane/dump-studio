// Fits a LUT with the browser code on samples written by tests/test_browser_core.py and
// writes it back, so the Python test can compare it with lut_fit.fit_lut.
const fs = require("fs");
const C = require("../src/core.js");
const dir = process.argv[2];
const f32 = (n) => { const b = fs.readFileSync(`${dir}/${n}`); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const lut = C.fitLut(f32("src.f32"), f32("dst.f32"), f32("w.f32"));
fs.writeFileSync(`${dir}/js_lut.f32`, Buffer.from(lut.buffer));
// .cube round trip and strength blend
const back = C.readCube(C.writeCube(lut)).lut;
let rt = 0; for (let i = 0; i < lut.length; i++) rt = Math.max(rt, Math.abs(back[i] - lut[i]));
const half = C.blendLut(lut, 0.5), id = C.identityLut(33);
let bl = 0; for (let i = 0; i < lut.length; i++) bl = Math.max(bl, Math.abs(half[i] - (id[i] + lut[i]) / 2));
process.stdout.write(JSON.stringify({ roundtrip: rt, blend: bl }));
