/* pipeline.js — image preprocessing + error-flagging.
   Direct port of the algorithms measured in the container test harness
   (see TESTS.md). Works on ImageData in the main thread or a worker. */
"use strict";

/* ---------- perspective correction ---------- */
// Solve homography mapping quad (4 [x,y] pts, TL TR BR BL) -> rect (w,h)
function homography(quad, w, h) {
  const dst = [[0, 0], [w, 0], [w, h], [0, h]];
  // build 8x9 system; solve with Gaussian elimination for H (h33=1)
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = quad[i];
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v, x]);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v, y]);
  }
  const M = A.map(r => r.slice());
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c || Math.abs(M[c][c]) < 1e-12) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const hv = new Float64Array(9);
  for (let i = 0; i < 8; i++) hv[i] = M[i][8] / M[i][i];
  hv[8] = 1;
  return hv; // maps output(x,y) -> input via inverse below
}

// Warp gray Float32 image (w0,h0) so that quad becomes the full (w,h) rect.
function warpPerspectiveGray(src, w0, h0, quad, w, h) {
  const H = homography(quad, w, h); // dst->? we built dst=rect,u=quad => x_rect = H * quad. We need inverse: rect->photo. Build the other way:
  const Hinv = homographyInverse(quad, w, h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Hinv[6] * x + Hinv[7] * y + Hinv[8];
      const sx = (Hinv[0] * x + Hinv[1] * y + Hinv[2]) / d;
      const sy = (Hinv[3] * x + Hinv[4] * y + Hinv[5]) / d;
      out[y * w + x] = bilinear(src, w0, h0, sx, sy, 245);
    }
  }
  return out;
}
function homographyInverse(quad, w, h) {
  // homography from rect(w,h) -> quad, i.e. sample source at H*(x,y)
  const src = [[0, 0], [w, 0], [w, h], [0, h]];
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i], [x, y] = quad[i];
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v, x]);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v, y]);
  }
  const M = A.map(r => r.slice());
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c || Math.abs(M[c][c]) < 1e-12) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= 8; k++) M[r][k] -= f * M[c][k];
    }
  }
  const hv = new Float64Array(9);
  for (let i = 0; i < 8; i++) hv[i] = M[i][8] / M[i][i];
  hv[8] = 1;
  return hv;
}
function bilinear(a, w, h, x, y, bg) {
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return bg;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const i = y0 * w + x0;
  return a[i] * (1 - fx) * (1 - fy) + a[i + 1] * fx * (1 - fy) +
         a[i + w] * (1 - fx) * fy + a[i + w + 1] * fx * fy;
}

/* ---------- lighting normalization (background division) ---------- */
// Estimate background: downscale 1/8, morphological close (kills text), big blur, upscale, divide.
function normalizeLighting(gray, w, h) {
  const s = 8, sw = Math.ceil(w / s), sh = Math.ceil(h / s);
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      let m = 0, c = 0;
      for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
        const yy = y * s + dy, xx = x * s + dx;
        if (yy < h && xx < w) { m += gray[yy * w + xx]; c++; }
      }
      small[y * sw + x] = m / c;
    }
  let bg = maxFilter(small, sw, sh, 3);        // dilate (close pt 1)
  bg = minFilter(bg, sw, sh, 3);               // erode  (close pt 2)
  bg = boxBlur(bg, sw, sh, 10); bg = boxBlur(bg, sw, sh, 10);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const b = bilinear(bg, sw, sh, Math.min(x / s, sw - 1.001), Math.min(y / s, sh - 1.001), 235);
      out[y * w + x] = Math.max(0, Math.min(255, gray[y * w + x] / Math.max(b, 1) * 235));
    }
  return contrastStretch(out, w, h);
}
function sepFilter(a, w, h, r, op) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = a[y * w + x];
    for (let d = -r; d <= r; d++) {
      const xx = Math.min(w - 1, Math.max(0, x + d));
      v = op(v, a[y * w + xx]);
    }
    t[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = t[y * w + x];
    for (let d = -r; d <= r; d++) {
      const yy = Math.min(h - 1, Math.max(0, y + d));
      v = op(v, t[yy * w + x]);
    }
    o[y * w + x] = v;
  }
  return o;
}
const maxFilter = (a, w, h, r) => sepFilter(a, w, h, r, Math.max);
const minFilter = (a, w, h, r) => sepFilter(a, w, h, r, Math.min);
function boxBlur(a, w, h, r) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h), n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += a[y * w + Math.min(w - 1, Math.max(0, d))];
    for (let x = 0; x < w; x++) {
      t[y * w + x] = s / n;
      const add = Math.min(w - 1, x + r + 1), sub = Math.max(0, x - r);
      s += a[y * w + add] - a[y * w + sub];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += t[Math.min(h - 1, Math.max(0, d)) * w + x];
    for (let y = 0; y < h; y++) {
      o[y * w + x] = s / n;
      const add = Math.min(h - 1, y + r + 1), sub = Math.max(0, y - r);
      s += t[add * w + x] - t[sub * w + x];
    }
  }
  return o;
}
function contrastStretch(a, w, h) {
  const hist = new Float64Array(256);
  for (let i = 0; i < a.length; i++) hist[Math.min(255, Math.max(0, a[i] | 0))]++;
  let lo = 0, hi = 255, acc = 0, n = a.length;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * 0.02) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * 0.02) { hi = i; break; } }
  const sc = 255 / Math.max(hi - lo, 1);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, (a[i] - lo) * sc));
  return out;
}

/* ---------- per-line baseline dewarp (measured 83.5%→100% on curved test page) ---------- */
function otsu(a) {
  const hist = new Float64Array(256);
  for (let i = 0; i < a.length; i++) hist[a[i] | 0]++;
  let sum = 0, n = a.length;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wb += hist[t]; if (!wb) continue;
    const wf = n - wb; if (!wf) break;
    sb += t * hist[t];
    const mb = sb / wb, mf = (sum - sb) / wf, v = wb * wf * (mb - mf) ** 2;
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}
function dewarpLines(gray, w, h) {
  const thr = otsu(gray);
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) bin[i] = gray[i] < thr ? 1 : 0;
  // horizontal dilation to merge words into line blobs (at 1/2 scale for speed)
  const s = 2, sw = w >> 1, sh = h >> 1;
  const sb = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++)
    sb[y * sw + x] = bin[(y * 2) * w + x * 2] | bin[(y * 2 + 1) * w + x * 2] | bin[(y * 2) * w + x * 2 + 1];
  const dil = dilateRect(sb, sw, sh, 15, 2); // ~61x5 at full res
  // connected components (BFS)
  const lab = new Int32Array(sw * sh);
  let nlab = 0;
  const stack = new Int32Array(sw * sh);
  const comps = [];
  for (let i = 0; i < sw * sh; i++) {
    if (!dil[i] || lab[i]) continue;
    nlab++;
    let sp = 0; stack[sp++] = i; lab[i] = nlab;
    let minx = sw, maxx = 0, miny = sh, maxy = 0, area = 0;
    while (sp) {
      const p = stack[--sp], py = (p / sw) | 0, px = p % sw;
      area++;
      if (px < minx) minx = px; if (px > maxx) maxx = px;
      if (py < miny) miny = py; if (py > maxy) maxy = py;
      const nb = [p - 1, p + 1, p - sw, p + sw];
      for (const q of nb) {
        if (q < 0 || q >= sw * sh) continue;
        const qx = q % sw;
        if (Math.abs(qx - px) > 1) continue;
        if (dil[q] && !lab[q]) { lab[q] = nlab; stack[sp++] = q; }
      }
    }
    comps.push({ id: nlab, minx, maxx, miny, maxy, area });
  }
  // keep long line-like blobs; sample per-column ink centroid within blob
  const lines = [];
  for (const c of comps) {
    const bw = c.maxx - c.minx, bh = c.maxy - c.miny;
    if (bw < sw * 0.25 || bh > 100) continue;
    const xs = [], ys = [];
    for (let cx = c.minx; cx <= c.maxx; cx += 10) {
      let m = 0, my = 0;
      for (let cy = c.miny; cy <= c.maxy; cy++) {
        if (lab[cy * sw + cx] === c.id && sb[cy * sw + cx]) { m++; my += cy; }
      }
      if (m > 0) { xs.push(cx * s); ys.push((my / m) * s); }
    }
    if (xs.length >= 6) {
      const coef = polyfit2(xs, ys);
      const mid = coef[0] + coef[1] * (w / 2) + coef[2] * (w / 2) ** 2;
      lines.push({ mid, coef });
    }
  }
  if (lines.length < 3) return { img: gray, applied: false };
  lines.sort((a, b) => a.mid - b.mid);
  // displacement field: for each x, interpolate shift over y between line anchors
  const L = lines.length;
  const out = new Float32Array(w * h);
  const ay = new Float64Array(L), ash = new Float64Array(L);
  for (let x = 0; x < w; x++) {
    for (let i = 0; i < L; i++) {
      const c = lines[i].coef;
      const cy = c[0] + c[1] * x + c[2] * x * x;
      ay[i] = cy; ash[i] = cy - lines[i].mid;
    }
    for (let y = 0; y < h; y++) {
      let sh_;
      if (y <= ay[0]) sh_ = ash[0];
      else if (y >= ay[L - 1]) sh_ = ash[L - 1];
      else {
        let i = 0;
        while (i < L - 1 && ay[i + 1] < y) i++;
        const t = (y - ay[i]) / Math.max(ay[i + 1] - ay[i], 1e-6);
        sh_ = ash[i] * (1 - t) + ash[i + 1] * t;
      }
      out[y * w + x] = bilinear(gray, w, h, x, y + sh_, 245);
    }
  }
  return { img: out, applied: true };
}
function dilateRect(a, w, h, rx, ry) {
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let cnt = 0;
    for (let d = -rx; d <= rx; d++) cnt += a[y * w + Math.min(w - 1, Math.max(0, d))];
    for (let x = 0; x < w; x++) {
      t[y * w + x] = cnt > 0 ? 1 : 0;
      const add = Math.min(w - 1, x + rx + 1), sub = Math.max(0, x - rx);
      cnt += a[y * w + add] - a[y * w + sub];
    }
  }
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let d = -ry; d <= ry; d++) cnt += t[Math.min(h - 1, Math.max(0, d)) * w + x];
    for (let y = 0; y < h; y++) {
      o[y * w + x] = cnt > 0 ? 1 : 0;
      const add = Math.min(h - 1, y + ry + 1), sub = Math.max(0, y - ry);
      cnt += t[add * w + x] - t[sub * w + x];
    }
  }
  return o;
}
function polyfit2(xs, ys) {
  // least squares quadratic via normal equations (3x3)
  let s0 = xs.length, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i], y = ys[i], x2 = x * x;
    s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2;
    t0 += y; t1 += x * y; t2 += x2 * y;
  }
  const M = [[s0, s1, s2, t0], [s1, s2, s3, t1], [s2, s3, s4, t2]];
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= 3; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

/* ---------- full pipeline ---------- */
// imageData: RGBA ImageData of the photo. quad: 4 corners or null. opts.dewarp bool.
function preprocessImage(imageData, quad, opts = {}) {
  const { width: w0, height: h0, data } = imageData;
  let gray = new Float32Array(w0 * h0);
  for (let i = 0, j = 0; i < data.length; i += 4, j++)
    gray[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  let w = w0, h = h0;
  if (quad) {
    // output size from quad geometry, capped for speed/memory
    const dx = Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]);
    const dy = Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]);
    const cap = 2200;
    const scale = Math.min(1, cap / Math.max(dx, dy));
    w = Math.round(dx * scale); h = Math.round(dy * scale);
    gray = warpPerspectiveGray(gray, w0, h0, quad, w, h);
  }
  gray = normalizeLighting(gray, w, h);
  let dewarpApplied = false;
  if (opts.dewarp) {
    const r = dewarpLines(gray, w, h);
    gray = r.img; dewarpApplied = r.applied;
  }
  const out = new ImageData(w, h);
  for (let j = 0; j < gray.length; j++) {
    const v = gray[j] | 0, k = j * 4;
    out.data[k] = out.data[k + 1] = out.data[k + 2] = v; out.data[k + 3] = 255;
  }
  return { imageData: out, dewarpApplied };
}

/* ---------- error flagging (measured: catches ~74–90% of errors on degraded
   pages; valid-word substitutions are NOT catchable — that is why originals
   are retained) ---------- */
const SHORT_OK = new Set(["a","i","an","as","at","be","by","do","go","he","if","in","is","it","me","my","no","of","on","or","so","to","up","us","we"]);
function flagWords(words, dict, confThr = 80) {
  // words: [{text, confidence}] ; dict: Set of lowercase words
  const flags = words.map(() => null);
  const clean = words.map(wd => (wd.text || "").replace(/[^\w']/g, "").toLowerCase());
  const inDict = t => {
    const b = t.replace(/^'+|'+$/g, "");
    if (!b) return true;
    if (/\d/.test(b)) return true; // numbers: don't flag
    return dict.has(b) || (b.endsWith("'s") && dict.has(b.slice(0, -2))) ||
           (b.endsWith("s") && dict.has(b.slice(0, -1)));
  };
  words.forEach((wd, i) => {
    const t = clean[i];
    if (!t) return;
    if (wd.confidence < confThr) flags[i] = "lowconf";
    else if (!inDict(t)) flags[i] = "nodict";
    else if (t.length <= 2 && !SHORT_OK.has(t)) flags[i] = "fragment";
  });
  words.forEach((wd, i) => {  // neighbor rule
    if (flags[i] === "lowconf") {
      if (i > 0 && !flags[i - 1]) flags[i - 1] = "neighbor";
      if (i + 1 < words.length && !flags[i + 1]) flags[i + 1] = "neighbor";
    }
  });
  return flags;
}

/* ---------- structure detection ----------
   Headings: line height >= 1.35x page median AND <= 7 words (tested indirectly
   via layout heuristics; treat as assistive, always reviewable).
   Bold/italic: NOT reliably reported by Tesseract 5's LSTM engine — we do not
   claim to detect them. Ink-density bold guess is available but off by default
   and labeled experimental in the UI. */
function detectStructure(tesseractData) {
  const paras = [];
  const lineHeights = [];
  const blocks = tesseractData.blocks || [];
  for (const b of blocks) for (const p of (b.paragraphs || []))
    for (const l of (p.lines || []))
      if (l.words && l.words.length) lineHeights.push(l.bbox.y1 - l.bbox.y0);
  lineHeights.sort((a, b) => a - b);
  const med = lineHeights[(lineHeights.length / 2) | 0] || 1;
  for (const b of blocks) {
    for (const p of (b.paragraphs || [])) {
      const lines = (p.lines || []).filter(l => l.words && l.words.length);
      if (!lines.length) continue;
      const words = [];
      for (const l of lines) {
        for (let i = 0; i < l.words.length; i++) {
          const w = l.words[i];
          words.push({ text: w.text, confidence: w.confidence, bbox: w.bbox,
                       lineEnd: i === l.words.length - 1 });
        }
      }
      const avgH = lines.reduce((s, l) => s + (l.bbox.y1 - l.bbox.y0), 0) / lines.length;
      const isHeading = avgH >= 1.35 * med && words.length <= 7;
      paras.push({ type: isHeading ? "heading" : "body", words });
    }
  }
  // join hyphenated line breaks: "har-" + "bour" -> "harbour"
  for (const p of paras) {
    for (let i = 0; i < p.words.length - 1; i++) {
      const w = p.words[i];
      if (w.lineEnd && /[-‐]$/.test(w.text)) {
        w.text = w.text.replace(/[-‐]$/, "") + p.words[i + 1].text;
        w.confidence = Math.min(w.confidence, p.words[i + 1].confidence);
        w.bbox2 = p.words[i + 1].bbox; // second fragment location (for PDF layer)
        p.words.splice(i + 1, 1);
      }
    }
  }
  return { paras, medianLineHeight: med };
}

if (typeof module !== "undefined") {
  module.exports = { preprocessImage, flagWords, detectStructure, homographyInverse,
                     warpPerspectiveGray, normalizeLighting, dewarpLines, otsu };
}
