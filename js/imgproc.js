// Elaborazione immagine: caricamento, rilevamento bordi, correzione prospettiva, filtri.
// Nessuna dipendenza esterna.

export const MAX_SIDE = 2200; // lato massimo delle immagini lavorate (bilancia qualità e memoria)

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Carica un File/Blob immagine in un canvas, ridimensionato a MAX_SIDE e con l'orientamento EXIF applicato. */
export async function loadToCanvas(blob, maxSide = MAX_SIDE) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    bmp = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(blob);
    });
  }
  const w = bmp.width, h = bmp.height;
  const s = Math.min(1, maxSide / Math.max(w, h));
  const c = makeCanvas(w * s, h * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  return c;
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.9) {
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('toBlob fallito'))), type, quality));
}

const DEFAULT_CORNERS = [
  { x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 },
  { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 },
];

export function fullCorners() {
  return [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
}

/**
 * Rilevamento automatico del foglio: soglia di Otsu su versione ridotta,
 * componente connessa chiara più grande, poi i 4 punti estremi.
 * Restituisce angoli normalizzati (0..1) in ordine TL, TR, BR, BL.
 */
export function detectDocument(canvas) {
  const S = 256;
  const s = S / Math.max(canvas.width, canvas.height);
  const w = Math.max(8, Math.round(canvas.width * s));
  const h = Math.max(8, Math.round(canvas.height * s));
  const small = makeCanvas(w, h);
  const sctx = small.getContext('2d');
  sctx.filter = 'blur(2px)';
  sctx.drawImage(canvas, 0, 0, w, h);
  const d = sctx.getImageData(0, 0, w, h).data;

  const gray = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const g = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
    gray[i] = g;
    hist[g]++;
  }
  const t = otsu(hist, gray.length);

  // componente connessa più grande sopra soglia
  const label = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let best = -1, bestSize = 0, bestId = -1, id = 0;
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] <= t || label[i] !== -1) continue;
    let sp = 0, size = 0;
    stack[sp++] = i;
    label[i] = id;
    while (sp) {
      const k = stack[--sp];
      size++;
      const x = k % w, y = (k / w) | 0;
      if (x > 0 && gray[k - 1] > t && label[k - 1] === -1) { label[k - 1] = id; stack[sp++] = k - 1; }
      if (x < w - 1 && gray[k + 1] > t && label[k + 1] === -1) { label[k + 1] = id; stack[sp++] = k + 1; }
      if (y > 0 && gray[k - w] > t && label[k - w] === -1) { label[k - w] = id; stack[sp++] = k - w; }
      if (y < h - 1 && gray[k + w] > t && label[k + w] === -1) { label[k + w] = id; stack[sp++] = k + w; }
    }
    if (size > bestSize) { bestSize = size; bestId = id; best = i; }
    id++;
  }
  const ratio = bestSize / (w * h);
  if (best < 0 || ratio < 0.15 || ratio > 0.97) return DEFAULT_CORNERS.map(p => ({ ...p }));

  let tl, tr, br, bl;
  let mTL = Infinity, mTR = -Infinity, mBR = -Infinity, mBL = -Infinity;
  for (let i = 0; i < label.length; i++) {
    if (label[i] !== bestId) continue;
    const x = i % w, y = (i / w) | 0;
    if (x + y < mTL) { mTL = x + y; tl = { x, y }; }
    if (x - y > mTR) { mTR = x - y; tr = { x, y }; }
    if (x + y > mBR) { mBR = x + y; br = { x, y }; }
    if (y - x > mBL) { mBL = y - x; bl = { x, y }; }
  }
  const quad = [tl, tr, br, bl].map(p => ({ x: (p.x + 0.5) / w, y: (p.y + 0.5) / h }));
  // area del quadrilatero troppo piccola = rilevamento poco affidabile
  if (polyArea(quad) < 0.12) return DEFAULT_CORNERS.map(p => ({ ...p }));
  return quad;
}

function polyArea(q) {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const p = q[i], n = q[(i + 1) % q.length];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

function otsu(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, max = 0, thr = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > max) { max = between; thr = i; }
  }
  return thr;
}

/** Omografia che porta il rettangolo (0,0)-(W,H) sul quadrilatero src (TL,TR,BR,BL, in pixel). */
function homography(W, H, src) {
  const dst = [[0, 0], [W, 0], [W, H], [0, H]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i], { x, y } = src[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  return solve(A, b);
}

function solve(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Raddrizza il quadrilatero (angoli normalizzati) in un rettangolo. */
export function warp(canvas, cornersNorm) {
  const W0 = canvas.width, H0 = canvas.height;
  const q = cornersNorm.map(p => ({ x: p.x * W0, y: p.y * H0 }));
  const isFull = cornersNorm.every((p, i) => {
    const f = fullCorners()[i];
    return Math.abs(p.x - f.x) < 1e-3 && Math.abs(p.y - f.y) < 1e-3;
  });
  if (isFull) {
    const c = makeCanvas(W0, H0);
    c.getContext('2d').drawImage(canvas, 0, 0);
    return c;
  }
  let W = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2])));
  let H = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
  const s = Math.min(1, MAX_SIDE / Math.max(W, H));
  W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));

  const h = homography(W, H, q);
  const src = canvas.getContext('2d').getImageData(0, 0, W0, H0).data;
  const out = makeCanvas(W, H);
  const octx = out.getContext('2d');
  const img = octx.createImageData(W, H);
  const o = img.data;
  const maxX = W0 - 1, maxY = H0 - 1;
  let p = 0;
  for (let v = 0; v < H; v++) {
    const vy = v + 0.5;
    for (let u = 0; u < W; u++, p += 4) {
      const ux = u + 0.5;
      const den = h[6] * ux + h[7] * vy + 1;
      let x = (h[0] * ux + h[1] * vy + h[2]) / den - 0.5;
      let y = (h[3] * ux + h[4] * vy + h[5]) / den - 0.5;
      if (x < 0) x = 0; else if (x > maxX) x = maxX;
      if (y < 0) y = 0; else if (y > maxY) y = maxY;
      const x0 = x | 0, y0 = y | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0, y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = x - x0, fy = y - y0;
      const i00 = (y0 * W0 + x0) * 4, i10 = (y0 * W0 + x1) * 4;
      const i01 = (y1 * W0 + x0) * 4, i11 = (y1 * W0 + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        o[p + c] = top + (bot - top) * fy;
      }
      o[p + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/** Ruota di quarti di giro (0..3, in senso orario). */
export function rotate(canvas, quarters) {
  const q = ((quarters % 4) + 4) % 4;
  if (!q) return canvas;
  const swap = q % 2 === 1;
  const out = makeCanvas(swap ? canvas.height : canvas.width, swap ? canvas.width : canvas.height);
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(q * Math.PI / 2);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/**
 * Stima lo sfondo (illuminazione) dell'immagine: riduzione, dilatazione (rimuove il testo), sfocatura, ingrandimento.
 * Restituisce i dati RGBA alla piena risoluzione.
 */
function backgroundMap(canvas) {
  const W = canvas.width, H = canvas.height;
  const cells = 48;
  const s = cells / Math.max(W, H);
  const w = Math.max(4, Math.round(W * s)), h = Math.max(4, Math.round(H * s));
  const small = makeCanvas(w, h);
  const sctx = small.getContext('2d');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(canvas, 0, 0, w, h);
  const img = sctx.getImageData(0, 0, w, h);
  const a = img.data;
  const tmp = new Uint8ClampedArray(a.length);
  const R = 2;
  // dilatazione (massimo locale) separabile: orizzontale poi verticale
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let m = 0;
    for (let k = -R; k <= R; k++) {
      const xx = Math.min(w - 1, Math.max(0, x + k));
      const v = a[(y * w + xx) * 4 + c];
      if (v > m) m = v;
    }
    tmp[(y * w + x) * 4 + c] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let m = 0;
    for (let k = -R; k <= R; k++) {
      const yy = Math.min(h - 1, Math.max(0, y + k));
      const v = tmp[(yy * w + x) * 4 + c];
      if (v > m) m = v;
    }
    a[(y * w + x) * 4 + c] = m;
  }
  sctx.putImageData(img, 0, 0);
  const blurred = makeCanvas(w, h);
  const bctx = blurred.getContext('2d');
  bctx.filter = 'blur(2px)';
  bctx.drawImage(small, 0, 0);
  const big = makeCanvas(W, H);
  const gctx = big.getContext('2d');
  gctx.imageSmoothingQuality = 'high';
  gctx.drawImage(blurred, 0, 0, W, H);
  return gctx.getImageData(0, 0, W, H).data;
}

export const FILTERS = [
  { id: 'magic', label: 'Migliorata' },
  { id: 'original', label: 'Originale' },
  { id: 'gray', label: 'Grigi' },
  { id: 'bw', label: 'B/N' },
];

/** Applica il filtro scelto e restituisce un nuovo canvas. */
export function enhance(canvas, mode) {
  const W = canvas.width, H = canvas.height;
  const out = makeCanvas(W, H);
  const ctx = out.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  if (mode === 'original') return out;

  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const bg = backgroundMap(canvas);
  const n = W * H;

  // 1) normalizzazione illuminazione: pixel / sfondo
  if (mode === 'magic') {
    for (let p = 0; p < n * 4; p += 4) {
      for (let c = 0; c < 3; c++) {
        const b = Math.max(bg[p + c], 40);
        d[p + c] = Math.min(255, (d[p + c] / b) * 255);
      }
    }
    // livelli: punto del nero al 1% più scuro, leggero aumento di saturazione
    const hist = new Uint32Array(256);
    for (let p = 0; p < n * 4; p += 4) hist[(d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8]++;
    const black = Math.min(percentile(hist, n, 0.01), 90);
    const white = 245;
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      const v = Math.max(0, Math.min(1, (i - black) / (white - black)));
      lut[i] = 255 * Math.pow(v, 1.15); // gamma leggermente > 1 per scurire il testo
    }
    for (let p = 0; p < n * 4; p += 4) {
      const r = lut[d[p]], g = lut[d[p + 1]], b = lut[d[p + 2]];
      const l = (r * 77 + g * 150 + b * 29) >> 8;
      const sat = 1.25;
      d[p] = l + (r - l) * sat;
      d[p + 1] = l + (g - l) * sat;
      d[p + 2] = l + (b - l) * sat;
    }
  } else {
    // grigi / B/N: normalizza sulla luminanza
    const g = new Uint8ClampedArray(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const l = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
      const lb = Math.max((bg[p] * 77 + bg[p + 1] * 150 + bg[p + 2] * 29) >> 8, 40);
      g[i] = Math.min(255, (l / lb) * 255);
    }
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) hist[g[i]]++;
    let lut;
    if (mode === 'bw') {
      const t = Math.max(140, Math.min(225, otsu(hist, n) + 10));
      lut = new Uint8ClampedArray(256);
      // soglia "morbida" su 2 livelli per bordi meno seghettati
      for (let i = 0; i < 256; i++) lut[i] = i < t - 12 ? 0 : i > t + 12 ? 255 : ((i - (t - 12)) / 24) * 255;
    } else {
      const black = Math.min(percentile(hist, n, 0.01), 90), white = 245;
      lut = new Uint8ClampedArray(256);
      for (let i = 0; i < 256; i++) {
        const v = Math.max(0, Math.min(1, (i - black) / (white - black)));
        lut[i] = 255 * Math.pow(v, 1.2);
      }
    }
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const v = lut[g[i]];
      d[p] = d[p + 1] = d[p + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

function percentile(hist, total, q) {
  const target = total * q;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}
