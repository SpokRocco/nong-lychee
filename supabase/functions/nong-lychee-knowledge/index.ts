// POST /functions/v1/nong-lychee-knowledge
//  - จัดการคลังความรู้และการอัปโหลดไฟล์ของน้องลิ้นจี่ (แยกจากเว็บโรงเรียน 100%, ต้องเป็นแอดมินใน nong_lychee.admins)
//  - action: 'list' | 'ingest_text' | 'ingest_binary' | 'promote_chat' | 'analyze_gaps' | 'delete'
import {
  adminClient,
  analyzeChatGaps,
  chunkText,
  corsHeaders,
  embedTexts,
  extractTextWithGeminiVision,
  getAdminUser,
  jsonResponse,
  summarizeAndExtractQA,
} from '../_nong_lychee_shared/brain.ts';

const ALLOWED_VISION_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

async function storeDocumentAndChunks(params: {
  db: ReturnType<typeof adminClient>;
  userId: string;
  sourceType: 'UPLOAD' | 'TRAINED_CHAT' | 'MANUAL';
  fileName: string;
  mimeType: string;
  fileSize: number;
  category: string;
  rawText: string;
  generateQa: boolean;
}) {
  const { db, userId, sourceType, fileName, mimeType, fileSize, category, rawText, generateQa } = params;
  const baseChunks = chunkText(rawText);
  if (baseChunks.length === 0) throw new Error('empty content');

  const { summary, qaPairs } = generateQa
    ? await summarizeAndExtractQA(fileName, category, rawText)
    : { summary: rawText.slice(0, 180), qaPairs: [] };

  const allChunks = [
    ...baseChunks,
    ...qaPairs.map((qa) => `[Q&A พูดคุย] ถาม: ${qa.question}\nตอบ: ${qa.answer}`),
  ];

  const externalId = `${sourceType.toLowerCase()}:${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const { data: doc, error: docErr } = await db
    .from('documents')
    .insert({
      source_type: sourceType,
      external_id: externalId,
      file_name: fileName,
      mime_type: mimeType,
      file_size: fileSize,
      category,
      summary,
      chunk_count: allChunks.length,
      status: 'READY',
      uploaded_by: userId,
      created_at: now,
      updated_at: now,
    })
    .select('id, source_type, file_name, mime_type, file_size, category, summary, chunk_count, status, created_at, updated_at')
    .single();
  if (docErr) throw docErr;

  try {
    const vectors = await embedTexts(
      allChunks.map((c) => `${category} - ${fileName}\n${c}`),
      'RETRIEVAL_DOCUMENT',
    );
    const rows = allChunks.map((content, i) => ({
      drive_file_id: `${externalId}#${i}`,
      document_id: doc.id,
      file_name: fileName,
      category,
      content,
      embedding: vectors[i] as unknown as string,
      updated_at: now,
    }));
    const { error: insErr } = await db.from('knowledge').insert(rows);
    if (insErr) throw insErr;
    return { document: doc, chunks: rows.length, qaCount: qaPairs.length };
  } catch (e) {
    // Rollback document row on embedding/chunk insert failure
    await db.from('documents').delete().eq('id', doc.id);
    throw e;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);

  try {
    const db = adminClient();
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const admin = await getAdminUser(db, token);
    if (!admin) return jsonResponse({ error: 'unauthorized' }, 401);

    const body = await req.json();
    const action = String(body.action ?? 'list');

    if (action === 'list') {
      const [{ data: docs, error: e1 }, { data: recentChats, error: e2 }] = await Promise.all([
        db
          .from('documents')
          .select('id, source_type, file_name, mime_type, file_size, category, summary, chunk_count, status, created_at, updated_at')
          .order('updated_at', { ascending: false })
          .limit(200),
        db
          .from('chat_analytics')
          .select('id, channel, mode, user_role, question, ai_response, topic_tag, learned_at, learned_doc_id, created_at')
          .order('created_at', { ascending: false })
          .limit(80),
      ]);
      if (e1) throw e1;
      if (e2) throw e2;
      return jsonResponse({ documents: docs ?? [], chats: recentChats ?? [] });
    }

    if (action === 'ingest_text') {
      const fileName = String(body.file_name ?? 'เอกสารโรงเรียน.txt').trim().slice(0, 200);
      const category = String(body.category ?? 'ข้อมูลโรงเรียน').trim().slice(0, 60);
      const mimeType = String(body.mime_type ?? 'text/plain').slice(0, 120);
      const fileSize = Math.max(0, Number(body.file_size) || 0);
      const rawText = String(body.content ?? '').slice(0, 250_000);
      const sourceType = body.source_type === 'MANUAL' ? 'MANUAL' : 'UPLOAD';
      const generateQa = body.generate_qa !== false;
      const result = await storeDocumentAndChunks({
        db,
        userId: admin.id,
        sourceType,
        fileName,
        mimeType,
        fileSize: fileSize || rawText.length,
        category,
        rawText,
        generateQa,
      });
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'ingest_binary') {
      const fileName = String(body.file_name ?? 'document.pdf').trim().slice(0, 200);
      const category = String(body.category ?? 'ข้อมูลโรงเรียน').trim().slice(0, 60);
      const mimeType = String(body.mime_type ?? '').trim();
      const fileSize = Math.max(0, Number(body.file_size) || 0);
      const base64 = String(body.base64 ?? '').trim();
      if (!ALLOWED_VISION_MIME.has(mimeType)) {
        return jsonResponse({ error: 'unsupported binary mime type' }, 400);
      }
      if (!base64 || base64.length > 5_800_000) {
        return jsonResponse({ error: 'file too large for OCR (max ~4MB)' }, 400);
      }
      const extracted = await extractTextWithGeminiVision(fileName, mimeType, base64);
      if (!extracted) return jsonResponse({ error: 'could not read text from file' }, 422);
      const result = await storeDocumentAndChunks({
        db,
        userId: admin.id,
        sourceType: 'UPLOAD',
        fileName,
        mimeType,
        fileSize,
        category,
        rawText: extracted,
        generateQa: body.generate_qa !== false,
      });
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'promote_chat') {
      const question = String(body.question ?? '').trim().slice(0, 600);
      const answer = String(body.answer ?? '').trim().slice(0, 4000);
      const category = String(body.category ?? 'การพูดคุยและคำถามพบบ่อย').trim().slice(0, 60);
      const chatId = body.chat_id ? String(body.chat_id) : null;
      if (!question || !answer) return jsonResponse({ error: 'question and answer required' }, 400);

      const content = `[องค์ความรู้จากการพูดคุย]\nคำถามที่พบบ่อย: ${question}\nแนวทางคำตอบที่เป็นกันเองของน้องลิ้นจี่: ${answer}`;
      const result = await storeDocumentAndChunks({
        db,
        userId: admin.id,
        sourceType: chatId ? 'TRAINED_CHAT' : 'MANUAL',
        fileName: `Q&A: ${question.slice(0, 60)}`,
        mimeType: 'text/plain',
        fileSize: content.length,
        category,
        rawText: content,
        generateQa: false,
      });

      if (chatId) {
        await db
          .from('chat_analytics')
          .update({ learned_at: new Date().toISOString(), learned_doc_id: result.document.id })
          .eq('id', chatId);
      }
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'analyze_gaps') {
      const days = Math.min(Math.max(Number(body.days) || 14, 1), 90);
      return jsonResponse({ analysis: await analyzeChatGaps(db, days) });
    }

    if (action === 'delete') {
      const docId = String(body.document_id ?? '').trim();
      if (!docId) return jsonResponse({ error: 'document_id required' }, 400);
      const { error } = await db.from('documents').delete().eq('id', docId);
      if (error) throw error;
      return jsonResponse({ ok: true, deleted: docId });
    }

    return jsonResponse({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error(e);
    return jsonResponse({ error: 'internal error' }, 500);
  }
});
