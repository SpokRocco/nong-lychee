import { unzipSync } from 'fflate';

export interface ParsedUpload {
  fileName: string;
  mimeType: string;
  fileSize: number;
  text: string;
  /** true เมื่อไฟล์เป็นรูปภาพหรือ PDF สแกนที่ต้องใช้ Gemini Vision อ่านข้อความ */
  needsVisionOcr: boolean;
  base64?: string;
}

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const TEXT_EXTS = /\.(txt|md|markdown|csv|tsv|json|html|htm|log)$/i;

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function extractWordXmlText(xml: string): string {
  // รองรับทั้งในเบราว์เซอร์ (DOMParser) และสภาพแวดล้อมเทสต์แบบ pure JS
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const paras = Array.from(doc.getElementsByTagNameNS('*', 'p'));
    if (paras.length > 0) {
      const lines: string[] = [];
      for (const p of paras) {
        const parts: string[] = [];
        const walk = (node: Element) => {
          const local = node.localName;
          if (local === 't') parts.push(node.textContent ?? '');
          else if (local === 'tab') parts.push(' ');
          else if (local === 'br' || local === 'cr') parts.push('\n');
          for (let i = 0; i < node.children.length; i++) walk(node.children[i]);
        };
        walk(p);
        const line = parts.join('').replace(/[ \t]+/g, ' ').trim();
        if (line) lines.push(line);
      }
      return lines.join('\n');
    }
  }
  return decodeXmlEntities(
    xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:(tab|br|cr)[^>]*\/>/g, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** อ่านข้อความจากไฟล์ Word (.docx) ด้วย fflate โดยตรง รองรับภาษาไทย UTF-8 */
export function parseDocxBytes(bytes: Uint8Array): string {
  const files = unzipSync(bytes);
  const decoder = new TextDecoder('utf-8');
  const names = Object.keys(files)
    .filter((k) => /^word\/(document|header\d*|footer\d*)\.xml$/i.test(k))
    .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
  if (names.length === 0) throw new Error('ไม่พบเนื้อหาเอกสารในไฟล์ .docx');
  return names
    .map((n) => extractWordXmlText(decoder.decode(files[n])))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

export function normalizePlainText(raw: string, ext: string): string {
  const lower = ext.toLowerCase();
  if (lower.endsWith('.json')) {
    try {
      const obj = JSON.parse(raw);
      return JSON.stringify(obj, null, 2);
    } catch {
      return raw;
    }
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return decodeXmlEntities(
      raw
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<\/(p|div|li|tr|h[1-6]|br)>/gi, '\n')
        .replace(/<[^>]+>/g, ' '),
    )
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  return raw.replace(/\r/g, '').trim();
}

export function chunkDocumentText(text: string, size = 1200, overlap = 150): string[] {
  const clean = text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const brk = Math.max(clean.lastIndexOf('\n', end), clean.lastIndexOf(' ', end));
      if (brk > start + size * 0.6) end = brk;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = end - overlap;
  }
  return chunks;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const [pdfjs, workerMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const lines = tc.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (lines) pages.push(lines);
  }
  return pages.join('\n\n').trim();
}

export async function parseUploadedFile(file: File): Promise<ParsedUpload> {
  const fileName = file.name || 'document';
  const lower = fileName.toLowerCase();
  const mimeType =
    file.type ||
    (lower.endsWith('.pdf')
      ? 'application/pdf'
      : lower.endsWith('.docx')
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'text/plain');
  const buf = new Uint8Array(await file.arrayBuffer());

  if (IMAGE_MIMES.has(mimeType) || /\.(png|jpe?g|webp)$/i.test(lower)) {
    const resolvedMime = IMAGE_MIMES.has(mimeType)
      ? mimeType
      : lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg';
    return {
      fileName,
      mimeType: resolvedMime,
      fileSize: file.size,
      text: '',
      needsVisionOcr: true,
      base64: bytesToBase64(buf),
    };
  }

  if (lower.endsWith('.docx') || mimeType.includes('wordprocessingml')) {
    const text = parseDocxBytes(buf);
    return { fileName, mimeType, fileSize: file.size, text, needsVisionOcr: false };
  }

  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
    let text = '';
    try {
      text = await extractPdfText(buf);
    } catch (e) {
      console.warn('pdf text extract failed, may try vision OCR', e);
    }
    if (text.length >= 25) {
      return { fileName, mimeType: 'application/pdf', fileSize: file.size, text, needsVisionOcr: false };
    }
    // PDF สแกนภาพ → ส่งต่อให้ Gemini Vision อ่านถ้าออนไลน์
    return {
      fileName,
      mimeType: 'application/pdf',
      fileSize: file.size,
      text,
      needsVisionOcr: true,
      base64: bytesToBase64(buf),
    };
  }

  if (TEXT_EXTS.test(lower) || mimeType.startsWith('text/')) {
    const raw = new TextDecoder('utf-8').decode(buf);
    const text = normalizePlainText(raw, lower);
    return { fileName, mimeType, fileSize: file.size, text, needsVisionOcr: false };
  }

  throw new Error('รองรับเฉพาะไฟล์ .pdf, .docx, .txt, .md, .csv, .json, .html และรูปภาพ .png/.jpg/.webp');
}
