import { loadToCanvas, canvasToBlob, detectDocument, fullCorners, warp, rotate, enhance, FILTERS } from './imgproc.js';
import { buildPdf } from './pdf.js';
import * as db from './db.js';

const $ = sel => document.querySelector(sel);
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

/** @type {{id:string, order:number, src:Blob, corners:{x:number,y:number}[], rot:number, filter:string, out?:Blob, w?:number, h?:number}[]} */
let pages = [];
const thumbs = new Map();          // id -> object URL dell'immagine elaborata
let srcCache = { id: null, canvas: null };
let warpCache = { key: null, canvas: null };

// ---------- utilità UI ----------
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  if (id === 'home') leaveSub(); else enterSub();
}

let busyCount = 0;
async function busy(text, fn) {
  busyCount++;
  $('#busy-text').textContent = text;
  $('#busy').hidden = false;
  await nextFrame();
  try { return await fn(); }
  finally { if (--busyCount === 0) $('#busy').hidden = true; }
}

let toastTimer;
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function fail(err) {
  console.error(err);
  toast('Errore: ' + (err && err.message ? err.message : err), 4000);
}

// Tasto "indietro" di Android: chiude la schermata corrente invece di uscire dall'app
let pushed = false, ignorePop = false;
function enterSub() { if (!pushed) { history.pushState({ sub: 1 }, ''); pushed = true; } }
function leaveSub() { if (pushed) { pushed = false; ignorePop = true; history.back(); } }
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  pushed = false;
  if ($('#crop').classList.contains('active')) cropCancel();
  else if ($('#edit').classList.contains('active')) advance();
  else if ($('#preview').classList.contains('active')) goHome();
});

// ---------- pagine ----------
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function getSrcCanvas(page) {
  if (srcCache.id !== page.id) srcCache = { id: page.id, canvas: await loadToCanvas(page.src) };
  return srcCache.canvas;
}

async function getWarped(page) {
  const key = page.id + JSON.stringify(page.corners) + page.rot;
  if (warpCache.key !== key) {
    const src = await getSrcCanvas(page);
    warpCache = { key, canvas: rotate(warp(src, page.corners), page.rot) };
  }
  return warpCache.canvas;
}

/** Ricalcola l'immagine finale della pagina e la salva (in coda: tocchi rapidi non si sovrappongono). */
let renderQueue = Promise.resolve();
function renderPage(page) {
  const run = renderQueue.then(() => renderPageNow(page));
  renderQueue = run.catch(() => {});
  return run;
}

async function renderPageNow(page) {
  const warped = await getWarped(page);
  const out = enhance(warped, page.filter);
  page.out = await canvasToBlob(out, 'image/jpeg', 0.92);
  page.w = out.width;
  page.h = out.height;
  if (thumbs.has(page.id)) URL.revokeObjectURL(thumbs.get(page.id));
  thumbs.set(page.id, URL.createObjectURL(page.out));
  await db.savePage(page);
}

async function createPage(file) {
  const canvas = await loadToCanvas(file);
  const src = await canvasToBlob(canvas, 'image/jpeg', 0.92);
  const page = {
    id: newId(),
    order: pages.length ? Math.max(...pages.map(p => p.order)) + 1 : 0,
    src,
    corners: detectDocument(canvas),
    rot: 0,
    filter: localStorage.getItem('lastFilter') || 'magic',
  };
  srcCache = { id: page.id, canvas };
  return page;
}

async function removePage(page) {
  pages = pages.filter(p => p !== page);
  if (thumbs.has(page.id)) URL.revokeObjectURL(thumbs.get(page.id));
  thumbs.delete(page.id);
  await db.deletePage(page.id);
}

// ---------- home ----------
function renderHome() {
  const box = $('#pages');
  box.innerHTML = '';
  pages.forEach((p, i) => {
    const el = document.createElement('div');
    el.className = 'page';
    const img = document.createElement('img');
    img.src = thumbs.get(p.id) || '';
    img.alt = `Pagina ${i + 1}`;
    img.onclick = () => openEdit(p);
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = i + 1;
    const moves = document.createElement('div');
    moves.className = 'moves';
    const left = document.createElement('button');
    left.textContent = '‹'; left.title = 'Sposta prima'; left.disabled = i === 0;
    left.onclick = () => movePage(i, -1);
    const right = document.createElement('button');
    right.textContent = '›'; right.title = 'Sposta dopo'; right.disabled = i === pages.length - 1;
    right.onclick = () => movePage(i, 1);
    moves.append(left, right);
    el.append(img, num, moves);
    box.append(el);
  });
  $('#empty').hidden = pages.length > 0;
  $('#btn-pdf').disabled = pages.length === 0;
  $('#btn-clear').hidden = $('#btn-preview').hidden = pages.length === 0;
}

async function movePage(i, dir) {
  const j = i + dir;
  [pages[i], pages[j]] = [pages[j], pages[i]];
  pages.forEach((p, k) => (p.order = k));
  renderHome();
  await Promise.all(pages.map(p => db.savePage(p)));
}

function goHome() {
  showScreen('home');
  renderHome();
}

// Foto in attesa: ognuna passa da ritaglio e anteprima prima della successiva
let queue = [], queueTotal = 0;

async function handleFiles(files) {
  files = [...files].filter(f => f.type.startsWith('image/') || !f.type);
  if (!files.length) return;
  if (!queue.length) queueTotal = 0;
  queue.push(...files);
  queueTotal += files.length;
  await nextInQueue();
}

/** Apre il ritaglio della prossima foto; a coda finita torna all'elenco. */
async function nextInQueue() {
  while (queue.length) {
    const file = queue.shift();
    try {
      const page = await busy('Caricamento…', () => createPage(file));
      openCropScreen(page, true);
      return;
    } catch (err) {
      console.error(err);
      toast(`Foto non leggibile: ${file.name}`, 4000);
    }
  }
  goHome();
}

const advance = () => nextInQueue().catch(fail);

/** Ritaglio automatico per la foto corrente e tutte quelle rimaste. */
async function autoCropAll() {
  const current = crop.page;
  current.corners = crop.corners.map(p => ({ ...p }));
  let added = 0, bad = 0;
  await busy('Elaborazione…', async () => {
    await renderPage(current);
    pages.push(current);
    crop.page = null;
    added++;
    while (queue.length) {
      $('#busy-text').textContent = `Ancora ${queue.length} foto…`;
      await nextFrame();
      try {
        const page = await createPage(queue.shift());
        await renderPage(page);
        pages.push(page);
        added++;
      } catch (err) { console.error(err); bad++; }
    }
  });
  goHome();
  toast(`Pagine aggiunte: ${added}.` + (bad ? ` Foto non leggibili: ${bad}.` : ' Tocca una pagina per correggerla.'), 4000);
}

// ---------- ritaglio ----------
const crop = { page: null, isNew: false, corners: null, img: null, view: null, drag: -1, pointer: null };
const cropCanvas = $('#crop-canvas');

function openCropScreen(page, isNew) {
  crop.page = page;
  crop.isNew = isNew;
  crop.corners = page.corners.map(p => ({ ...p }));
  crop.img = srcCache.id === page.id ? srcCache.canvas : null;
  const n = queueTotal - queue.length;
  $('#crop-title').textContent = isNew && queueTotal > 1 ? `Ritaglia ${n} di ${queueTotal}` : 'Ritaglia';
  $('#crop-cancel').textContent = isNew && queue.length ? 'Salta' : 'Annulla';
  $('#crop-all').hidden = !(isNew && queue.length);
  showScreen('crop');
  if (!crop.img) getSrcCanvas(page).then(c => { crop.img = c; drawCrop(); });
  else drawCrop();
}

function layoutCrop() {
  const dpr = window.devicePixelRatio || 1;
  const cw = cropCanvas.clientWidth, ch = cropCanvas.clientHeight;
  if (cropCanvas.width !== Math.round(cw * dpr) || cropCanvas.height !== Math.round(ch * dpr)) {
    cropCanvas.width = Math.round(cw * dpr);
    cropCanvas.height = Math.round(ch * dpr);
  }
  const pad = 28;
  const iw = crop.img.width, ih = crop.img.height;
  const s = Math.min((cw - pad * 2) / iw, (ch - pad * 2) / ih);
  crop.view = { s, ox: (cw - iw * s) / 2, oy: (ch - ih * s) / 2, dpr, iw, ih };
}

const toView = p => ({ x: crop.view.ox + p.x * crop.view.iw * crop.view.s, y: crop.view.oy + p.y * crop.view.ih * crop.view.s });

function drawCrop() {
  if (!crop.img || !$('#crop').classList.contains('active')) return;
  layoutCrop();
  const { s, ox, oy, dpr, iw, ih } = crop.view;
  const ctx = cropCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
  ctx.drawImage(crop.img, ox, oy, iw * s, ih * s);

  const q = crop.corners.map(toView);
  // oscura l'esterno del ritaglio
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, iw * s, ih * s);
  ctx.moveTo(q[0].x, q[0].y);
  for (let i = 3; i >= 1; i--) ctx.lineTo(q[i].x, q[i].y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,.5)';
  ctx.fill('evenodd');
  ctx.restore();

  ctx.beginPath();
  q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#3dbb85';
  ctx.stroke();

  q.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, crop.drag === i ? 16 : 12, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(61,187,133,.35)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3dbb85';
    ctx.stroke();
  });

  // lente d'ingrandimento mentre si trascina un angolo (il dito copre il punto)
  if (crop.drag >= 0) {
    const p = crop.corners[crop.drag];
    const vp = q[crop.drag];
    const R = 56, Z = 2.5;
    const cw = cropCanvas.clientWidth;
    const lx = vp.x < cw / 2 ? cw - R - 12 : R + 12, ly = R + 12;
    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, R, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#000';
    ctx.fillRect(lx - R, ly - R, R * 2, R * 2);
    const srcR = R / (s * Z);
    ctx.drawImage(crop.img, p.x * iw - srcR, p.y * ih - srcR, srcR * 2, srcR * 2, lx - R, ly - R, R * 2, R * 2);
    ctx.strokeStyle = '#3dbb85';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(lx - 10, ly); ctx.lineTo(lx + 10, ly);
    ctx.moveTo(lx, ly - 10); ctx.lineTo(lx, ly + 10);
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(lx, ly, R, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }
}

function pointerPos(e) {
  const r = cropCanvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

cropCanvas.addEventListener('pointerdown', e => {
  if (!crop.view) return;
  const m = pointerPos(e);
  let best = -1, bd = 48;
  crop.corners.map(toView).forEach((p, i) => {
    const d = Math.hypot(p.x - m.x, p.y - m.y);
    if (d < bd) { bd = d; best = i; }
  });
  if (best < 0) return;
  crop.drag = best;
  const p = toView(crop.corners[best]);
  crop.pointer = { dx: p.x - m.x, dy: p.y - m.y };
  cropCanvas.setPointerCapture(e.pointerId);
  drawCrop();
});
cropCanvas.addEventListener('pointermove', e => {
  if (crop.drag < 0) return;
  const m = pointerPos(e);
  const { s, ox, oy, iw, ih } = crop.view;
  const x = (m.x + crop.pointer.dx - ox) / (iw * s);
  const y = (m.y + crop.pointer.dy - oy) / (ih * s);
  crop.corners[crop.drag] = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  drawCrop();
});
const endDrag = () => { if (crop.drag >= 0) { crop.drag = -1; drawCrop(); } };
cropCanvas.addEventListener('pointerup', endDrag);
cropCanvas.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => drawCrop());

$('#crop-auto').onclick = () => { if (crop.img) { crop.corners = detectDocument(crop.img); drawCrop(); } };
$('#crop-full').onclick = () => { crop.corners = fullCorners(); drawCrop(); };

function cropCancel() {
  const { page, isNew } = crop;
  crop.page = null;
  if (isNew || !page) advance();
  else openEdit(page);
}
$('#crop-all').onclick = () => autoCropAll().catch(fail);
$('#crop-cancel').onclick = cropCancel;

$('#crop-ok').onclick = () => busy('Raddrizzo la pagina…', async () => {
  const page = crop.page;
  page.corners = crop.corners.map(p => ({ ...p }));
  await renderPage(page);
  if (crop.isNew) pages.push(page);
  crop.page = null;
  openEdit(page);
}).catch(fail);

// ---------- modifica ----------
let editPage = null;

function openEdit(page) {
  editPage = page;
  const idx = pages.indexOf(page);
  $('#edit-title').textContent = `Pagina ${idx + 1} di ${pages.length}`;
  $('#edit-img').src = thumbs.get(page.id);
  $('#edit-done').textContent = queue.length ? 'Prossima' : 'Fatto';
  renderFilters();
  showScreen('edit');
}

function renderFilters() {
  const box = $('#filters');
  box.innerHTML = '';
  FILTERS.forEach(f => {
    const b = document.createElement('button');
    b.textContent = f.label;
    b.className = editPage.filter === f.id ? 'on' : '';
    b.onclick = () => setFilter(f.id);
    box.append(b);
  });
}

async function updateEdit(text) {
  await busy(text, () => renderPage(editPage));
  $('#edit-img').src = thumbs.get(editPage.id);
  renderFilters();
}

function setFilter(id) {
  if (editPage.filter === id) return;
  editPage.filter = id;
  localStorage.setItem('lastFilter', id);
  updateEdit('Applico il filtro…').catch(fail);
}

$('#edit-rotate').onclick = () => {
  editPage.rot = (editPage.rot + 1) % 4;
  updateEdit('Ruoto…').catch(fail);
};
$('#edit-crop').onclick = () => openCropScreen(editPage, false);
$('#edit-done').onclick = advance;
$('#edit-delete').onclick = async () => {
  if (!confirm('Eliminare questa pagina?')) return;
  await removePage(editPage);
  advance();
};

// ---------- input foto ----------
function bindInput(sel) {
  const input = $(sel);
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    handleFiles(files).catch(fail);
  });
}
['#in-camera', '#in-camera-next', '#in-gallery', '#in-gallery-next'].forEach(bindInput);

$('#btn-clear').onclick = async () => {
  if (!confirm(`Eliminare tutte le ${pages.length} pagine?`)) return;
  for (const p of [...pages]) await removePage(p);
  renderHome();
};

// ---------- anteprima documento ----------
function openPreview() {
  const box = $('#sheets');
  const a4 = $('#pdf-size').value === 'a4';
  box.classList.remove('zoom');
  box.innerHTML = '';
  pages.forEach((p, i) => {
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    // stesse proporzioni della pagina nel PDF
    sheet.style.aspectRatio = !a4 ? `${p.w} / ${p.h}` : p.w > p.h ? '841.89 / 595.28' : '595.28 / 841.89';
    const img = document.createElement('img');
    img.src = thumbs.get(p.id);
    img.alt = `Pagina ${i + 1}`;
    sheet.append(img);
    sheet.onclick = e => {
      // ingrandisce attorno al punto toccato
      const r = sheet.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      box.classList.toggle('zoom');
      const n = sheet.getBoundingClientRect(), b = box.getBoundingClientRect();
      box.scrollLeft += n.left + n.width * fx - (b.left + b.width / 2);
      box.scrollTop += n.top + n.height * fy - (b.top + b.height / 2);
    };
    box.append(sheet);
  });
  $('#preview-title').textContent = `Anteprima · ${pages.length} pag.`;
  showScreen('preview');
  box.scrollTop = box.scrollLeft = 0;
}
$('#btn-preview').onclick = () => { $('#pdf-name').value = ''; openPreview(); };
$('#preview-back').onclick = goHome;
$('#preview-pdf').onclick = () => openPdf();

// ---------- PDF ----------
const dlg = $('#pdf-dialog');
let pdfFile = null;
let pdfBuildId = 0;

function defaultName() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `Scansione ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`;
}

function fileName() {
  const raw = $('#pdf-name').value.trim() || defaultName();
  return raw.replace(/[\\/:*?"<>|]+/g, '-').replace(/\.pdf$/i, '') + '.pdf';
}

async function reencode(page, quality) {
  const c = await loadToCanvas(page.out, 1e9);
  const blob = await canvasToBlob(c, 'image/jpeg', quality);
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height };
}

/** Prepara il PDF in anticipo: la condivisione deve partire subito dal tocco dell'utente. */
async function preparePdf() {
  const id = ++pdfBuildId;
  pdfFile = null;
  $('#pdf-share').disabled = $('#pdf-download').disabled = true;
  $('#pdf-info').textContent = 'Preparazione PDF…';
  const quality = parseFloat($('#pdf-quality').value);
  const images = [];
  for (const p of pages) {
    images.push(await reencode(p, quality));
    if (id !== pdfBuildId) return;
  }
  const name = fileName();
  const blob = buildPdf(images, { pageSize: $('#pdf-size').value, title: name.replace(/\.pdf$/, '') });
  if (id !== pdfBuildId) return;
  pdfFile = new File([blob], name, { type: 'application/pdf' });
  const mb = blob.size / 1048576;
  $('#pdf-info').textContent = `${pages.length} ${pages.length === 1 ? 'pagina' : 'pagine'} · ${mb >= 1 ? mb.toFixed(1) + ' MB' : Math.round(blob.size / 1024) + ' KB'}`;
  $('#pdf-share').disabled = $('#pdf-download').disabled = false;
}

function currentFile() {
  // il nome può essere cambiato dopo la preparazione: non serve rigenerare il contenuto
  const name = fileName();
  return pdfFile.name === name ? pdfFile : new File([pdfFile], name, { type: 'application/pdf' });
}

function openPdf() {
  if (!$('#pdf-name').value.trim()) $('#pdf-name').value = defaultName();
  dlg.showModal();
  preparePdf().catch(fail);
}
$('#btn-pdf').onclick = () => { $('#pdf-name').value = ''; openPdf(); };
$('#pdf-preview').onclick = () => { dlg.close(); openPreview(); };
$('#pdf-size').onchange = () => preparePdf().catch(fail);
$('#pdf-quality').onchange = () => preparePdf().catch(fail);

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

$('#pdf-download').onclick = e => {
  e.preventDefault();
  if (!pdfFile) return;
  download(currentFile());
  dlg.close();
};

$('#pdf-share').onclick = async e => {
  e.preventDefault();
  if (!pdfFile) return;
  const file = currentFile();
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      dlg.close();
    } catch (err) {
      if (err.name !== 'AbortError') fail(err);
    }
  } else {
    download(file);
    dlg.close();
    toast('Condivisione non supportata qui: PDF salvato nei download.');
  }
};

// ---------- avvio ----------
async function init() {
  try {
    pages = await db.loadPages();
    for (const p of pages) if (p.out) thumbs.set(p.id, URL.createObjectURL(p.out));
    pages = pages.filter(p => p.out);
  } catch (err) {
    fail(err);
  }
  renderHome();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();
