import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { chunkDocumentText, normalizePlainText, parseDocxBytes } from './fileParser';

describe('fileParser', () => {
  it('extracts Thai paragraphs from synthetic DOCX archive', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>กำหนดการรับสมัครนักเรียน</w:t></w:r></w:p>
          <w:p><w:r><w:t>โรงเรียนบ้านหาดเค็ด &amp; สพป.น่าน เขต 1</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const bytes = zipSync({ 'word/document.xml': strToU8(xml) });
    const text = parseDocxBytes(bytes);
    expect(text).toContain('กำหนดการรับสมัครนักเรียน');
    expect(text).toContain('โรงเรียนบ้านหาดเค็ด & สพป.น่าน เขต 1');
  });

  it('normalizes HTML and JSON text', () => {
    const html = '<h1>ประกาศ</h1><p>วันเปิดเทอม <b>16 พฤษภาคม</b></p><script>bad()</script>';
    expect(normalizePlainText(html, '.html')).toContain('ประกาศ');
    expect(normalizePlainText(html, '.html')).toContain('วันเปิดเทอม 16 พฤษภาคม');
    expect(normalizePlainText(html, '.html')).not.toContain('bad()');

    const json = '{"school":"บ้านหาดเค็ด","grades":6}';
    expect(normalizePlainText(json, '.json')).toContain('"school": "บ้านหาดเค็ด"');
  });

  it('chunks long text with overlap', () => {
    const long = Array.from({ length: 12 }, (_, i) => `ย่อหน้าที่ ${i + 1} ข้อมูลกิจกรรมโรงเรียนบ้านหาดเค็ดประจำเดือนนี้`).join('\n');
    const chunks = chunkDocumentText(long, 150, 30);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].length).toBeLessThanOrEqual(150);
  });
});
