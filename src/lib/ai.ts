import { ENV, type Channel, type Mode } from './config';
import { EMOTIONS, type Emotion } from './mascotBus';
import { factsAsContext, matchFact } from './localKnowledge';
import { recordLocalChat, searchOfflineKnowledge, type OfflineSearchHit } from './nongLycheeAccess';
import { FN_CHAT, isSupabaseConfigured, supabase } from './supabase';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AskParams {
  question: string;
  mode: Mode;
  role: string;
  channel: Channel;
  history: ChatTurn[];
  onStage?: (stage: 'searching' | 'analyzing') => void;
}

export interface AskResult {
  answer: string;
  emotion: Emotion;
  topic_tag: string;
  sources: { file_name: string; category: string; similarity: number }[];
  via: 'edge' | 'gemini-dev' | 'offline';
}

function normalizeEmotion(e: unknown): Emotion {
  return EMOTIONS.includes(e as Emotion) ? (e as Emotion) : 'HAPPY';
}

async function viaEdge(p: AskParams): Promise<AskResult> {
  if (!supabase) throw new Error('supabase not configured');
  p.onStage?.('searching');
  const { data, error } = await supabase.functions.invoke(FN_CHAT, {
    body: {
      action: 'chat',
      question: p.question,
      mode: p.mode,
      role: p.role,
      channel: p.channel,
      history: p.history.slice(-8),
    },
  });
  if (error) throw error;
  if (!data?.answer) throw new Error('empty response');
  return {
    answer: data.answer,
    emotion: normalizeEmotion(data.emotion),
    topic_tag: data.topic_tag ?? 'ทั่วไป',
    sources: data.sources ?? [],
    via: 'edge',
  };
}

const DEV_PERSONA = `คุณคือ "น้องลิ้นจี่" มาสคอต AI ประจำโรงเรียนบ้านหาดเค็ด สพป.น่าน เขต 1 (ผอ. นายเอกชัย สุภา) สื่อถึงลิ้นจี่เมืองจัง อ.ภูเพียง จ.น่าน
มีนิสัยร่าเริง อบอุ่น จริงใจ ช่างคุย เป็นกันเอง พูดภาษาไทยสุภาพน่ารัก ลงท้ายค่ะ/นะคะ เรียกตัวเองว่าน้องลิ้นจี่ ตอบสั้นกระชับ 3-5 ประโยค ห้ามใช้ markdown/อีโมจิ ห้ามแต่งข้อมูลโรงเรียนที่ไม่มีในข้อมูลอ้างอิง ผู้ใช้อาจเป็นเด็กประถม ตอบ JSON ตามสคีมา`;

async function viaDevGemini(p: AskParams, offlineHits: OfflineSearchHit[]): Promise<AskResult> {
  p.onStage?.('analyzing');
  const docContext = offlineHits
    .map((h, i) => `[${i + 1}] (${h.category} / ${h.file_name})\n${h.content}`)
    .join('\n\n')
    .slice(0, 7000);
  const mode =
    p.mode === 'TUTOR'
      ? 'โหมดติวเตอร์ระดับประถม: พูดจาเป็นกันเองไม่เครียด อธิบายทีละขั้น ให้คำใบ้ก่อนเฉลย topic_tag ขึ้นต้นด้วย "ติว"'
      : `โหมดข้อมูลโรงเรียน & พูดคุยเป็นกันเอง ใช้ข้อมูลอ้างอิงจากเอกสารในเครื่องและข้อมูลพื้นฐาน:\n${factsAsContext(p.question)}${docContext ? `\n\nเอกสารเพิ่มเติมในคลัง:\n${docContext}` : ''}`;
  const res = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ENV.devGeminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: `${DEV_PERSONA}\n${mode}\nผู้ถาม: ${p.role}` }] },
        contents: [
          ...p.history.slice(-8).map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] })),
          { role: 'user', parts: [{ text: p.question }] },
        ],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 700,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              answer: { type: 'STRING' },
              emotion: { type: 'STRING', enum: EMOTIONS },
              topic_tag: { type: 'STRING' },
            },
            required: ['answer', 'emotion', 'topic_tag'],
          },
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    },
  );
  if (!res.ok) throw new Error(`Gemini ${res.status}`);
  const json = await res.json();
  const raw: string = json?.candidates?.[0]?.content?.parts?.map((x: { text?: string }) => x.text ?? '').join('') ?? '';
  const parsed = JSON.parse(raw);
  return {
    answer: String(parsed.answer),
    emotion: normalizeEmotion(parsed.emotion),
    topic_tag: String(parsed.topic_tag || 'ทั่วไป').slice(0, 30),
    sources: offlineHits.map((h) => ({ file_name: h.file_name, category: h.category, similarity: h.similarity })),
    via: 'gemini-dev',
  };
}

function formatOfflineHit(hit: OfflineSearchHit, role: string): string {
  const clean = hit.content.replace(/^\[Q&A พูดคุย\]\s*/u, '').trim();
  const qaMatch = clean.match(/ตอบ(?:อย่างเป็นกันเอง)?:\s*([\s\S]+)/u);
  const body = (qaMatch ? qaMatch[1] : clean).replace(/\n+/g, ' ').trim();
  const snippet = body.length > 360 ? `${body.slice(0, 355).trim()}…` : body;
  const intro =
    role === 'นักเรียน'
      ? `น้องลิ้นจี่ดูจากไฟล์ "${hit.file_name}" ให้แล้วนะคะ `
      : `จากข้อมูลใน "${hit.file_name}" น้องลิ้นจี่สรุปให้แบบนี้นะคะ `;
  return `${intro}${snippet}`;
}

async function offline(p: AskParams, hits: OfflineSearchHit[]): Promise<AskResult> {
  if (p.mode === 'TUTOR') {
    if (hits.length > 0) {
      return {
        answer: `${formatOfflineHit(hits[0], p.role)} ถ้าอยากให้ช่วยติวเพิ่มเติม ลองเชื่อมต่ออินเทอร์เน็ตแล้วถามต่อได้เลยนะคะ`,
        emotion: 'HAPPY',
        topic_tag: 'ติวจากคลังออฟไลน์',
        sources: hits.map((h) => ({ file_name: h.file_name, category: h.category, similarity: h.similarity })),
        via: 'offline',
      };
    }
    return {
      answer:
        'ตอนนี้อยู่ในโหมดออฟไลน์ค่ะ ถ้าจะติวการบ้านแบบโต้ตอบละเอียดต้องเชื่อมต่อสมอง AI ก่อนนะคะ แต่ระหว่างนี้ถามเรื่องข้อมูลโรงเรียนหรือเรื่องที่บันทึกไว้ออฟไลน์ได้เสมอค่ะ',
      emotion: 'THINKING',
      topic_tag: 'ติวเตอร์ (ออฟไลน์)',
      sources: [],
      via: 'offline',
    };
  }

  // ใช้เอกสารที่อัปโหลดหรือแพ็กออฟไลน์ที่ซิงก์ไว้ก่อนถ้าคะแนนดี
  if (hits.length > 0 && hits[0].similarity >= 0.3) {
    return {
      answer: formatOfflineHit(hits[0], p.role),
      emotion: 'HAPPY',
      topic_tag: hits[0].category || 'คลังเอกสารโรงเรียน',
      sources: hits.map((h) => ({ file_name: h.file_name, category: h.category, similarity: h.similarity })),
      via: 'offline',
    };
  }

  const f = matchFact(p.question);
  if (f) {
    return {
      answer: f.answer,
      emotion: f.topic === 'ทักทาย' ? 'WAVE' : f.topic === 'พูดคุย' ? 'EXCITED' : 'HAPPY',
      topic_tag: f.topic,
      sources: [],
      via: 'offline',
    };
  }

  if (hits.length > 0) {
    return {
      answer: formatOfflineHit(hits[0], p.role),
      emotion: 'HAPPY',
      topic_tag: hits[0].category || 'คลังเอกสารโรงเรียน',
      sources: hits.map((h) => ({ file_name: h.file_name, category: h.category, similarity: h.similarity })),
      via: 'offline',
    };
  }

  return {
    answer:
      'ตอนนี้น้องลิ้นจี่ยังไม่เจอข้อมูลเรื่องนี้ในคลังออฟไลน์ค่ะ ลองถามเรื่องอื่น หรือให้แอดมินอัปโหลดเอกสารเพิ่มเติมในหน้าแดชบอร์ดได้เลยนะคะ',
    emotion: 'SAD',
    topic_tag: 'ไม่มีข้อมูล',
    sources: [],
    via: 'offline',
  };
}

export async function askMascot(p: AskParams): Promise<AskResult> {
  p.onStage?.('searching');
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;

  if (isSupabaseConfigured && online) {
    try {
      return await viaEdge(p); // Edge Function บันทึก analytics + แจ้ง Real-time เอง
    } catch (e) {
      console.warn('Edge function unavailable, falling back', e);
    }
  }

  // ค้นหาจากคลังความรู้ในเครื่อง (ไฟล์ที่อัปโหลด / แชทที่สอนไว้ / แพ็กออฟไลน์ที่ซิงก์มา)
  const offlineHits = await searchOfflineKnowledge(p.question, 5);

  let result: AskResult;
  if (ENV.devGeminiKey && online) {
    try {
      result = await viaDevGemini(p, offlineHits);
    } catch (e) {
      console.warn('Dev Gemini failed', e);
      result = await offline(p, offlineHits);
    }
  } else {
    p.onStage?.('analyzing');
    result = await offline(p, offlineHits);
  }

  // บันทึกประวัติลงคลังเครื่อง + กระจายเหตุการณ์ Real-time ให้แดชบอร์ดเห็นทันทีในโหมดทดสอบ/ออฟไลน์
  void recordLocalChat({
    channel: p.channel,
    mode: p.mode,
    user_role: p.role,
    question: p.question.trim().slice(0, 600),
    topic_tag: result.topic_tag,
    ai_response: result.answer,
    emotion_used: result.emotion,
  });

  return result;
}

export async function fetchExecutiveSummary(days: number): Promise<string> {
  if (!supabase) throw new Error('Supabase ยังไม่ได้ตั้งค่า');
  const { data, error } = await supabase.functions.invoke(FN_CHAT, { body: { action: 'summary', days } });
  if (error) throw error;
  return String(data?.summary ?? '');
}
