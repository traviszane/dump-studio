// Lines up an original photo with its cropped, straightened or rotated edit (the browser's
// counterpart of src/dump_studio/looks/align.py). Features (a small SIFT) on contrast-equalized
// luma + RANSAC give a first transform; small patches all over the frame then refine it.
// No DOM, so Node tests run it. Images are {w, h, d: Float32Array} with luma 0..1.
// Transforms are [a, b, tx, c, d, ty]: edit = (a x + b y + tx, c x + d y + ty), in pixels with
// pixel centers at .5 (the same convention as a canvas).
const Align = (() => {
  function gaussian(sigma) {
    const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
    for (let i = 0; i < k.length; i++) k[i] /= s;
    return k;
  }
  function blur(im, sigma) {
    const { w, h, d } = im, k = gaussian(sigma), r = k.length >> 1, t = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0, o = y * w; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) { const q = x + i; s += k[i + r] * d[o + (q < 0 ? 0 : q >= w ? w - 1 : q)]; }
      t[o + x] = s;
    }
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let i = -r; i <= r; i++) {
        const q = y + i, p = (q < 0 ? 0 : q >= h ? h - 1 : q) * w, kk = k[i + r];
        for (let x = 0; x < w; x++) out[o + x] += kk * t[p + x];
      }
    }
    return { w, h, d: out };
  }
  const at = (im, x, y) => { // bilinear, x and y in pixel indexes
    const { w, h, d } = im;
    x = x < 0 ? 0 : x > w - 1 ? w - 1 : x; y = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
    const x0 = Math.min(x | 0, w - 2), y0 = Math.min(y | 0, h - 2), fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + w] * (1 - fx) + d[i + w + 1] * fx) * fy;
  };
  /** Shrink to at most `side` on the long edge. */
  function shrink(im, side) {
    const s = side / Math.max(im.w, im.h);
    if (s >= 1) return im;
    const w = Math.max(16, Math.round(im.w * s)), h = Math.max(16, Math.round(im.h * s)), b = blur(im, 0.5 / s), d = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = at(b, ((x + 0.5) * im.w) / w - 0.5, ((y + 0.5) * im.h) / h - 0.5);
    return { w, h, d };
  }
  /** Even out local contrast, so the color grade matters less. */
  function equalize(im) {
    const n = im.w * im.h, m = blur(im, 16), sq = new Float32Array(n), out = new Float32Array(n);
    for (let i = 0; i < n; i++) sq[i] = im.d[i] * im.d[i];
    const v = blur({ w: im.w, h: im.h, d: sq }, 16);
    for (let i = 0; i < n; i++) out[i] = (im.d[i] - m.d[i]) / (Math.sqrt(Math.max(0, v.d[i] - m.d[i] * m.d[i])) + 0.04);
    return { w: im.w, h: im.h, d: out };
  }

  // ---------- features ----------
  const S = 3, SIGMA = 1.6;
  function features(gray, side = 900, most = 1500) {
    const small = shrink(gray, side), kx = gray.w / small.w, ky = gray.h / small.h;
    let base = blur(equalize(small), Math.sqrt(SIGMA * SIGMA - 0.25));
    const found = [];
    for (let oct = 0; Math.min(base.w, base.h) >= 32; oct++) {
      const { w, h } = base, G = [base], D = [];
      for (let s = 1; s < S + 3; s++) G.push(blur(G[s - 1], SIGMA * Math.sqrt(2 ** ((2 * s) / S) - 2 ** ((2 * (s - 1)) / S))));
      for (let s = 0; s < S + 2; s++) { const a = G[s].d, b = G[s + 1].d, d = new Float32Array(w * h); for (let i = 0; i < d.length; i++) d[i] = b[i] - a[i]; D.push(d); }
      for (let s = 1; s <= S; s++) {
        const d = D[s];
        for (let y = 6; y < h - 6; y++) for (let x = 6; x < w - 6; x++) {
          const i = y * w + x, v = d[i], av = Math.abs(v);
          if (av < 0.04) continue;
          let peak = true;
          for (let ds = -1; ds <= 1 && peak; ds++) for (let dy = -1; dy <= 1 && peak; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!ds && !dy && !dx) continue;
            const q = D[s + ds][i + dy * w + dx];
            if (v > 0 ? q >= v : q <= v) { peak = false; break; }
          }
          if (!peak) continue;
          const xx = d[i + 1] + d[i - 1] - 2 * v, yy = d[i + w] + d[i - w] - 2 * v, xy = (d[i + w + 1] - d[i + w - 1] - d[i - w + 1] + d[i - w - 1]) / 4;
          const tr = xx + yy, det = xx * yy - xy * xy;
          if (det <= 0 || (tr * tr) / det > 12.1) continue; // an edge, not a corner or blob
          const clip = (o) => Math.max(-0.5, Math.min(0.5, o));
          found.push({ g: G[s], x, y, ox: clip((d[i - 1] - d[i + 1]) / (2 * xx)), oy: clip((d[i - w] - d[i + w]) / (2 * yy)), sig: SIGMA * 2 ** (s / S), k: 2 ** oct, r: av });
        }
      }
      const src = G[S], nw = w >> 1, nh = h >> 1, d = new Float32Array(nw * nh);
      for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) d[y * nw + x] = src.d[y * 2 * w + x * 2];
      base = { w: nw, h: nh, d };
    }
    found.sort((a, b) => b.r - a.r);
    const pts = [], desc = [];
    for (const f of found.slice(0, most)) for (const ang of angles(f)) {
      pts.push([((f.x + f.ox) * f.k + 0.5) * kx, ((f.y + f.oy) * f.k + 0.5) * ky]);
      desc.push(describe(f, ang));
    }
    return { pts, desc };
  }
  function angles(f) {
    const { w, h, d } = f.g, H = new Float32Array(36), sg = 1.5 * f.sig, r = Math.round(3 * sg);
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = f.x + dx, y = f.y + dy;
      if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
      const i = y * w + x, gx = d[i + 1] - d[i - 1], gy = d[i + w] - d[i - w];
      const b = Math.floor(((Math.atan2(gy, gx) / (2 * Math.PI) + 1) % 1) * 36) % 36;
      H[b] += Math.hypot(gx, gy) * Math.exp(-(dx * dx + dy * dy) / (2 * sg * sg));
    }
    let A = H;
    for (let t = 0; t < 2; t++) A = A.map((v, i) => (A[(i + 35) % 36] + v + A[(i + 1) % 36]) / 3);
    const top = Math.max(...A), out = [];
    for (let i = 0; i < 36; i++) {
      const l = A[(i + 35) % 36], c = A[i], n = A[(i + 1) % 36];
      if (c > l && c >= n && c >= 0.8 * top) out.push(((i + 0.5 + (l - n) / (2 * (l - 2 * c + n))) / 36) * 2 * Math.PI);
    }
    return out.slice(0, 2);
  }
  function describe(f, ang) {
    const { w, h, d } = f.g, co = Math.cos(ang), si = Math.sin(ang), cell = 3 * f.sig, r = Math.round(cell * 3.6), V = new Float32Array(128);
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = f.x + dx, y = f.y + dy;
      if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
      const u = (co * (dx - f.ox) + si * (dy - f.oy)) / cell, v = (-si * (dx - f.ox) + co * (dy - f.oy)) / cell, bx = u + 1.5, by = v + 1.5;
      if (bx <= -1 || by <= -1 || bx >= 4 || by >= 4) continue;
      const i = y * w + x, gx = d[i + 1] - d[i - 1], gy = d[i + w] - d[i - w];
      const bo = (((Math.atan2(gy, gx) - ang) / (2 * Math.PI) + 2) % 1) * 8, m = Math.hypot(gx, gy) * Math.exp(-(u * u + v * v) / 8);
      const x0 = Math.floor(bx), y0 = Math.floor(by), o0 = Math.floor(bo), fx = bx - x0, fy = by - y0, fo = bo - o0;
      for (let a = 0; a < 2; a++) { const yy = y0 + a; if (yy < 0 || yy > 3) continue;
        for (let b = 0; b < 2; b++) { const xx = x0 + b; if (xx < 0 || xx > 3) continue;
          const q = m * (a ? fy : 1 - fy) * (b ? fx : 1 - fx), j = (yy * 4 + xx) * 8;
          V[j + (o0 & 7)] += q * (1 - fo); V[j + ((o0 + 1) & 7)] += q * fo;
        } }
    }
    for (let pass = 0; pass < 2; pass++) {
      let n = 0; for (let i = 0; i < 128; i++) n += V[i] * V[i];
      n = 1 / (Math.sqrt(n) || 1);
      for (let i = 0; i < 128; i++) V[i] = pass ? V[i] * n : Math.min(0.2, V[i] * n);
    }
    return V;
  }

  // ---------- matching ----------
  function random(seed) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /** Best rotation + scale + shift for matched points (least squares). */
  function similarity(P) {
    let mx = 0, my = 0, mu = 0, mv = 0; const n = P.length;
    for (const [x, y, u, v] of P) { mx += x / n; my += y / n; mu += u / n; mv += v / n; }
    let a = 0, b = 0, q = 0;
    for (const [x, y, u, v] of P) { const X = x - mx, Y = y - my, U = u - mu, V = v - mv; a += X * U + Y * V; b += X * V - Y * U; q += X * X + Y * Y; }
    if (q < 1e-9) return null;
    a /= q; b /= q;
    return [a, -b, mu - a * mx + b * my, b, a, mv - b * mx - a * my];
  }
  const miss = (M, p) => Math.hypot(M[0] * p[0] + M[1] * p[1] + M[2] - p[2], M[3] * p[0] + M[4] * p[1] + M[5] - p[3]);
  /** Transform from features A (original) to B (edit): {M, inliers} or null. tol is in B's pixels. */
  function match(A, B, tol) {
    const P = [];
    A.desc.forEach((da, i) => {
      let b1 = -1, b2 = -1, bj = -1;
      for (let j = 0; j < B.desc.length; j++) {
        const db = B.desc[j]; let s = 0;
        for (let k = 0; k < 128; k++) s += da[k] * db[k];
        if (s > b1) { b2 = b1; b1 = s; bj = j; } else if (s > b2) b2 = s;
      }
      if (bj >= 0 && 1 - b1 < 0.64 * (1 - b2)) P.push([...A.pts[i], ...B.pts[bj]]); // distance ratio 0.8
    });
    if (P.length < 8) return null;
    const R = random(7);
    let best = [];
    for (let t = 0; t < 3000; t++) {
      const p = P[(R() * P.length) | 0], q = P[(R() * P.length) | 0];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 8 * tol) continue;
      const M = similarity([p, q]), k = M && Math.hypot(M[0], M[3]);
      if (!M || k < 0.1 || k > 10) continue;
      const inl = P.filter((x) => miss(M, x) < tol);
      if (inl.length > best.length) best = inl;
    }
    for (let t = 0; t < 3 && best.length >= 4; t++) { const M = similarity(best); best = P.filter((x) => miss(M, x) < tol); }
    const spots = new Set(best.map((p) => `${Math.round(p[2] / tol)},${Math.round(p[3] / tol)}`)).size; // repeats of one spot count once
    return best.length >= 4 ? { M: similarity(best), inliers: spots } : null;
  }

  // ---------- refining ----------
  function solve3(A, b) {
    const m = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < 3; i++) {
      let p = i; for (let r = i + 1; r < 3; r++) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r;
      [m[i], m[p]] = [m[p], m[i]];
      if (Math.abs(m[i][i]) < 1e-9) return null;
      for (let r = 0; r < 3; r++) if (r !== i) { const f = m[r][i] / m[i][i]; for (let c = i; c < 4; c++) m[r][c] -= f * m[i][c]; }
    }
    return m.map((r, i) => r[3] / r[i]);
  }
  function affine(P) {
    const n = P.length, mx = P.reduce((s, p) => s + p[0], 0) / n, my = P.reduce((s, p) => s + p[1], 0) / n;
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bu = [0, 0, 0], bv = [0, 0, 0];
    for (const [x, y, u, v] of P) { const r = [x - mx, y - my, 1]; for (let i = 0; i < 3; i++) { bu[i] += r[i] * u; bv[i] += r[i] * v; for (let j = 0; j < 3; j++) A[i][j] += r[i] * r[j]; } }
    const p = solve3(A, bu), q = solve3(A, bv);
    return p && q ? [p[0], p[1], p[2] - p[0] * mx - p[1] * my, q[0], q[1], q[2] - q[0] * mx - q[1] * my] : null;
  }
  function invert(M) {
    const [a, b, e, c, d, f] = M, k = 1 / (a * d - b * c);
    return [d * k, -b * k, (b * f - d * e) * k, -c * k, a * k, (c * e - a * f) * k];
  }
  /** The most corner-like spot in each cell of a grid. */
  function anchors(im, nx, ny, pad) {
    const { w, h, d } = im, out = [], cw = (w - 2 * pad) / nx, ch = (h - 2 * pad) / ny;
    if (cw < 4 || ch < 4) return out;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      let best = 4e-6, spot = null;
      for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) {
        const x = Math.round(pad + (i + (b + 0.5) / 5) * cw), y = Math.round(pad + (j + (a + 0.5) / 5) * ch);
        let xx = 0, yy = 0, xy = 0, n = 0;
        for (let v = -10; v <= 10; v += 2) for (let u = -10; u <= 10; u += 2) { const q = (y + v) * w + x + u, gx = d[q + 1] - d[q - 1], gy = d[q + w] - d[q - w]; xx += gx * gx; yy += gy * gy; xy += gx * gy; n++; }
        const e = ((xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy)) / n;
        if (e > best) { best = e; spot = [x, y]; }
      }
      if (spot) out.push(spot);
    }
    return out;
  }
  /** Returns {M, agreed}; agreed counts the patches that match and fit one transform. */
  function refine(orig, edit, M, reaches = [10, 4, 2]) {
    let agreed = 0;
    const E = blur(edit, 1.8), O = blur(orig, 1.8 / Math.hypot(M[0], M[3])), r = 14, spots = anchors(E, 24, 24, r + 2);
    for (const R of reaches) {
      const I = invert(M), side = 2 * (r + R) + 1, W = new Float32Array(side * side), P = [];
      for (const [cx, cy] of spots) {
        let inside = true;
        for (let y = 0; y < side && inside; y++) for (let x = 0; x < side; x++) {
          const ex = cx + x - r - R + 0.5, ey = cy + y - r - R + 0.5, ox = I[0] * ex + I[1] * ey + I[2] - 0.5, oy = I[3] * ex + I[4] * ey + I[5] - 0.5;
          if (ox < 0 || oy < 0 || ox > O.w - 1 || oy > O.h - 1) { inside = false; break; }
          W[y * side + x] = at(O, ox, oy);
        }
        if (!inside) continue;
        const n = (2 * r + 1) ** 2, span = 2 * R + 1, C = new Float32Array(span * span);
        let me = 0, ve = 0;
        for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) { const e = E.d[(cy + v) * E.w + cx + u]; me += e; ve += e * e; }
        me /= n; ve = ve / n - me * me;
        let bi = 0;
        for (let a = 0; a < span; a++) for (let b = 0; b < span; b++) {
          let s = 0, ss = 0, se = 0;
          for (let v = 0; v <= 2 * r; v++) { const p = (a + v) * side + b, q = (cy + v - r) * E.w + cx - r; for (let u = 0; u <= 2 * r; u++) { const o = W[p + u]; s += o; ss += o * o; se += o * E.d[q + u]; } }
          s /= n;
          const k = a * span + b; C[k] = (se / n - s * me) / Math.sqrt(Math.max(1e-9, (ss / n - s * s) * ve));
          if (C[k] > C[bi]) bi = k;
        }
        const a = (bi / span) | 0, b = bi % span;
        if (C[bi] < 0.65 || a === 0 || b === 0 || a === span - 1 || b === span - 1) continue;
        const sub = (l, c, h) => (l - h) / (2 * (l - 2 * c + h) || 1);
        // the original's patch sits at (b - R, a - R) from where M put it; move M the other way
        const dx = b - R + sub(C[bi - 1], C[bi], C[bi + 1]), dy = a - R + sub(C[bi - span], C[bi], C[bi + span]);
        const ex = cx + 0.5 + dx, ey = cy + 0.5 + dy;
        P.push([I[0] * ex + I[1] * ey + I[2], I[3] * ex + I[4] * ey + I[5], cx + 0.5, cy + 0.5]);
      }
      let keep = P; agreed = 0;
      for (let t = 0; t < 6 && keep.length >= 20; t++) {
        const N = affine(keep); if (!N) break;
        const es = keep.map((p) => miss(N, p)).sort((x, y) => x - y), lim = Math.max(0.3, 2.5 * es[es.length >> 1]);
        const next = P.filter((p) => miss(N, p) < lim);
        if (next.length < 20) break;
        M = N; keep = next; agreed = next.length;
      }
    }
    return { M, agreed };
  }

  /**
   * orig, edit: luma images. Returns {M, method, inliers, rotation (degrees), scale} with M
   * mapping orig pixels to edit pixels, or null when they don't look like the same photo.
   */
  function align(orig, edit) {
    const plain = [edit.w / orig.w, 0, 0, 0, edit.h / orig.h, 0];
    // Small copies are quick and steady against grain; larger ones are for photos with fine detail.
    let m = null, fine = null;
    for (const [a, b] of [[500, 400], [800, 600], [1100, 800]]) {
      m = match(features(orig, a), features(edit, b), (3 * Math.max(edit.w, edit.h)) / b);
      fine = m && m.inliers >= 6 ? refine(orig, edit, m.M) : null;
      if (fine && (fine.agreed >= 30 || m.inliers >= 20)) break; // patches all over agree, or many features do
      fine = null;
    }
    if (!fine) return null;
    let M = fine.M, method = "features";
    const far = Math.max(...[[0, 0], [orig.w, 0], [0, orig.h], [orig.w, orig.h]].map(([x, y]) => miss(M, [x, y, plain[0] * x, plain[4] * y])));
    if (far < 0.0015 * Math.max(edit.w, edit.h)) { M = plain; method = "resize"; }
    return { M, method, inliers: m.inliers, agreed: fine.agreed, rotation: (Math.atan2(M[3], M[0]) * 180) / Math.PI, scale: Math.hypot(M[0], M[3]) };
  }

  /** 1 where an edit pixel has an original pixel under it (with a small safety edge). */
  function coverage(M, ow, oh, ew, eh, edge = 3) {
    const I = invert(M), k = edge / Math.hypot(M[0], M[3]), out = new Uint8Array(ew * eh);
    for (let y = 0; y < eh; y++) for (let x = 0; x < ew; x++) {
      const u = I[0] * (x + 0.5) + I[1] * (y + 0.5) + I[2], v = I[3] * (x + 0.5) + I[4] * (y + 0.5) + I[5];
      if (u >= k && v >= k && u <= ow - k && v <= oh - k) out[y * ew + x] = 1;
    }
    return out;
  }
  /** Which photos show the same thing: [[i, j, inliers], ...], best first, each used once. */
  function pairUp(images) {
    const F = images.map((im) => features(im, 600, 500)), all = [], used = new Set();
    for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) {
      const m = match(F[i], F[j], (4 * Math.max(images[j].w, images[j].h)) / 600);
      if (m && m.inliers >= 12) all.push([i, j, m.inliers]);
    }
    return all.sort((a, b) => b[2] - a[2]).filter(([i, j]) => !used.has(i) && !used.has(j) && used.add(i) && used.add(j));
  }
  return { align, features, match, coverage, pairUp, invert, at };
})();
if (typeof module !== "undefined") module.exports = Align;
else self.DumpAlign = Align;
