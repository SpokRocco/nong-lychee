// POST /functions/v1/nong-lychee-chat
//  - { action: 'chat', question, mode, role, channel, history }  -> ผู้ใช้ทั่วไป (anon key)
//  - { action: 'offline_pack' }                                  -> ดึงคลังความรู้สำหรับแคชไว้ใช้ออฟไลน์ (ไม่มีข้อมูลส่วนตัว)
//  - { action: 'summary', days }                                 -> ต้องแนบ JWT ของผู้ใช้ที่ล็อกอินและอยู่ใน nong_lychee.admins เท่านั้น
import {
  adminClient,
  corsHeaders,
  isAdminToken,
  jsonResponse,
  logAnalytics,
  summarize,
  think,
  type BrainInput,
  type Channel,
  type Mode,
} from '../_nong_lychee_shared/brain.ts';

const MODES: Mode[] = ['SCHOOL_INFO', 'TUTOR'];
const CHANNELS: Channel[] = ['WEB', 'KIOSK_VOICE']; // LINE ใช้ nong-lychee-line เท่านั้น
const ROLES = ['ทั่วไป', 'นักเรียน', 'ผู้ปกครอง', 'ผู้มาเยือน'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);

  try {
    const body = await req.json();
    const db = adminClient();

    if (body.action === 'summary') {
      const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
      if (!(await isAdminToken(db, token))) return jsonResponse({ error: 'unauthorized' }, 401);
      const days = Math.min(Math.max(Number(body.days) || 7, 1), 90);
      return jsonResponse({ summary: await summarize(db, days) });
    }

    if (body.action === 'offline_pack') {
      const [{ data: chunks, error: e1 }, { data: docs, error: e2 }] = await Promise.all([
        db
          .from('knowledge')
          .select('id, document_id, file_name, category, content, updated_at')
          .order('updated_at', { ascending: false })
          .limit(500),
        db
          .from('documents')
          .select('id, source_type, file_name, category, summary, chunk_count, updated_at')
          .eq('status', 'READY')
          .order('updated_at', { ascending: false })
          .limit(150),
      ]);
      if (e1) throw e1;
      if (e2) throw e2;
      return jsonResponse({
        generated_at: new Date().toISOString(),
        schema: 'nong_lychee',
        items: chunks ?? [],
        documents: docs ?? [],
      });
    }

    const question = String(body.question ?? '').trim();
    if (!question) return jsonResponse({ error: 'question required' }, 400);
    if (question.length > 600) return jsonResponse({ error: 'question too long' }, 400);

    const input: BrainInput = {
      question,
      mode: MODES.includes(body.mode) ? body.mode : 'SCHOOL_INFO',
      role: ROLES.includes(body.role) ? body.role : 'ทั่วไป',
      channel: CHANNELS.includes(body.channel) ? body.channel : 'WEB',
      history: Array.isArray(body.history)
        ? body.history
            .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
            .slice(-8)
        : [],
    };
    const out = await think(input, db);
    await logAnalytics(db, input, out);
    return jsonResponse(out);
  } catch (e) {
    console.error(e);
    return jsonResponse({ error: 'internal error' }, 500);
  }
});
