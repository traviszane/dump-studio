// MP4 writer tests: encode frames with ffmpeg's x264, write them with muxMp4, and check that
// ffmpeg reads the file back frame for frame. Prints JSON; skips the ffmpeg parts without ffmpeg.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const M = require("../src/mp4.js");

const results = [];
async function test(name, fn) { try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: String((e && e.stack) || e) }); } }
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout?.includes("libx264");

function frame(w, h, k) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, inSq = Math.abs(x - (40 + k * 4)) < 24 && Math.abs(y - h / 2) < 24;
    px[i] = inSq ? 240 : (x * 255) / w; px[i + 1] = inSq ? 60 : (y * 255) / h; px[i + 2] = inSq ? 40 : 128; px[i + 3] = 255;
  }
  return px;
}

function splitAnnexB(buf) {
  const nals = [];
  let i = 0, start = -1;
  while (i + 3 <= buf.length) {
    const sc3 = buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1;
    if (sc3) { if (start >= 0) nals.push(buf.subarray(start, i)); start = i + 3; i += 3; continue; }
    i++;
  }
  if (start >= 0) nals.push(buf.subarray(start));
  return nals.map((n) => { let e = n.length; while (e > 0 && n[e - 1] === 0) e--; return n.subarray(0, e); });
}

(async () => {
  await test("RGB to I420 uses BT.709 limited range", () => {
    const px = new Uint8ClampedArray(4 * 4);
    const set = (r, g, b) => { for (let i = 0; i < 4; i++) { px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255; } return M.rgbaToI420(px, 2, 2); };
    let o = set(255, 255, 255); assert.deepStrictEqual([o[0], o[4], o[5]], [235, 128, 128]);
    o = set(0, 0, 0); assert.deepStrictEqual([o[0], o[4], o[5]], [16, 128, 128]);
    o = set(255, 0, 0); assert.ok(Math.abs(o[0] - 63) <= 1 && Math.abs(o[4] - 102) <= 1 && Math.abs(o[5] - 240) <= 1, [...o].join(","));
    o = set(0, 0, 255); assert.ok(Math.abs(o[0] - 32) <= 1 && Math.abs(o[4] - 240) <= 1 && Math.abs(o[5] - 118) <= 1, [...o].join(","));
  });

  if (!hasFfmpeg) { results.push({ name: "ffmpeg checks skipped (no ffmpeg with x264)", ok: true }); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mp4t-"));

  await test("H.264 frames written by muxMp4 play back frame for frame", () => {
    const w = 320, h = 240, N = 64, yuv = [];
    for (let k = 0; k < N; k++) yuv.push(Buffer.from(M.rgbaToI420(frame(w, h, k), w, h)));
    const enc = spawnSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${w}x${h}`, "-r", "30", "-i", "-",
      "-c:v", "libx264", "-bf", "0", "-g", "30", "-x264-params", "aud=1", "-crf", "16", "-f", "h264", "-"], { input: Buffer.concat(yuv), maxBuffer: 1 << 28 });
    assert.strictEqual(enc.status, 0, String(enc.stderr));
    const nals = splitAnnexB(new Uint8Array(enc.stdout));
    let sps = null, pps = null;
    const samples = [];
    let cur = null;
    for (const n of nals) {
      const t = n[0] & 31;
      if (t === 9) { cur = { nals: [], key: false }; samples.push(cur); continue; }
      if (t === 7) { sps = sps || n; continue; }
      if (t === 8) { pps = pps || n; continue; }
      if (!cur) { cur = { nals: [], key: false }; samples.push(cur); }
      if (t === 5) cur.key = true;
      cur.nals.push(n);
    }
    const avcC = Uint8Array.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps]);
    const mux = samples.filter((s) => s.nals.length).map((s) => {
      const len = s.nals.reduce((a, n) => a + 4 + n.length, 0), d = new Uint8Array(len), dv = new DataView(d.buffer);
      let o = 0;
      for (const n of s.nals) { dv.setUint32(o, n.length); d.set(n, o + 4); o += 4 + n.length; }
      return { data: d, duration: 1000, key: s.key };
    });
    assert.strictEqual(mux.length, N);
    const file = path.join(dir, "out.mp4");
    fs.writeFileSync(file, M.muxMp4({ width: w, height: h, timescale: 30000, avcC, samples: mux }));
    const probe = spawnSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=codec_name,width,height,nb_read_frames,r_frame_rate,color_primaries:format=duration", "-of", "json", file], { encoding: "utf8" });
    assert.strictEqual(probe.status, 0, probe.stderr);
    const j = JSON.parse(probe.stdout), st = j.streams[0];
    assert.strictEqual(st.codec_name, "h264"); assert.strictEqual(st.width, w); assert.strictEqual(+st.nb_read_frames, N);
    assert.strictEqual(st.r_frame_rate, "30/1"); assert.ok(Math.abs(+j.format.duration - N / 30) < 0.05, j.format.duration);
    const dec = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { maxBuffer: 1 << 28 });
    assert.strictEqual(dec.status, 0, String(dec.stderr));
    assert.strictEqual(dec.stdout.length, Buffer.concat(yuv).length);
    const a = Buffer.concat(yuv), b = dec.stdout;
    let err = 0; for (let i = 0; i < a.length; i += 7) err += Math.abs(a[i] - b[i]);
    assert.ok(err / (a.length / 7) < 2.5, "mean error " + err / (a.length / 7));
    const strict = spawnSync("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"], { encoding: "utf8" });
    assert.strictEqual(strict.stderr.trim(), "");
  });

  await test("an AAC track plays next to the video, with the right length and pitch", () => {
    const w = 64, h = 64, rate = 48000, secs = 2;
    const v = path.join(dir, "v.h264"), a = path.join(dir, "a.aac");
    let r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=s=${w}x${h}:r=30:d=${secs}`, "-pix_fmt", "yuv420p", "-c:v", "libx264", "-bf", "0", "-x264-params", "aud=1:slices=1", v]);
    assert.strictEqual(r.status, 0, String(r.stderr));
    r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=f=1000:r=${rate}:d=${secs}`, "-ac", "2", "-c:a", "aac", "-f", "adts", a]);
    assert.strictEqual(r.status, 0, String(r.stderr));
    let sps, pps; const samples = [];
    for (const n of splitAnnexB(new Uint8Array(fs.readFileSync(v)))) {
      const t = n[0] & 31;
      if (t === 7) sps = n; else if (t === 8) pps = n;
      else if (t === 1 || t === 5) { const d = new Uint8Array(4 + n.length); new DataView(d.buffer).setUint32(0, n.length); d.set(n, 4); samples.push({ data: d, duration: 1000, key: t === 5 }); }
    }
    const avcC = Uint8Array.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps]);
    const adts = new Uint8Array(fs.readFileSync(a)), sound = [];
    for (let o = 0; o + 7 < adts.length;) { const len = ((adts[o + 3] & 3) << 11) | (adts[o + 4] << 3) | (adts[o + 5] >> 5); sound.push({ data: adts.slice(o + 7, o + len), duration: 1024 }); o += len; }
    const file = path.join(dir, "sound.mp4");
    fs.writeFileSync(file, M.muxMp4({ width: w, height: h, timescale: 30000, avcC, samples, audio: { sampleRate: rate, channels: 2, config: Uint8Array.of(0x11, 0x90), skip: 1024, samples: sound } }));
    const j = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams", "-of", "json", file], { encoding: "utf8" }).stdout).streams;
    assert.deepStrictEqual(j.map((s) => s.codec_name), ["h264", "aac"]);
    assert.strictEqual(+j[0].nb_read_frames, samples.length); assert.strictEqual(+j[1].sample_rate, rate); assert.strictEqual(j[1].channels, 2);
    assert.ok(Math.abs(+j[1].duration - secs) < 0.06, j[1].duration);
    const dec = spawnSync("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-map", "0:a", "-ac", "1", "-f", "f32le", "-"], { maxBuffer: 1 << 26 });
    assert.strictEqual(String(dec.stderr), "");
    const pcm = new Float32Array(dec.stdout.buffer.slice(dec.stdout.byteOffset, dec.stdout.byteOffset + (dec.stdout.length & ~3)));
    const on = pcm.findIndex((x) => Math.abs(x) > 0.01);
    assert.ok(on >= 0 && on < 200, "the sound starts at sample " + on);
    let cross = 0; for (let i = rate / 2 + 1; i < rate * 1.5; i++) if (pcm[i - 1] < 0 && pcm[i] >= 0) cross++;
    assert.ok(Math.abs(cross - 1000) <= 2, "cycles in a second: " + cross);
  });

  await test("capture time comes from the movie header", async () => {
    const file = path.join(dir, "dated.mov");
    const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=0.2", "-c:v", "libx264", "-metadata", "creation_time=2025-03-19T18:30:00Z", "-y", file]);
    assert.strictEqual(r.status, 0, String(r.stderr));
    const buf = fs.readFileSync(file);
    const t = await M.movieTime(async (o, n) => new Uint8Array(buf.subarray(o, o + n)), buf.length);
    assert.strictEqual(t, Date.UTC(2025, 2, 19, 18, 30, 0));
    const none = await M.movieTime(async (o, n) => new Uint8Array(Buffer.alloc(16).subarray(0, n)), 16);
    assert.strictEqual(none, null);
  });
  fs.rmSync(dir, { recursive: true, force: true });
})().then(() => {
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }, null, 1));
  process.exitCode = failed.length ? 1 : 0;
});
