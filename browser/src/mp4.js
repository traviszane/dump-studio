// MP4 helpers for video slides: RGBA -> I420 (BT.709), a small H.264 MP4 writer for what
// WebCodecs' VideoEncoder makes, and reading a video's capture time. No DOM, so Node tests run it.

/** RGBA pixels -> I420 (Y, then U, then V), BT.709 limited range. w and h must be even. */
function rgbaToI420(rgba, w, h, out) {
  const ySize = w * h, cSize = (w >> 1) * (h >> 1);
  out = out || new Uint8Array(ySize + 2 * cSize);
  for (let i = 0, p = 0; i < ySize; i++, p += 4) out[i] = (47 * rgba[p] + 157 * rgba[p + 1] + 16 * rgba[p + 2] + 4096 + 128) >> 8;
  const cw = w >> 1, uo = ySize, vo = ySize + cSize;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const a = (y * w + x) * 4, b = a + 4, c = a + w * 4, d = c + 4;
      const r = rgba[a] + rgba[b] + rgba[c] + rgba[d], g = rgba[a + 1] + rgba[b + 1] + rgba[c + 1] + rgba[d + 1], bl = rgba[a + 2] + rgba[b + 2] + rgba[c + 2] + rgba[d + 2];
      const k = (y >> 1) * cw + (x >> 1);
      out[uo + k] = Math.max(0, Math.min(255, (-26 * r - 86 * g + 112 * bl + 4 * (32768 + 128)) >> 10));
      out[vo + k] = Math.max(0, Math.min(255, (112 * r - 102 * g - 10 * bl + 4 * (32768 + 128)) >> 10));
    }
  }
  return out;
}

// ---------- writing ----------
function box(type, ...parts) {
  let n = 8;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n), dv = new DataView(out.buffer);
  dv.setUint32(0, n);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let o = 8;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function bytes(spec) {
  // spec: [[bits, value], ...] with bits 8, 16, 32 or a Uint8Array / string
  let n = 0;
  for (const [b, v] of spec) n += b === "raw" ? v.length : b / 8;
  const out = new Uint8Array(n), dv = new DataView(out.buffer);
  let o = 0;
  for (const [b, v] of spec) {
    if (b === "raw") { out.set(v, o); o += v.length; }
    else if (b === 8) { dv.setUint8(o, v); o += 1; }
    else if (b === 16) { dv.setUint16(o, v); o += 2; }
    else { dv.setUint32(o, v >>> 0); o += 4; }
  }
  return out;
}
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const full = (type, version, flags, ...parts) => box(type, bytes([[8, version], [8, flags >> 16], [16, flags & 0xffff]]), ...parts);
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map((v) => [32, v]);

/**
 * Write an MP4 from H.264 samples (length-prefixed NAL units, as VideoEncoder makes with
 * avc: {format: "avc"}). avcC is the decoder description. Every sample is one frame in decode
 * order; duration (and offset, display time minus decode time, if frames were reordered) is in
 * `timescale` units. Tagged BT.709 so players show the colors as drawn.
 * audio (optional): AAC as {sampleRate, channels, config, skip, samples: [{data, duration}]}, with
 * config the AudioSpecificConfig, durations in audio frames, and skip the silent frames an AAC
 * encoder adds at the start (an edit list drops them, so sound and picture line up).
 */
function muxMp4({ width, height, timescale = 30000, avcC, samples, audio = null }) {
  const n = samples.length, total = samples.reduce((s, x) => s + x.duration, 0);
  const movieDur = Math.round((total * 1000) / timescale);
  const mvhd = full("mvhd", 0, 0, bytes([[32, 0], [32, 0], [32, 1000], [32, movieDur], [32, 0x00010000], [16, 0x0100], [16, 0], [32, 0], [32, 0], ...MATRIX, [32, 0], [32, 0], [32, 0], [32, 0], [32, 0], [32, 0], [32, audio ? 3 : 2]]));
  const tkhd = full("tkhd", 0, 3, bytes([[32, 0], [32, 0], [32, 1], [32, 0], [32, movieDur], [32, 0], [32, 0], [16, 0], [16, 0], [16, 0], [16, 0], ...MATRIX, [32, width * 65536], [32, height * 65536]]));
  const mdhd = full("mdhd", 0, 0, bytes([[32, 0], [32, 0], [32, timescale], [32, total], [16, 0x55c4], [16, 0]]));
  const hdlr = full("hdlr", 0, 0, bytes([[32, 0], ["raw", ascii("vide")], [32, 0], [32, 0], [32, 0], ["raw", ascii("VideoHandler\0")]]));
  const vmhd = full("vmhd", 0, 1, bytes([[16, 0], [16, 0], [16, 0], [16, 0]]));
  const dinf = box("dinf", full("dref", 0, 0, bytes([[32, 1]]), full("url ", 0, 1)));
  const colr = box("colr", ascii("nclx"), bytes([[16, 1], [16, 1], [16, 1], [8, 0]]));
  const pasp = box("pasp", bytes([[32, 1], [32, 1]]));
  const avc1 = box("avc1", bytes([[32, 0], [16, 0], [16, 1], [16, 0], [16, 0], [32, 0], [32, 0], [32, 0], [16, width], [16, height], [32, 0x00480000], [32, 0x00480000], [32, 0], [16, 1], ["raw", new Uint8Array(32)], [16, 0x18], [16, 0xffff]]), box("avcC", avcC), colr, pasp);
  const stsd = full("stsd", 0, 0, bytes([[32, 1]]), avc1);
  const runs = [];
  for (const s of samples) { const r = runs[runs.length - 1]; if (r && r[1] === s.duration) r[0]++; else runs.push([1, s.duration]); }
  const stts = full("stts", 0, 0, bytes([[32, runs.length], ...runs.flatMap(([c, d]) => [[32, c], [32, d]])]));
  const offs = samples.map((x) => Math.max(0, Math.round(x.offset || 0)));
  let ctts = null;
  if (offs.some((o) => o)) {
    const cr = [];
    for (const o of offs) { const r = cr[cr.length - 1]; if (r && r[1] === o) r[0]++; else cr.push([1, o]); }
    ctts = full("ctts", 0, 0, bytes([[32, cr.length], ...cr.flatMap(([c, o]) => [[32, c], [32, o]])]));
  }
  const keys = [];
  samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
  const stss = keys.length === n ? null : full("stss", 0, 0, bytes([[32, keys.length], ...keys.map((k) => [32, k])]));
  const stsc = full("stsc", 0, 0, bytes([[32, 1], [32, 1], [32, n], [32, 1]]));
  const stsz = full("stsz", 0, 0, bytes([[32, 0], [32, n], ...samples.map((s) => [32, s.data.length])]));
  const ftyp = box("ftyp", ascii("isom"), bytes([[32, 0x200]]), ascii("isomiso2avc1mp41"));
  const videoLen = samples.reduce((s, x) => s + x.data.length, 0);
  const build = (offset) => {
    const stco = full("stco", 0, 0, bytes([[32, 1], [32, offset]]));
    const stbl = box("stbl", ...[stsd, stts, ctts, stss, stsc, stsz, stco].filter(Boolean));
    return box("moov", mvhd, box("trak", tkhd, box("mdia", mdhd, hdlr, box("minf", vmhd, dinf, stbl))), ...(audio ? [soundTrack(audio, offset + videoLen, movieDur, dinf)] : []));
  };
  const moovLen = build(0).length, offset = ftyp.length + moovLen + 8;
  const moov = build(offset);
  const all = audio ? [...samples, ...audio.samples] : samples;
  const dataLen = all.reduce((s, x) => s + x.data.length, 0);
  const out = new Uint8Array(offset + dataLen), dv = new DataView(out.buffer);
  out.set(ftyp, 0); out.set(moov, ftyp.length);
  dv.setUint32(ftyp.length + moov.length, dataLen + 8); out.set(ascii("mdat"), ftyp.length + moov.length + 4);
  let o = offset;
  for (const s of all) { out.set(s.data, o); o += s.data.length; }
  return out;
}

/** The trak box for an AAC track whose samples sit together at `offset`. */
function soundTrack({ sampleRate, channels, config, skip = 0, samples }, offset, movieDur, dinf) {
  const total = samples.reduce((s, x) => s + x.duration, 0), n = samples.length;
  const dur = Math.min(movieDur, Math.round(((total - skip) * 1000) / sampleRate));
  const tkhd = full("tkhd", 0, 3, bytes([[32, 0], [32, 0], [32, 2], [32, 0], [32, dur], [32, 0], [32, 0], [16, 0], [16, 0], [16, 0x0100], [16, 0], ...MATRIX, [32, 0], [32, 0]]));
  const mdhd = full("mdhd", 0, 0, bytes([[32, 0], [32, 0], [32, sampleRate], [32, total], [16, 0x55c4], [16, 0]]));
  const hdlr = full("hdlr", 0, 0, bytes([[32, 0], ["raw", ascii("soun")], [32, 0], [32, 0], [32, 0], ["raw", ascii("SoundHandler\0")]]));
  const smhd = full("smhd", 0, 0, bytes([[16, 0], [16, 0]]));
  const tag = (id, ...parts) => { const len = parts.reduce((s, p) => s + p.length, 0); return bytes([[8, id], [8, len], ...parts.map((p) => ["raw", p])]); };
  const dec = tag(4, bytes([[8, 0x40], [8, 0x15], [8, 0], [16, 0], [32, 0], [32, 0]]), tag(5, config));
  const esds = full("esds", 0, 0, tag(3, bytes([[16, 2], [8, 0]]), dec, tag(6, Uint8Array.of(2))));
  const mp4a = box("mp4a", bytes([[32, 0], [16, 0], [16, 1], [32, 0], [32, 0], [16, channels], [16, 16], [32, 0], [32, sampleRate * 65536]]), esds);
  const runs = [];
  for (const s of samples) { const r = runs[runs.length - 1]; if (r && r[1] === s.duration) r[0]++; else runs.push([1, s.duration]); }
  const stbl = box("stbl", full("stsd", 0, 0, bytes([[32, 1]]), mp4a),
    full("stts", 0, 0, bytes([[32, runs.length], ...runs.flatMap(([c, d]) => [[32, c], [32, d]])])),
    full("stsc", 0, 0, bytes([[32, 1], [32, 1], [32, n], [32, 1]])),
    full("stsz", 0, 0, bytes([[32, 0], [32, n], ...samples.map((s) => [32, s.data.length])])),
    full("stco", 0, 0, bytes([[32, 1], [32, offset]])));
  const edts = box("edts", full("elst", 0, 0, bytes([[32, 1], [32, dur], [32, skip], [32, 0x00010000]])));
  return box("trak", tkhd, edts, box("mdia", mdhd, hdlr, box("minf", smhd, dinf, stbl)));
}

// ---------- reading ----------
/**
 * When a MOV/MP4 was recorded (ms since 1970), from its movie header, or null.
 * read(offset, length) returns a Promise of a Uint8Array; size is the file size.
 */
async function movieTime(read, size) {
  let off = 0;
  for (let guard = 0; off + 8 <= size && guard < 64; guard++) {
    const h = await read(off, 16), dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    let len = dv.getUint32(0), head = 8;
    const type = String.fromCharCode(h[4], h[5], h[6], h[7]);
    if (len === 1) { len = dv.getUint32(8) * 4294967296 + dv.getUint32(12); head = 16; }
    else if (len === 0) len = size - off;
    if (len < head) return null;
    if (type === "moov") {
      const m = await read(off + head, Math.min(len - head, 1 << 16));
      for (let i = 0; i + 24 < m.length; i++) {
        if (m[i] === 0x6d && m[i + 1] === 0x76 && m[i + 2] === 0x68 && m[i + 3] === 0x64) { // "mvhd"
          const v = new DataView(m.buffer, m.byteOffset + i + 4);
          const secs = v.getUint8(0) === 1 ? v.getUint32(4) * 4294967296 + v.getUint32(8) : v.getUint32(4);
          if (!secs) return null;
          const t = (secs - 2082844800) * 1000;
          return t > Date.UTC(1990, 0, 1) && t < Date.UTC(2100, 0, 1) ? t : null;
        }
      }
      return null;
    }
    off += len;
  }
  return null;
}

const Mp4 = { rgbaToI420, muxMp4, movieTime };
if (typeof module !== "undefined") module.exports = Mp4;
else self.Mp4 = Mp4;
