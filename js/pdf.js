// Generatore PDF minimale: una pagina per immagine JPEG (filtro DCTDecode). Nessuna dipendenza.

const A4 = { w: 595.28, h: 841.89 }; // punti tipografici

/**
 * @param {{bytes: Uint8Array, width: number, height: number}[]} images JPEG già codificati
 * @param {{pageSize?: 'a4'|'fit', margin?: number, title?: string}} opts
 * @returns {Blob} application/pdf
 */
export function buildPdf(images, opts = {}) {
  const pageSize = opts.pageSize || 'a4';
  const margin = opts.margin ?? 0;
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (data) => {
    const b = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(b);
    pos += b.length;
  };
  const startObj = (n) => { offsets[n] = pos; push(`${n} 0 obj\n`); };

  push('%PDF-1.4\n'); // header
  push(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])); // commento binario

  const nPages = images.length;
  // numerazione oggetti: 1 Catalog, 2 Pages, 3 Info, poi per pagina: Page, Contents, Image
  const pageObj = i => 4 + i * 3;
  const kids = images.map((_, i) => `${pageObj(i)} 0 R`).join(' ');

  startObj(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  startObj(2); push(`<< /Type /Pages /Kids [${kids}] /Count ${nPages} >>\nendobj\n`);
  const title = pdfString(opts.title || 'Scansione');
  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  const date = `D:${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  startObj(3); push(`<< /Title ${title} /Producer (No-Ads Scanner) /CreationDate (${date}) >>\nendobj\n`);

  images.forEach((img, i) => {
    let pw, ph;
    if (pageSize === 'fit') {
      // larghezza A4, altezza proporzionale all'immagine
      pw = A4.w;
      ph = A4.w * img.height / img.width;
    } else {
      const landscape = img.width > img.height;
      pw = landscape ? A4.h : A4.w;
      ph = landscape ? A4.w : A4.h;
    }
    const aw = pw - margin * 2, ah = ph - margin * 2;
    const s = Math.min(aw / img.width, ah / img.height);
    const dw = img.width * s, dh = img.height * s;
    const dx = (pw - dw) / 2, dy = (ph - dh) / 2;
    const n = pageObj(i);
    const content = `q\n${f(dw)} 0 0 ${f(dh)} ${f(dx)} ${f(dy)} cm\n/Im0 Do\nQ\n`;

    startObj(n);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pw)} ${f(ph)}] ` +
      `/Resources << /XObject << /Im0 ${n + 2} 0 R >> /ProcSet [/PDF /ImageC] >> /Contents ${n + 1} 0 R >>\nendobj\n`);
    startObj(n + 1);
    push(`<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream\nendobj\n`);
    startObj(n + 2);
    push(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`);
    push(img.bytes);
    push('\nendstream\nendobj\n');
  });

  const total = 4 + nPages * 3;
  const xrefPos = pos;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

const f = n => (Math.round(n * 100) / 100).toString();

// Stringa PDF in UTF-16BE (supporta accenti) codificata in esadecimale
function pdfString(s) {
  let hex = 'FEFF';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) continue;
    hex += cp.toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}
