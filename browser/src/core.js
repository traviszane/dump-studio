// Dump Studio look math for the browser: a port of src/dump_studio/looks (fit.py,
// lut_fit.py, effects.py, color.py, cube.py). Pure functions on Float32Array images,
// so the same file runs in a Web Worker and in Node tests.
//
// Image: {w, h, d} with d a Float32Array of w*h*3 sRGB values in [0, 1].
// LUT: Float32Array of n*n*n*3, node index (r*n + g)*n + b (red slowest), like the
// Python (N, N, N, 3) array.

const LOOK = { n: 33, fitSamples: 400000, smoothness: 0.1, prior: 0.002, maxStrength: 1.5 };
const REF_WIDTH = 2000;

// ---------- small helpers ----------

function rng(seed) {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussRng(seed) {
  const u = rng(seed);
  let spare = null;
  return () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let a = u(); if (a < 1e-12) a = 1e-12;
    const b = u(), r = Math.sqrt(-2 * Math.log(a));
    spare = r * Math.sin(2 * Math.PI * b);
    return r * Math.cos(2 * Math.PI * b);
  };
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

function median(arr) {
  const a = Float32Array.from(arr).sort();
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function quantile(arr, q) {
  const a = Float32Array.from(arr).sort();
  const pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

function luminance(img) {
  const n = img.w * img.h, y = new Float32Array(n), d = img.d;
  for (let i = 0, j = 0; i < n; i++, j += 3) y[i] = d[j] * 0.2126 + d[j + 1] * 0.7152 + d[j + 2] * 0.0722;
  return y;
}

// ---------- filters (OpenCV-compatible borders: reflect-101) ----------

function refl(i, n) {
  if (n === 1) return 0;
  while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
  return i;
}

function gaussKernel(sigma) {
  const r = Math.max(1, (Math.round(sigma * 8 + 1) | 1) >> 1);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

// Blur a single plane (Float32Array w*h). Returns a new array.
function blurPlane(src, w, h, sigma, stride = 1, off = 0) {
  const k = gaussKernel(sigma), r = k.length >> 1;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const row = new Float32Array(w + 2 * r);
  for (let y = 0; y < h; y++) {
    for (let x = -r; x < w + r; x++) row[x + r] = src[(y * w + refl(x, w)) * stride + off];
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = 0; i <= 2 * r; i++) s += k[i] * row[x + i];
      tmp[y * w + x] = s;
    }
  }
  const col = new Float32Array(h + 2 * r);
  for (let x = 0; x < w; x++) {
    for (let y = -r; y < h + r; y++) col[y + r] = tmp[refl(y, h) * w + x];
    for (let y = 0; y < h; y++) {
      let s = 0;
      for (let i = 0; i <= 2 * r; i++) s += k[i] * col[y + i];
      out[y * w + x] = s;
    }
  }
  return out;
}

function blurRGB(img, sigma) {
  const { w, h } = img, d = new Float32Array(w * h * 3);
  for (let c = 0; c < 3; c++) {
    const p = blurPlane(img.d, w, h, sigma, 3, c);
    for (let i = 0; i < w * h; i++) d[i * 3 + c] = p[i];
  }
  return { w, h, d };
}

// |Sobel| gradient magnitude (3×3, like cv2.Sobel ksize 3).
function sobelMag(g, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = refl(y - 1, h) * w, y0 = y * w, yp = refl(y + 1, h) * w;
    for (let x = 0; x < w; x++) {
      const xm = refl(x - 1, w), xp = refl(x + 1, w);
      const gx = (g[ym + xp] - g[ym + xm]) + 2 * (g[y0 + xp] - g[y0 + xm]) + (g[yp + xp] - g[yp + xm]);
      const gy = (g[yp + xm] - g[ym + xm]) + 2 * (g[yp + x] - g[ym + x]) + (g[yp + xp] - g[ym + xp]);
      out[y0 + x] = Math.hypot(gx, gy);
    }
  }
  return out;
}

// Binary erosion with a k×k square (pixels outside the image count as set, like cv2).
function erode(mask, w, h, k) {
  const r = k >> 1, tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1;
    for (let i = -r; i <= r && v; i++) { const xx = x + i; if (xx >= 0 && xx < w && !mask[y * w + xx]) v = 0; }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1;
    for (let i = -r; i <= r && v; i++) { const yy = y + i; if (yy >= 0 && yy < h && !tmp[yy * w + x]) v = 0; }
    out[y * w + x] = v;
  }
  return out;
}

// ---------- color ----------

const M_RGB2XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];
const WHITE = [0.95047, 1.0, 1.08883];
const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((Math.max(c, 0) + 0.055) / 1.055, 2.4));
const fLab = (t) => (t > 0.008856451679035631 ? Math.cbrt(t) : t / 0.12841854934601665 + 4 / 29);

function toLab(img) {
  const n = img.w * img.h, out = new Float32Array(n * 3), d = img.d, M = M_RGB2XYZ;
  for (let i = 0; i < n * 3; i += 3) {
    const r = lin(d[i]), g = lin(d[i + 1]), b = lin(d[i + 2]);
    const fx = fLab((M[0] * r + M[1] * g + M[2] * b) / WHITE[0]);
    const fy = fLab((M[3] * r + M[4] * g + M[5] * b) / WHITE[1]);
    const fz = fLab((M[6] * r + M[7] * g + M[8] * b) / WHITE[2]);
    out[i] = 116 * fy - 16; out[i + 1] = 500 * (fx - fy); out[i + 2] = 200 * (fy - fz);
  }
  return out;
}

const RAD = Math.PI / 180, P25_7 = Math.pow(25, 7);
function deltaE2000(L1, a1, b1, L2, a2, b2) {
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cb7 = Math.pow((C1 + C2) / 2, 7);
  const G = 0.5 * (1 - Math.sqrt(Cb7 / (Cb7 + P25_7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  let h1p = Math.atan2(b1, a1p) / RAD; if (h1p < 0) h1p += 360;
  let h2p = Math.atan2(b2, a2p) / RAD; if (h2p < 0) h2p += 360;
  const dLp = L2 - L1, dCp = C2p - C1p;
  let dh = h2p - h1p;
  if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  if (C1p * C2p === 0) dh = 0;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * RAD);
  const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2, hs = h1p + h2p;
  const hbp = C1p * C2p === 0 ? hs : Math.abs(h1p - h2p) <= 180 ? hs / 2 : hs < 360 ? (hs + 360) / 2 : (hs - 360) / 2;
  const T = 1 - 0.17 * Math.cos((hbp - 30) * RAD) + 0.24 * Math.cos(2 * hbp * RAD)
    + 0.32 * Math.cos((3 * hbp + 6) * RAD) - 0.2 * Math.cos((4 * hbp - 63) * RAD);
  const dth = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Cbp7 = Math.pow(Cbp, 7), Rc = 2 * Math.sqrt(Cbp7 / (Cbp7 + P25_7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T, Rt = -Math.sin(2 * dth * RAD) * Rc;
  const l = dLp / Sl, c = dCp / Sc, hh = dHp / Sh;
  return Math.sqrt(Math.max(l * l + c * c + hh * hh + Rt * c * hh, 0));
}

// ---------- LUTs ----------

function identityLut(n = LOOK.n) {
  const L = new Float32Array(n * n * n * 3);
  for (let r = 0; r < n; r++) for (let g = 0; g < n; g++) for (let b = 0; b < n; b++) {
    const j = ((r * n + g) * n + b) * 3;
    L[j] = r / (n - 1); L[j + 1] = g / (n - 1); L[j + 2] = b / (n - 1);
  }
  return L;
}

const lutSize = (lut) => Math.round(Math.cbrt(lut.length / 3));

// Strength blend with the identity LUT (exact: trilinear lookup is linear in the nodes).
function blendLut(lut, strength) {
  const s = Math.max(+strength || 0, 0);
  if (s === 1) return lut;
  const id = identityLut(lutSize(lut)), out = new Float32Array(lut.length);
  for (let i = 0; i < lut.length; i++) {
    const v = id[i] * (1 - s) + lut[i] * s;
    out[i] = s > 1 ? clamp01(v) : v;
  }
  return out;
}

// Trilinear lookup of one color; writes into o[0..2].
function lookup(lut, n, r, g, b, o) {
  const x = clamp01(r) * (n - 1), y = clamp01(g) * (n - 1), z = clamp01(b) * (n - 1);
  const i = Math.min(x | 0, n - 2), j = Math.min(y | 0, n - 2), k = Math.min(z | 0, n - 2);
  const fx = x - i, fy = y - j, fz = z - k;
  const s1 = n * 3, s0 = n * n * 3, base = i * s0 + j * s1 + k * 3;
  for (let c = 0; c < 3; c++) {
    const p = base + c;
    const c00 = lut[p] + (lut[p + 3] - lut[p]) * fz;
    const c01 = lut[p + s1] + (lut[p + s1 + 3] - lut[p + s1]) * fz;
    const c10 = lut[p + s0] + (lut[p + s0 + 3] - lut[p + s0]) * fz;
    const c11 = lut[p + s0 + s1] + (lut[p + s0 + s1 + 3] - lut[p + s0 + s1]) * fz;
    const c0 = c00 + (c01 - c00) * fy, c1 = c10 + (c11 - c10) * fy;
    o[c] = c0 + (c1 - c0) * fx;
  }
}

function applyLut(img, lut) {
  const n = lutSize(lut), d = img.d, out = new Float32Array(d.length), o = [0, 0, 0];
  for (let i = 0; i < d.length; i += 3) {
    lookup(lut, n, d[i], d[i + 1], d[i + 2], o);
    out[i] = o[0]; out[i + 1] = o[1]; out[i + 2] = o[2];
  }
  return { w: img.w, h: img.h, d: out };
}

function writeCube(lut, title = "Dump Studio look") {
  const n = lutSize(lut), lines = [`TITLE "${title.replace(/"/g, "'")}"`, `LUT_3D_SIZE ${n}`, "DOMAIN_MIN 0.0 0.0 0.0", "DOMAIN_MAX 1.0 1.0 1.0"];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const j = ((r * n + g) * n + b) * 3;
    lines.push(`${clamp01(lut[j]).toFixed(6)} ${clamp01(lut[j + 1]).toFixed(6)} ${clamp01(lut[j + 2]).toFixed(6)}`);
  }
  return lines.join("\n") + "\n";
}

function readCube(text) {
  let n = null, title = null;
  const rows = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line[0] === "#") continue;
    const up = line.toUpperCase();
    if (up.startsWith("TITLE")) title = line.slice(5).trim().replace(/^"|"$/g, "");
    else if (up.startsWith("LUT_3D_SIZE")) n = parseInt(line.split(/\s+/)[1], 10);
    else if (/^[-.\d]/.test(line)) rows.push(line.split(/\s+/).slice(0, 3).map(Number));
  }
  if (!n || n < 2 || n > 129 || rows.length !== n * n * n) throw new Error("That file isn't a 3D .cube LUT.");
  const lut = new Float32Array(n * n * n * 3);
  let i = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++, i++) {
    const j = ((r * n + g) * n + b) * 3;
    lut[j] = rows[i][0]; lut[j + 1] = rows[i][1]; lut[j + 2] = rows[i][2];
  }
  return { lut, title };
}

// ---------- LUT fitting (port of lut_fit.py, matrix-free smoothness) ----------

// Second-difference operators over the grid: calls fn(indices, coeffs) once per row.
function forEachSmoothRow(n, fn) {
  const st = [n * n, n, 1];
  for (let a = 0; a < 3; a++) { // pure second differences along axis a
    const e = st[a];
    for (let p = 0; p < n * n * n; p++) {
      const ca = Math.floor(p / e) % n;
      if (ca <= n - 3) fn(p, e, 0, 0);
    }
  }
  for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) { // mixed first differences
    const ea = st[a], eb = st[b];
    for (let p = 0; p < n * n * n; p++) {
      if (Math.floor(p / ea) % n <= n - 2 && Math.floor(p / eb) % n <= n - 2) fn(p, ea, eb, 1);
    }
  }
}

function makeSmoothness(n) {
  // Precompute row lists (p, e1, e2, kind) as typed arrays for fast matvecs.
  const P = [], E1 = [], E2 = [], K = [];
  forEachSmoothRow(n, (p, e1, e2, k) => { P.push(p); E1.push(e1); E2.push(e2); K.push(k); });
  const rows = { p: Int32Array.from(P), e1: Int32Array.from(E1), e2: Int32Array.from(E2), k: Uint8Array.from(K) };
  const diag = new Float64Array(n * n * n);
  for (let i = 0; i < rows.p.length; i++) {
    const p = rows.p[i], e1 = rows.e1[i], e2 = rows.e2[i];
    if (rows.k[i] === 0) { diag[p] += 1; diag[p + e1] += 4; diag[p + 2 * e1] += 1; }
    else { diag[p] += 1; diag[p + e1] += 1; diag[p + e2] += 1; diag[p + e1 + e2] += 1; }
  }
  return { rows, diag };
}

// out += S^T S x
function smoothMatvec(rows, x, out, scale) {
  const { p: P, e1: E1, e2: E2, k: K } = rows;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], e1 = E1[i];
    if (K[i] === 0) {
      const v = scale * (x[p] - 2 * x[p + e1] + x[p + 2 * e1]);
      out[p] += v; out[p + e1] -= 2 * v; out[p + 2 * e1] += v;
    } else {
      const e2 = E2[i];
      const v = scale * (x[p] - x[p + e1] - x[p + e2] + x[p + e1 + e2]);
      out[p] += v; out[p + e1] -= v; out[p + e2] -= v; out[p + e1 + e2] += v;
    }
  }
}

// Least-squares 4×3 affine W with dst ≈ [src, 1] W (unweighted, like np.linalg.lstsq).
function affineFit(src, dst, m) {
  const A = Array.from({ length: 4 }, () => new Float64Array(4)), B = Array.from({ length: 4 }, () => new Float64Array(3));
  const x = [0, 0, 0, 1];
  for (let s = 0; s < m; s++) {
    x[0] = src[s * 3]; x[1] = src[s * 3 + 1]; x[2] = src[s * 3 + 2];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) A[i][j] += x[i] * x[j];
      for (let c = 0; c < 3; c++) B[i][c] += x[i] * dst[s * 3 + c];
    }
  }
  for (let i = 0; i < 4; i++) A[i][i] += 1e-9;
  // Gauss-Jordan
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]]; [B[i], B[piv]] = [B[piv], B[i]];
    const d = A[i][i];
    for (let j = 0; j < 4; j++) A[i][j] /= d;
    for (let c = 0; c < 3; c++) B[i][c] /= d;
    for (let r = 0; r < 4; r++) if (r !== i) {
      const f = A[r][i];
      for (let j = 0; j < 4; j++) A[r][j] -= f * A[i][j];
      for (let c = 0; c < 3; c++) B[r][c] -= f * B[i][c];
    }
  }
  return B; // 4×3
}

let _smoothCache = null;

/** src, dst: Float32Array m*3 in [0,1]; weights: Float32Array m (or null). */
function fitLut(src, dst, weights, opts = {}) {
  const n = opts.n || LOOK.n, sm = opts.smoothness ?? LOOK.smoothness, pr = opts.prior ?? LOOK.prior;
  const m = src.length / 3, N = n * n * n;
  const w = new Float64Array(m);
  let ws = 0;
  for (let i = 0; i < m; i++) { w[i] = weights ? weights[i] : 1; ws += w[i]; }
  for (let i = 0; i < m; i++) w[i] *= m / Math.max(ws, 1e-9);
  const wd = N / m;

  // A^T W A as a 27-point stencil, and A^T W dst.
  const K = new Float64Array(N * 27), rhs = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
  const idx = new Int32Array(8), wt = new Float64Array(8), cornerOff = new Int32Array(8);
  for (let q = 0; q < 8; q++) cornerOff[q] = (q >> 2) * 9 + ((q >> 1) & 1) * 3 + (q & 1);
  for (let s = 0; s < m; s++) {
    const xr = clamp01(src[s * 3]) * (n - 1), xg = clamp01(src[s * 3 + 1]) * (n - 1), xb = clamp01(src[s * 3 + 2]) * (n - 1);
    const i = Math.min(xr | 0, n - 2), j = Math.min(xg | 0, n - 2), k = Math.min(xb | 0, n - 2);
    const fr = xr - i, fg = xg - j, fb = xb - k, base = (i * n + j) * n + k;
    for (let q = 0; q < 8; q++) {
      const dr = q >> 2, dg = (q >> 1) & 1, db = q & 1;
      idx[q] = base + (dr * n + dg) * n + db;
      wt[q] = (dr ? fr : 1 - fr) * (dg ? fg : 1 - fg) * (db ? fb : 1 - fb);
    }
    const sw = wd * w[s];
    for (let p = 0; p < 8; p++) {
      const wp = sw * wt[p];
      if (wp === 0) continue;
      const rowK = idx[p] * 27, op = cornerOff[p];
      for (let q = 0; q < 8; q++) K[rowK + 13 + cornerOff[q] - op] += wp * wt[q];
      rhs[0][idx[p]] += wp * dst[s * 3]; rhs[1][idx[p]] += wp * dst[s * 3 + 1]; rhs[2][idx[p]] += wp * dst[s * 3 + 2];
    }
  }
  const stOff = new Int32Array(27);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++)
    stOff[(a + 1) * 9 + (b + 1) * 3 + (c + 1)] = (a * n + b) * n + c;

  if (!_smoothCache || _smoothCache.n !== n) _smoothCache = { n, ...makeSmoothness(n) };
  const { rows, diag: sdiag } = _smoothCache;
  const inv = new Float64Array(N);
  for (let p = 0; p < N; p++) inv[p] = 1 / Math.max(K[p * 27 + 13] + sm * sdiag[p] + pr, 1e-12);

  const matvec = (x, out) => {
    for (let p = 0; p < N; p++) {
      let s = pr * x[p];
      const r = p * 27;
      for (let t = 0; t < 27; t++) { const kv = K[r + t]; if (kv !== 0) s += kv * x[p + stOff[t]]; }
      out[p] = s;
    }
    smoothMatvec(rows, x, out, sm);
  };

  const W = affineFit(src, dst, m);
  const lut = new Float32Array(N * 3);
  const x = new Float64Array(N), r = new Float64Array(N), z = new Float64Array(N), pv = new Float64Array(N), Ap = new Float64Array(N);
  for (let c = 0; c < 3; c++) {
    const b = rhs[c];
    for (let rr = 0; rr < n; rr++) for (let g = 0; g < n; g++) for (let bb = 0; bb < n; bb++) {
      const p = (rr * n + g) * n + bb;
      let v = (rr / (n - 1)) * W[0][c] + (g / (n - 1)) * W[1][c] + (bb / (n - 1)) * W[2][c] + W[3][c];
      v = Math.min(Math.max(v, -0.25), 1.25);
      x[p] = v; b[p] += pr * v;
    }
    let bn = 0;
    for (let p = 0; p < N; p++) bn += b[p] * b[p];
    const tol = 1e-7 * Math.sqrt(bn);
    matvec(x, Ap);
    let rz = 0;
    for (let p = 0; p < N; p++) { r[p] = b[p] - Ap[p]; z[p] = r[p] * inv[p]; pv[p] = z[p]; rz += r[p] * z[p]; }
    for (let it = 0; it < 2000; it++) {
      let rn = 0;
      for (let p = 0; p < N; p++) rn += r[p] * r[p];
      if (Math.sqrt(rn) <= tol) break;
      matvec(pv, Ap);
      let pAp = 0;
      for (let p = 0; p < N; p++) pAp += pv[p] * Ap[p];
      const alpha = rz / pAp;
      let rz2 = 0;
      for (let p = 0; p < N; p++) { x[p] += alpha * pv[p]; r[p] -= alpha * Ap[p]; z[p] = r[p] * inv[p]; rz2 += r[p] * z[p]; }
      const beta = rz2 / rz;
      rz = rz2;
      for (let p = 0; p < N; p++) pv[p] = z[p] + beta * pv[p];
    }
    for (let p = 0; p < N; p++) lut[p * 3 + c] = clamp01(x[p]);
  }
  return lut;
}

// ---------- vignette and grain ----------

function radiusMap(w, h, x0 = 0, y0 = 0, cw = w, ch = h) {
  const out = new Float32Array(cw * ch), cy = (h - 1) / 2, cx = (w - 1) / 2, hd = Math.hypot(cy, cx);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) out[y * cw + x] = Math.hypot(y + y0 - cy, x + x0 - cx) / hd;
  return out;
}

function vignetteFactorAt(r, v) {
  const t = clamp01((r - v.radius) / Math.max(1 - v.radius, 1e-3));
  return 1 - v.strength * t * t;
}

function estimateVignette(edit, model, mask) {
  const ye = luminance(edit), ym = luminance(model), rmap = radiusMap(edit.w, edit.h);
  const nb = 25, bins = Array.from({ length: nb }, () => []);
  let count = 0;
  for (let i = 0; i < ye.length; i++) {
    if (!mask[i] || !(ym[i] > 0.06 && ym[i] < 0.97 && ye[i] < 0.99)) continue;
    const b = Math.min(Math.max(Math.floor(rmap[i] * nb), 0), nb - 1);
    bins[b].push(ye[i] / ym[i]); count++;
  }
  if (count < 1000) return { strength: 0, radius: 0.5 };
  const c = [], y = [], wts = [];
  for (let b = 0; b < nb; b++) if (bins[b].length > 50) {
    c.push((b + 0.5) / nb); y.push(1 - median(bins[b])); wts.push(Math.sqrt(bins[b].length));
  }
  if (c.length < 6) return { strength: 0, radius: 0.5 };
  let sw = 0, sy = 0;
  for (let i = 0; i < c.length; i++) if (c[i] < 0.25) { sw += wts[i]; sy += wts[i] * y[i]; }
  if (sw > 0) for (let i = 0; i < y.length; i++) y[i] -= sy / sw;
  let best = [Infinity, { strength: 0, radius: 0.5 }];
  for (let ri = 0; ri <= 18; ri++) {
    const radius = ri * 0.05;
    const t = c.map((cc) => clamp01((cc - radius) / (1 - radius)) ** 2);
    let den = 0, num = 0;
    for (let i = 0; i < c.length; i++) { den += wts[i] * t[i] * t[i]; num += wts[i] * t[i] * y[i]; }
    if (den < 1e-6) continue;
    const s = num / den;
    let err = 0;
    for (let i = 0; i < c.length; i++) err += wts[i] * (y[i] - s * t[i]) ** 2;
    if (err < best[0]) best = [err, { strength: Math.round(s * 1000) / 1000, radius: Math.round(radius * 100) / 100 }];
  }
  const v = best[1];
  if (Math.abs(v.strength) < 0.02) return { strength: 0, radius: v.radius };
  v.strength = Math.min(Math.max(v.strength, -0.6), 0.9);
  return v;
}

const midtone = (y) => 0.5 + 2 * y * (1 - y);

/** edit, model: aligned full-res crops; fullWidth: width of the full edit. */
function estimateGrainCrop(edit, model, fullWidth) {
  const { w, h } = edit, n = w * h;
  const ye = luminance(edit), ym = luminance(model), res = new Float32Array(n);
  for (let i = 0; i < n; i++) res[i] = ye[i] - ym[i];
  const lo = blurPlane(res, w, h, 4.0), hp = new Float32Array(n);
  for (let i = 0; i < n; i++) hp[i] = res[i] - lo[i];
  const grad = sobelMag(blurPlane(ym, w, h, 1.5), w, h);
  const q40 = quantile(grad, 0.4);
  let flat = new Uint8Array(n);
  for (let i = 0; i < n; i++) flat[i] = grad[i] < q40 && ym[i] > 0.12 && ym[i] < 0.9 ? 1 : 0;
  flat = erode(flat, w, h, 5);
  const vals = [];
  let mw = 0;
  for (let i = 0; i < n; i++) if (flat[i]) { vals.push(hp[i]); mw += midtone(ym[i]); }
  if (vals.length < 2000) return { strength: 0, size: 1 };
  const med = median(vals);
  const std = 1.4826 * median(vals.map((v) => Math.abs(v - med)));
  let strength = std / (mw / vals.length);

  // Autocorrelation along the axes (radius 1..11) of the masked high-pass.
  const z = new Float32Array(n);
  let z0 = 0;
  for (let i = 0; i < n; i++) if (flat[i]) { z[i] = hp[i]; z0 += hp[i] * hp[i]; }
  const prof = [1];
  for (let rr = 1; rr < 12; rr++) {
    let sx = 0, sy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x + rr < w; x++) sx += z[y * w + x] * z[y * w + x + rr];
    for (let y = 0; y + rr < h; y++) for (let x = 0; x < w; x++) sy += z[y * w + x] * z[(y + rr) * w + x];
    prof.push((sx + sy) / (2 * Math.max(z0, 1e-12)));
  }
  let k = prof.findIndex((p) => p < 0.5), rHalf;
  if (k < 0) rHalf = 11;
  else rHalf = k - 1 + (prof[k - 1] - 0.5) / Math.max(prof[k - 1] - prof[k], 1e-6);
  const sigmaPx = Math.max(rHalf / 1.665, 0);
  const size = (sigmaPx * REF_WIDTH) / fullWidth;
  if (sigmaPx > 0.3) {
    const keep = 1 - Math.sqrt(sigmaPx ** 2 / (sigmaPx ** 2 + 16));
    strength /= Math.max(Math.sqrt(keep), 0.5);
  }
  const sz = Math.round(Math.min(Math.max(size, 0.3), 6) * 100) / 100;
  if (strength < 0.004) return { strength: 0, size: sz };
  return { strength: Math.round(Math.min(strength, 0.2) * 1e4) / 1e4, size: sz };
}

function grainField(w, h, g, seed = 0) {
  const gr = gaussRng(seed + 1), n = w * h;
  let noise = new Float32Array(n);
  for (let i = 0; i < n; i++) noise[i] = gr();
  const sigma = (g.size * w) / REF_WIDTH;
  if (sigma > 0.3) {
    noise = blurPlane(noise, w, h, sigma);
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) { s += noise[i]; s2 += noise[i] * noise[i]; }
    const sd = Math.sqrt(Math.max(s2 / n - (s / n) ** 2, 1e-12));
    for (let i = 0; i < n; i++) noise[i] /= sd;
  }
  return noise;
}

// ---------- render ----------

const clampStrength = (s) => Math.min(Math.max(+s || 0, 0), LOOK.maxStrength);

// Grain is slow to make and the same for every picture of one size, so the last few sizes are kept:
// the frames of a video and a moving strength slider reuse them. Full-size photos aren't kept.
const GRAIN_KEEP = 6e6, GRAIN_BIG = 3e6; // pixels
const grains = new Map();
function grainFor(w, h, g, seed) {
  if (w * h > GRAIN_BIG) return grainField(w, h, g, seed);
  const key = `${w}x${h}|${g.size}|${seed}`;
  let f = grains.get(key);
  if (f) { grains.delete(key); grains.set(key, f); return f; } // most recently used goes last
  f = grainField(w, h, g, seed); grains.set(key, f);
  let kept = 0; for (const v of grains.values()) kept += v.length;
  for (const [k, v] of grains) { if (kept <= GRAIN_KEEP || k === key) break; grains.delete(k); kept -= v.length; }
  return f;
}

/**
 * Apply a look in place to 8-bit RGBA pixels (canvas ImageData.data): LUT → vignette →
 * grain, all scaled by strength. Grain is skipped when strength is 0. The lookup is the same
 * trilinear one as lookup(), written out with a table for the 256 input levels because this runs on
 * every frame of a video.
 */
function renderRGBA(px, w, h, look, strength = 1, seed = 0) {
  const s = clampStrength(strength);
  if (s === 0) return px;
  const lut = blendLut(look.lut, s), n = lutSize(lut), s1 = n * 3, s0 = n * n * 3;
  const at = new Int32Array(256), fr = new Float64Array(256);
  for (let v = 0; v < 256; v++) { const x = (v / 255) * (n - 1); at[v] = Math.min(x | 0, n - 2); fr[v] = x - at[v]; }
  const vs = look.vignette ? look.vignette.strength * s : 0, hasV = Math.abs(vs) >= 1e-4;
  const vr = hasV ? look.vignette.radius : 0, vk = 1 / Math.max(1 - vr, 1e-3);
  const gs = look.grain ? look.grain.strength * s : 0, noise = gs >= 1e-4 ? grainFor(w, h, look.grain, seed) : null;
  const cy = (h - 1) / 2, cx = (w - 1) / 2, hd = Math.sqrt(cy * cy + cx * cx) || 1;
  const up = px instanceof Uint8ClampedArray ? 0 : 0.5; // a clamped array rounds by itself
  for (let y = 0, i = 0, q = 0; y < h; y++) {
    const dy2 = (y - cy) * (y - cy);
    for (let x = 0; x < w; x++, i++, q += 4) {
      const R = px[q], G = px[q + 1], B = px[q + 2], fx = fr[R], fy = fr[G], fz = fr[B];
      const p = at[R] * s0 + at[G] * s1 + at[B] * 3, p1 = p + s1, p2 = p + s0, p3 = p2 + s1;
      const w11 = fx * fy, w10 = fx - w11, w01 = fy - w11, w00 = 1 - fx - w01; // across red and green
      const e = 1 - fz;
      let r = (lut[p] * e + lut[p + 3] * fz) * w00 + (lut[p1] * e + lut[p1 + 3] * fz) * w01 + (lut[p2] * e + lut[p2 + 3] * fz) * w10 + (lut[p3] * e + lut[p3 + 3] * fz) * w11;
      let g = (lut[p + 1] * e + lut[p + 4] * fz) * w00 + (lut[p1 + 1] * e + lut[p1 + 4] * fz) * w01 + (lut[p2 + 1] * e + lut[p2 + 4] * fz) * w10 + (lut[p3 + 1] * e + lut[p3 + 4] * fz) * w11;
      let b = (lut[p + 2] * e + lut[p + 5] * fz) * w00 + (lut[p1 + 2] * e + lut[p1 + 5] * fz) * w01 + (lut[p2 + 2] * e + lut[p2 + 5] * fz) * w10 + (lut[p3 + 2] * e + lut[p3 + 5] * fz) * w11;
      if (hasV) {
        const d = (Math.sqrt(dy2 + (x - cx) * (x - cx)) / hd - vr) * vk;
        if (d > 0) { const f = 1 - vs * (d < 1 ? d * d : 1); r *= f; g *= f; b *= f; }
      }
      if (noise !== null) { const d = noise[i] * gs * midtone(r * 0.2126 + g * 0.7152 + b * 0.0722); r += d; g += d; b += d; }
      px[q] = clamp01(r) * 255 + up; px[q + 1] = clamp01(g) * 255 + up; px[q + 2] = clamp01(b) * 255 + up;
    }
  }
  return px;
}

// Float version used while fitting/scoring (LUT + vignette, no grain).
function renderFloat(img, lut, vig) {
  const out = applyLut(img, lut);
  if (vig && Math.abs(vig.strength) >= 1e-4) {
    const r = radiusMap(img.w, img.h);
    for (let i = 0; i < r.length; i++) {
      const f = vignetteFactorAt(r[i], vig);
      out.d[i * 3] = clamp01(out.d[i * 3] * f); out.d[i * 3 + 1] = clamp01(out.d[i * 3 + 1] * f); out.d[i * 3 + 2] = clamp01(out.d[i * 3 + 2] * f);
    }
  }
  return out;
}

// ---------- Look Lab: fit a look from aligned pairs ----------

/**
 * pairs: [{orig, edit, mask?, full?: {orig, edit, fullWidth}}], orig/edit aligned images at
 * the work size (same w, h). full (optional): center crops at full resolution for grain.
 * onStep(text, frac) reports progress.
 */
function fitPairs(pairs, { seed = 0, onStep = () => {} } = {}) {
  const R = rng(seed + 7);
  const perPair = Math.max(20000, Math.floor(LOOK.fitSamples / Math.max(pairs.length, 1)));
  const data = [];
  pairs.forEach((p, pi) => {
    onStep(`Reading pair ${pi + 1} of ${pairs.length}`, 0.05 + 0.15 * (pi / pairs.length));
    const { w, h } = p.edit, N = w * h;
    const mask = p.mask || new Uint8Array(N).fill(1);
    const valid = mask;
    const hold = new Uint8Array(N);
    for (let i = 0; i < N; i++) hold[i] = R() < 0.15 ? 1 : 0;
    const o = blurRGB(p.orig, 1.2), e = blurRGB(p.edit, 1.2);
    const grad = sobelMag(luminance(o), w, h);
    let ok = [];
    for (let i = 0; i < N; i++) if (valid[i] && !hold[i]) ok.push(i);
    if (ok.length > perPair) { // partial Fisher-Yates
      const arr = Int32Array.from(ok);
      for (let i = 0; i < perPair; i++) { const j = i + Math.floor(R() * (arr.length - i)); const t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
      ok = arr.subarray(0, perPair);
    }
    const m = ok.length, src = new Float32Array(m * 3), dst = new Float32Array(m * 3), wt = new Float32Array(m), idx = Int32Array.from(ok);
    for (let s = 0; s < m; s++) {
      const i = idx[s];
      for (let c = 0; c < 3; c++) { src[s * 3 + c] = o.d[i * 3 + c]; dst[s * 3 + c] = e.d[i * 3 + c]; }
      wt[s] = 1 / (1 + 20 * grad[i]);
    }
    data.push({ src, dst, wt, idx, hold, valid });
  });

  const concat = (arrs) => { const out = new Float32Array(arrs.reduce((a, b) => a + b.length, 0)); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
  const S = concat(data.map((d) => d.src)), Wt = concat(data.map((d) => d.wt));
  let step = 0;
  const fit = (targets) => { onStep("Learning colors", 0.25 + 0.12 * step++); return fitLut(S, concat(targets), Wt); };

  let vig = { strength: 0, radius: 0.5 };
  let lut = fit(data.map((d) => d.dst));
  for (let round = 0; round < 3; round++) {
    onStep("Checking the corners", 0.3 + 0.12 * step);
    let ts = 0, tr = 0, tw = 0;
    pairs.forEach((p, i) => {
      const v = estimateVignette(p.edit, applyLut(p.orig, lut), data[i].valid);
      let wgt = 0;
      for (const x of data[i].valid) wgt += x;
      ts += v.strength * wgt; tr += v.radius * wgt; tw += wgt;
    });
    const nv = { strength: Math.round((ts / tw) * 1000) / 1000, radius: Math.round((tr / tw) * 100) / 100 };
    if (Math.abs(nv.strength) < 1e-6 && Math.abs(vig.strength) < 1e-6) break;
    const converged = Math.abs(nv.strength - vig.strength) < 0.01;
    vig = nv;
    const targets = pairs.map((p, i) => {
      const r = radiusMap(p.edit.w, p.edit.h), d = data[i], t = new Float32Array(d.dst.length);
      for (let s = 0; s < d.idx.length; s++) {
        const f = Math.max(vignetteFactorAt(r[d.idx[s]], vig), 0.2);
        for (let c = 0; c < 3; c++) t[s * 3 + c] = clamp01(d.dst[s * 3 + c] / f);
      }
      return t;
    });
    lut = fit(targets);
    if (converged) break;
  }

  onStep("Measuring grain", 0.85);
  let grain = { strength: 0, size: 1 };
  const area = (p) => (p.full ? p.full.fullWidth * p.full.fullHeight : -1);
  const big = pairs.reduce((bi, p, i) => (area(p) > area(pairs[bi]) ? i : bi), 0);
  const fp = pairs[big].full;
  if (fp) {
    const model = applyLut(fp.orig, lut);
    const r = radiusMap(fp.fullWidth, fp.fullHeight, fp.x0, fp.y0, fp.edit.w, fp.edit.h);
    for (let i = 0; i < r.length; i++) { const f = vignetteFactorAt(r[i], vig); for (let c = 0; c < 3; c++) model.d[i * 3 + c] *= f; }
    grain = estimateGrainCrop(fp.edit, model, fp.fullWidth);
  }

  onStep("Scoring", 0.93);
  const scores = pairs.map((p, i) => {
    const model = renderFloat(p.orig, lut, vig);
    const lm = toLab(blurRGB(model, 2.5)), le = toLab(blurRGB(p.edit, 2.5));
    const d = data[i], N = p.edit.w * p.edit.h, des = [];
    for (let k = 0; k < N; k++) if (d.valid[k] && d.hold[k]) des.push(deltaE2000(lm[k * 3], lm[k * 3 + 1], lm[k * 3 + 2], le[k * 3], le[k * 3 + 1], le[k * 3 + 2]));
    const mean = des.reduce((a, b) => a + b, 0) / Math.max(des.length, 1);
    return { deltaE: Math.round(mean * 100) / 100, p95: Math.round(quantile(des, 0.95) * 100) / 100 };
  });
  const deltaE = scores.reduce((a, s) => a + s.deltaE, 0) / scores.length;
  return { lut, vignette: vig, grain, scores, deltaE: Math.round(deltaE * 100) / 100 };
}

const DumpCore = {
  LOOK, rng, luminance, blurPlane, blurRGB, sobelMag, erode, toLab, deltaE2000, identityLut, lutSize, blendLut,
  lookup, applyLut, writeCube, readCube, fitLut, radiusMap, estimateVignette, estimateGrainCrop, grainField,
  renderRGBA, renderFloat, fitPairs, clampStrength,
};
if (typeof module !== "undefined") module.exports = DumpCore;
else self.DumpCore = DumpCore;
