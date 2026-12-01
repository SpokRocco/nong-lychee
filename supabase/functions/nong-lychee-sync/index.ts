// POST /functions/v1/nong-lychee-sync   (เรียกจาก Google Apps Script)
// Header: x-sync-secret: <ค่าเดียวกับ secret NONG_LYCHEE_SYNC_SECRET>
// Body: { drive_file_id, file_name, category, content }  หรือ { drive_file_id, delete: true }
import {
  adminClient,
  chunkText,
  corsHeaders,
  embedTexts,
  jsonResponse,
  secret,
  summarizeAndExtractQA,
} from '../_nong_lychee_shared/brain.ts';

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);

  const expected = secret('SYNC_SECRET') ?? '';
  const provided = req.headers.get('x-sync-secret') ?? '';
  if (!expected || !safeEqual(expected, provided)) return jsonResponse({ error: 'unauthorized' }, 401);

  try {
    const body = await req.json();
    const fileId = String(body.drive_file_id ?? '').trim();
    if (!fileId || fileId.includes('#')) return jsonResponse({ error: 'invalid drive_file_id' }, 400);
    const db = adminClient();

    if (body.delete) {
      await db.from('documents').delete().eq('external_id', fileId);
      await db.from('knowledge').delete().like('drive_file_id', `${fileId}#%`);
      return jsonResponse({ ok: true, deleted: fileId });
    }

    const fileName = String(body.file_name ?? '').slice(0, 200) || 'ไม่ระบุชื่อ';
    const category = String(body.category ?? 'ทั่วไป').slice(0, 60);
    const rawContent = String(body.content ?? '');
    const chunks = chunkText(rawContent);
    if (chunks.length === 0) return jsonResponse({ error: 'empty content' }, 400);

    const { summary, qaPairs } = await summarizeAndExtractQA(fileName, category, rawContent);
    const allChunks = [
      ...chunks,
      ...qaPairs.map((qa) => `[Q&A พูดคุย] ถาม: ${qa.question}\nตอบ: ${qa.answer}`),
    ];

    const now = new Date().toISOString();
    const { data: docRow, error: docErr } = await db
      .from('documents')
      .upsert(
        {
          source_type: 'DRIVE',
          external_id: fileId,
          file_name: fileName,
          mime_type: 'text/plain',
          file_size: rawContent.length,
          category,
          summary,
          chunk_count: allChunks.length,
          status: 'READY',
          updated_at: now,
        },
        { onConflict: 'external_id' },
      )
      .select('id')
      .single();
    if (docErr) throw docErr;

    const vectors = await embedTexts(
      allChunks.map((c) => `${category} - ${fileName}\n${c}`),
      'RETRIEVAL_DOCUMENT',
    );
    const rows = allChunks.map((content, i) => ({
      drive_file_id: `${fileId}#${i}`,
      document_id: docRow.id,
      file_name: fileName,
      category,
      content,
      embedding: vectors[i] as unknown as string,
      updated_at: now,
    }));
    const { error } = await db.from('knowledge').upsert(rows, { onConflict: 'drive_file_id' });
    if (error) throw error;

    const { data: existing } = await db
      .from('knowledge')
      .select('drive_file_id')
      .like('drive_file_id', `${fileId}#%`);
    const keep = new Set(rows.map((r) => r.drive_file_id));
    const stale = (existing ?? []).map((r) => r.drive_file_id as string).filter((id) => !keep.has(id));
    if (stale.length) await db.from('knowledge').delete().in('drive_file_id', stale);

    return jsonResponse({ ok: true, document_id: docRow.id, chunks: rows.length });
  } catch (e) {
    console.error(e);
    return jsonResponse({ error: 'internal error' }, 500);
  }
});
