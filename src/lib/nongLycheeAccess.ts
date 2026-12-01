/**
 * =====================================================================
 *  src/lib/nongLycheeAccess.ts — ไฟล์เชื่อมต่อฐานข้อมูล & คลังออฟไลน์เฉพาะของ "น้องลิ้นจี่" (Access File แยก 100%)
 *
 *  รวมศูนย์การเข้าถึงข้อมูลทั้งหมดไว้ไฟล์เดียว แยกขาดจากเว็บไซต์โรงเรียน:
 *   1) เชื่อมต่อ Supabase เฉพาะ schema "nong_lychee" และ Edge Functions "nong-lychee-*"
 *   2) ระบบแสดงผลแบบ Real-time:
 *        - Supabase Realtime (postgres_changes บน nong_lychee.chat_analytics & nong_lychee.documents)
 *        - BroadcastChannel ข้ามแท็บในเครื่องเดียวกัน (ใช้ได้ทั้งโหมด Demo และโหมด Offline)
 *   3) ระบบแคชและโหลดแบบ Offline:
 *        - IndexedDB ("nong-lychee-offline-db") เก็บเอกสาร ชิ้นเนื้อหา และประวัติแชท
 *        - ค้นหาข้อมูลภาษาไทยแบบ Offline (trigram + keyword scoring)
 *        - ส่งออก / นำเข้า "Access Knowledge Pack (.json)" เพื่อย้ายชุดความรู้แบบออฟไลน์
 *        - บันทึกไฟล์ระบบผ่าน Service Worker (/sw.js)
 * =====================================================================
 */

import { chunkDocumentText, parseUploadedFile } from './fileParser';
import { FN_CHAT, FN_KNOWLEDGE, isSupabaseConfigured, supabase } from './supabase';

export type DocSourceType = 'UPLOAD' | 'DRIVE' | 'TRAINED_CHAT' | 'MANUAL' | 'SYNC';

export interface KnowledgeDocument {
  id: string;
  source_type: DocSourceType;
  file_name: string;
  mime_type?: string | null;
  file_size?: number;
  category: string;
  summary?: string | null;
  chunk_count: number;
  status: string;
  created_at: string;
  updated_at: string;
  /** true = จัดเก็บในเครื่องอย่างเดียว (โหมดออฟไลน์/เดโม หรือยังไม่ได้ส่งขึ้น Supabase) */
  offlineOnly?: boolean;
}

export interface OfflineKnowledgeChunk {
  id: string;
  document_id: string;
  file_name: string;
  category: string;
  content: string;
  updated_at: string;
}

export interface ChatAnalyticsRow {
  id: string;
  channel: string;
  mode: string;
  user_role: string | null;
  question: string;
  topic_tag: string;
  ai_response?: string | null;
  emotion_used?: string | null;
  learned_at?: string | null;
  learned_doc_id?: string | null;
  created_at: string;
  offlineOnly?: boolean;
}

export interface OfflineStatus {
  online: boolean;
  swSupported: boolean;
  swCached: boolean;
  documentCount: number;
  chunkCount: number;
  chatCount: number;
  lastSyncedAt: string | null;
}

export interface AccessPackFile {
  format: 'nong-lychee-access-pack/v1';
  schema: 'nong_lychee';
  exported_at: string;
  documents: KnowledgeDocument[];
  chunks: OfflineKnowledgeChunk[];
}

export interface OfflineSearchHit {
  file_name: string;
  category: string;
  content: string;
  similarity: number;
}

export type RealtimeChannelState = 'realtime' | 'local-only' | 'connecting';

const DB_NAME = 'nong-lychee-offline-db';
const DB_VERSION = 1;
const STORE_DOCS = 'documents';
const STORE_CHUNKS = 'chunks';
const STORE_CHATS = 'chats';
const STORE_META = 'meta';
const BROADCAST_NAME = 'nong-lychee-realtime';
const OFFLINE_CACHE_NAME = 'nong-lychee-app-v1';

// Fallback เผื่อรันใน Test / SSR / โหมดส่วนตัวที่ไม่มี IndexedDB
const memStore = {
  docs: new Map<string, KnowledgeDocument>(),
  chunks: new Map<string, OfflineKnowledgeChunk>(),
  chats: new Map<string, ChatAnalyticsRow>(),
  meta: new Map<string, unknown>(),
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_DOCS)) db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
          const cs = db.createObjectStore(STORE_CHUNKS, { keyPath: 'id' });
          cs.createIndex('by_document', 'document_id', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CHATS)) db.createObjectStore(STORE_CHATS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META, { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbAll<T>(storeName: string, mem: Map<string, T>): Promise<T[]> {
  const db = await openDb();
  if (!db) return [...mem.values()];
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => resolve([...mem.values()]);
  });
}

async function idbPutMany<T extends { id: string }>(storeName: string, mem: Map<string, T>, items: T[]): Promise<void> {
  items.forEach((item) => mem.set(item.id, item));
  const db = await openDb();
  if (!db || items.length === 0) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(storeName, 'readwrite');
    const st = tx.objectStore(storeName);
    for (const item of items) st.put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function idbDeleteDoc(docId: string): Promise<void> {
  memStore.docs.delete(docId);
  for (const [cid, c] of memStore.chunks) {
    if (c.document_id === docId) memStore.chunks.delete(cid);
  }
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction([STORE_DOCS, STORE_CHUNKS], 'readwrite');
    tx.objectStore(STORE_DOCS).delete(docId);
    const chunkStore = tx.objectStore(STORE_CHUNKS);
    const idx = chunkStore.index('by_document');
    const curReq = idx.openKeyCursor(IDBKeyRange.only(docId));
    curReq.onsuccess = () => {
      const cur = curReq.result;
      if (cur) {
        chunkStore.delete(cur.primaryKey);
        cur.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function getMeta<T>(key: string): Promise<T | null> {
  const db = await openDb();
  if (!db) return (memStore.meta.get(key) as T) ?? null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(key);
    req.onsuccess = () => resolve((req.result?.value as T) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function setMeta(key: string, value: unknown): Promise<void> {
  memStore.meta.set(key, value);
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

const offlineListeners = new Set<() => void>();
let statusWatchInitialized = false;

function broadcastLocal(type: 'chat-added' | 'documents-updated' | 'offline-updated', payload?: unknown) {
  offlineListeners.forEach((fn) => fn());
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(BROADCAST_NAME);
      ch.postMessage({ type, payload, at: Date.now() });
      ch.close();
    } catch {
      /* ignore */
    }
  }
}

/** ฟังก์ชันให้คะแนนความเกี่ยวข้องข้อความภาษาไทยสำหรับค้นหาแบบ Offline (trigrams + คำสำคัญ + บริบท) */
export function scoreThaiRelevance(query: string, text: string, fileName = '', category = ''): number {
  const qNorm = query.toLowerCase().replace(/\s+/g, ' ').trim();
  const tNorm = `${category} ${fileName} ${text}`.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!qNorm || !tNorm) return 0;

  // ลบคำถามทั่วไปที่เป็นคำลงท้ายเพื่อไม่ให้กวนคะแนน
  const qCompact = qNorm
    .replace(/^(น้องลิ้นจี่|ลิ้นจี่)\s*/u, '')
    .replace(/(หน่อย|นะคะ|นะครับ|ค่ะ|ครับ|ไหม|หรือเปล่า|อะไร|ยังไง|อย่างไร|บ้าง|\?)+$/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
  const tCompact = tNorm.replace(/[^\p{L}\p{N}]/gu, '');
  if (!qCompact || !tCompact) return 0;

  let score = 0;
  if (qCompact.length >= 4 && tCompact.includes(qCompact)) {
    score += 0.38;
  }

  // โทเคนคำที่แยกด้วยช่องว่าง
  const tokens = qNorm
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  let tokenHits = 0;
  for (const tok of tokens) {
    if (tNorm.includes(tok)) tokenHits++;
  }
  const tokenScore = tokens.length > 0 ? tokenHits / tokens.length : 0;

  // N-gram ภาษาไทยขนาด 3 ตัวอักษร (สำคัญมากเพราะภาษาไทยเขียนติดกันไม่เว้นวรรค)
  const trigrams: string[] = [];
  if (qCompact.length >= 3) {
    for (let i = 0; i <= qCompact.length - 3; i++) trigrams.push(qCompact.slice(i, i + 3));
  } else {
    trigrams.push(qCompact);
  }
  let trigramHits = 0;
  for (const g of trigrams) {
    if (tCompact.includes(g)) trigramHits++;
  }
  const trigramScore = trigrams.length > 0 ? trigramHits / trigrams.length : 0;

  score += trigramScore * 0.62 + tokenScore * 0.25;
  if (fileName && qCompact.length >= 3 && fileName.toLowerCase().includes(qCompact)) score += 0.1;
  if (text.includes('[Q&A พูดคุย]') && trigramScore > 0.35) score += 0.08;

  return Math.min(1, Number(score.toFixed(3)));
}

/** ค้นหาคำตอบจากคลังความรู้ในเครื่องแบบ Offline (ไฟล์ที่อัปโหลด + แพ็กซิงก์ + ประวัติแชทที่สอนแล้ว) */
export async function searchOfflineKnowledge(question: string, limit = 5): Promise<OfflineSearchHit[]> {
  const chunks = await idbAll<OfflineKnowledgeChunk>(STORE_CHUNKS, memStore.chunks);
  if (chunks.length === 0) return [];
  const scored: OfflineSearchHit[] = [];
  for (const ch of chunks) {
    const sim = scoreThaiRelevance(question, ch.content, ch.file_name, ch.category);
    if (sim >= 0.22) {
      scored.push({
        file_name: ch.file_name,
        category: ch.category,
        content: ch.content,
        similarity: sim,
      });
    }
  }
  return scored.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

/** สร้างสรุปและจุดเด่นสั้นๆ แบบ Offline (ใช้เมื่อยังไม่มี Gemini API) */
export function buildLocalSummaryAndQA(fileName: string, category: string, text: string) {
  const clean = text.replace(/\r/g, '').trim();
  const lines = clean
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 8);
  const summary =
    lines.slice(0, 2).join(' ').slice(0, 180) || `เอกสารหมวด ${category}: ${fileName}`;
  return { summary, extraQaChunks: [] as string[] };
}

/** บันทึกประวัติแชทลงฐานข้อมูลออฟไลน์ในเครื่อง + แจ้ง Dashboard แบบ Real-time */
export async function recordLocalChat(entry: Omit<ChatAnalyticsRow, 'id' | 'created_at' | 'offlineOnly'>) {
  const row: ChatAnalyticsRow = {
    ...entry,
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    created_at: new Date().toISOString(),
    offlineOnly: true,
  };
  await idbPutMany(STORE_CHATS, memStore.chats, [row]);
  // จำกัดเก็บในเครื่องไม่เกิน 300 รายการล่าสุด
  const all = (await idbAll<ChatAnalyticsRow>(STORE_CHATS, memStore.chats)).sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );
  if (all.length > 300) {
    const dropIds = all.slice(300).map((x) => x.id);
    const db = await openDb();
    dropIds.forEach((id) => memStore.chats.delete(id));
    if (db) {
      const tx = db.transaction(STORE_CHATS, 'readwrite');
      const st = tx.objectStore(STORE_CHATS);
      dropIds.forEach((id) => st.delete(id));
    }
  }
  broadcastLocal('chat-added', row);
  return row;
}

export async function getLocalChats(): Promise<ChatAnalyticsRow[]> {
  const rows = await idbAll<ChatAnalyticsRow>(STORE_CHATS, memStore.chats);
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function getLocalDocuments(): Promise<KnowledgeDocument[]> {
  const docs = await idbAll<KnowledgeDocument>(STORE_DOCS, memStore.docs);
  return docs.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** อัปโหลดเอกสารโรงเรียน (.pdf, .docx, .txt, .md, .csv, .json, .png/.jpg) เข้าคลังความรู้ของน้องลิ้นจี่ */
export async function ingestSchoolFile(
  file: File,
  options: {
    category: string;
    generateQa?: boolean;
    onProgress?: (stage: string) => void;
  },
): Promise<{ document: KnowledgeDocument; savedTo: 'supabase+offline' | 'offline' }> {
  const { category, generateQa = true, onProgress } = options;
  onProgress?.(`กำลังอ่านไฟล์ ${file.name}…`);
  const parsed = await parseUploadedFile(file);

  // ลองส่งเข้า Edge Function nong-lychee-knowledge ถ้าเชื่อมต่อ Supabase และออนไลน์อยู่
  if (isSupabaseConfigured && supabase && (typeof navigator === 'undefined' || navigator.onLine)) {
    const { data: sess } = await supabase.auth.getSession();
    if (sess.session) {
      try {
        onProgress?.(
          parsed.needsVisionOcr
            ? `กำลังให้ Gemini Vision อ่านเอกสาร ${file.name}…`
            : `กำลังวิเคราะห์และสร้างเวกเตอร์ความรู้ ${file.name}…`,
        );
        const body = parsed.needsVisionOcr
          ? {
              action: 'ingest_binary',
              file_name: parsed.fileName,
              mime_type: parsed.mimeType,
              file_size: parsed.fileSize,
              category,
              base64: parsed.base64,
              generate_qa: generateQa,
            }
          : {
              action: 'ingest_text',
              file_name: parsed.fileName,
              mime_type: parsed.mimeType,
              file_size: parsed.fileSize,
              category,
              content: parsed.text,
              generate_qa: generateQa,
            };
        const { data, error } = await supabase.functions.invoke(FN_KNOWLEDGE, { body });
        if (error) throw error;
        if (data?.document) {
          onProgress?.('กำลังซิงก์ลงแคชออฟไลน์ในเครื่อง…');
          await syncOfflinePackFromSupabase().catch(() => {});
          broadcastLocal('documents-updated', data.document);
          return { document: data.document as KnowledgeDocument, savedTo: 'supabase+offline' };
        }
      } catch (e) {
        console.warn('Edge ingest unavailable, falling back to offline store', e);
        if (parsed.needsVisionOcr) {
          throw new Error(
            'ไฟล์นี้เป็นรูปภาพหรือ PDF แบบสแกน จึงต้องใช้ Edge Function nong-lychee-knowledge (ออนไลน์) ช่วยอ่านข้อความค่ะ',
          );
        }
      }
    }
  }

  if (parsed.needsVisionOcr) {
    throw new Error(
      'ไฟล์ภาพหรือ PDF สแกนต้องส่งผ่าน Supabase Edge Function (ออนไลน์ + ล็อกอินแอดมิน) หรือแปลงเป็นไฟล์ข้อความ .docx/.txt/.pdf ที่มีข้อความก่อนค่ะ',
    );
  }

  // โหมดออฟไลน์/เดโม: แบ่ง chunk และจัดเก็บใน IndexedDB ทันที เพื่อให้น้องลิ้นจี่ตอบจากไฟล์นี้ได้ทันที!
  onProgress?.(`กำลังบันทึกไฟล์ ${parsed.fileName} ลงคลังออฟไลน์ในเครื่อง…`);
  const chunks = chunkDocumentText(parsed.text);
  if (chunks.length === 0) throw new Error('ไม่พบข้อความที่อ่านได้ในไฟล์นี้');
  const { summary } = buildLocalSummaryAndQA(parsed.fileName, category, parsed.text);
  const docId = `local-doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const doc: KnowledgeDocument = {
    id: docId,
    source_type: 'UPLOAD',
    file_name: parsed.fileName,
    mime_type: parsed.mimeType,
    file_size: parsed.fileSize,
    category,
    summary,
    chunk_count: chunks.length,
    status: 'READY',
    created_at: now,
    updated_at: now,
    offlineOnly: true,
  };
  const chunkRows: OfflineKnowledgeChunk[] = chunks.map((content, i) => ({
    id: `${docId}#${i}`,
    document_id: docId,
    file_name: parsed.fileName,
    category,
    content,
    updated_at: now,
  }));
  await idbPutMany(STORE_DOCS, memStore.docs, [doc]);
  await idbPutMany(STORE_CHUNKS, memStore.chunks, chunkRows);
  broadcastLocal('documents-updated', doc);
  return { document: doc, savedTo: 'offline' };
}

/** สอนองค์ความรู้หรือคำตอบที่เป็นกันเองโดยตรง หรือสอนต่อจากประวัติแชท Real-time */
export async function promoteChatOrManualKnowledge(params: {
  chatId?: string;
  question: string;
  answer: string;
  category?: string;
}): Promise<{ document: KnowledgeDocument; savedTo: 'supabase+offline' | 'offline' }> {
  const question = params.question.trim();
  const answer = params.answer.trim();
  const category = (params.category ?? 'การพูดคุยและคำถามพบบ่อย').trim();
  if (!question || !answer) throw new Error('กรุณากรอกทั้งคำถามและคำตอบ');

  if (isSupabaseConfigured && supabase && (typeof navigator === 'undefined' || navigator.onLine)) {
    const { data: sess } = await supabase.auth.getSession();
    if (sess.session) {
      try {
        const { data, error } = await supabase.functions.invoke(FN_KNOWLEDGE, {
          body: {
            action: 'promote_chat',
            chat_id: params.chatId && !params.chatId.startsWith('local-') ? params.chatId : undefined,
            question,
            answer,
            category,
          },
        });
        if (error) throw error;
        if (data?.document) {
          await syncOfflinePackFromSupabase().catch(() => {});
          broadcastLocal('documents-updated', data.document);
          return { document: data.document as KnowledgeDocument, savedTo: 'supabase+offline' };
        }
      } catch (e) {
        console.warn('Edge promote_chat unavailable, saving to offline store', e);
      }
    }
  }

  const docId = `local-qa-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const fileName = `Q&A: ${question.slice(0, 60)}`;
  const content = `[Q&A พูดคุย] ถาม: ${question}\nตอบอย่างเป็นกันเอง: ${answer}`;
  const doc: KnowledgeDocument = {
    id: docId,
    source_type: params.chatId ? 'TRAINED_CHAT' : 'MANUAL',
    file_name: fileName,
    mime_type: 'text/plain',
    file_size: content.length,
    category,
    summary: `${question} → ${answer.slice(0, 120)}`,
    chunk_count: 1,
    status: 'READY',
    created_at: now,
    updated_at: now,
    offlineOnly: true,
  };
  await idbPutMany(STORE_DOCS, memStore.docs, [doc]);
  await idbPutMany(STORE_CHUNKS, memStore.chunks, [
    { id: `${docId}#0`, document_id: docId, file_name: fileName, category, content, updated_at: now },
  ]);

  if (params.chatId) {
    const existing = (await idbAll<ChatAnalyticsRow>(STORE_CHATS, memStore.chats)).find((c) => c.id === params.chatId);
    if (existing) {
      await idbPutMany(STORE_CHATS, memStore.chats, [{ ...existing, learned_at: now, learned_doc_id: docId }]);
    }
  }
  broadcastLocal('documents-updated', doc);
  return { document: doc, savedTo: 'offline' };
}

export async function deleteKnowledgeDocument(doc: KnowledgeDocument): Promise<void> {
  if (!doc.offlineOnly && isSupabaseConfigured && supabase) {
    const { data: sess } = await supabase.auth.getSession();
    if (sess.session) {
      const { error } = await supabase.functions.invoke(FN_KNOWLEDGE, {
        body: { action: 'delete', document_id: doc.id },
      });
      if (error) throw error;
    }
  }
  await idbDeleteDoc(doc.id);
  broadcastLocal('documents-updated', { deleted: doc.id });
}

export async function fetchKnowledgeDocuments(): Promise<KnowledgeDocument[]> {
  const localDocs = await getLocalDocuments();
  if (!isSupabaseConfigured || !supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return localDocs;
  }
  try {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session) return localDocs;
    const { data, error } = await supabase
      .from('documents')
      .select('id, source_type, file_name, mime_type, file_size, category, summary, chunk_count, status, created_at, updated_at')
      .order('updated_at', { ascending: false })
      .limit(200);
    if (error) return localDocs;
    const remote = (data as KnowledgeDocument[]) ?? [];
    const localOnly = localDocs.filter((d) => d.offlineOnly);
    return [...localOnly, ...remote];
  } catch {
    return localDocs;
  }
}

export async function analyzeChatKnowledgeGaps(days: number): Promise<string> {
  if (isSupabaseConfigured && supabase && (typeof navigator === 'undefined' || navigator.onLine)) {
    const { data: sess } = await supabase.auth.getSession();
    if (sess.session) {
      try {
        const { data, error } = await supabase.functions.invoke(FN_KNOWLEDGE, {
          body: { action: 'analyze_gaps', days },
        });
        if (!error && data?.analysis) return String(data.analysis);
      } catch {
        /* fall back to local gap summary */
      }
    }
  }
  const chats = await getLocalChats();
  if (chats.length === 0) return 'ยังไม่มีประวัติการสนทนาในเครื่องสำหรับวิเคราะห์ค่ะ ลองคุยกับน้องลิ้นจี่ก่อนนะคะ';
  const missing = chats.filter((c) => c.topic_tag === 'ไม่มีข้อมูล' && !c.learned_at);
  return [
    `วิเคราะห์ประวัติแชทในเครื่อง (${chats.length} รายการล่าสุด):`,
    `- คำถามที่ยังรอข้อมูลเพิ่ม: ${missing.length} ข้อ`,
    ...missing.slice(0, 5).map((m, i) => `  ${i + 1}) "${m.question}"`),
    missing.length === 0
      ? '- คำถามส่วนใหญ่มีคำตอบรองรับแล้ว สามารถกดสอนจากประวัติแชทเพื่อเพิ่มสำนวนพูดคุยที่เป็นกันเองเพิ่มเติมได้ค่ะ'
      : '- แนะนำให้อัปโหลดเอกสารโรงเรียนที่เกี่ยวข้อง หรือกดปุ่ม "สอนน้อง" ข้างคำถามเพื่อบันทึกเป็นความรู้ใหม่ค่ะ',
  ].join('\n');
}

/** ดึงข้อมูลความรู้ทั้งหมดจาก Supabase nong_lychee มาเก็บไว้ใน IndexedDB สำหรับโหลดแบบ Offline */
export async function syncOfflinePackFromSupabase(): Promise<{ documents: number; chunks: number }> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('ยังไม่ได้เชื่อมต่อ Supabase — สามารถเพิ่มไฟล์หรือนำเข้าไฟล์ .json เพื่อใช้ออฟไลน์ได้ทันที');
  }
  const { data, error } = await supabase.functions.invoke(FN_CHAT, {
    body: { action: 'offline_pack' },
  });
  if (error) throw error;
  const remoteDocs: KnowledgeDocument[] = Array.isArray(data?.documents)
    ? data.documents.map((d: any) => ({ ...d, offlineOnly: false }))
    : [];
  const remoteChunks: OfflineKnowledgeChunk[] = Array.isArray(data?.items)
    ? data.items.map((c: any) => ({
        id: String(c.id),
        document_id: String(c.document_id ?? `sync:${c.file_name}`),
        file_name: String(c.file_name),
        category: String(c.category ?? 'ทั่วไป'),
        content: String(c.content),
        updated_at: String(c.updated_at ?? new Date().toISOString()),
      }))
    : [];

  // เก็บเอกสารที่ผู้ใช้เพิ่มแบบ offlineOnly ไว้ด้วย แล้วแทนที่เฉพาะรายการที่ซิงก์มาจาก remote
  const existingDocs = await idbAll<KnowledgeDocument>(STORE_DOCS, memStore.docs);
  const existingChunks = await idbAll<OfflineKnowledgeChunk>(STORE_CHUNKS, memStore.chunks);
  const localDocs = existingDocs.filter((d) => d.offlineOnly);
  const localDocIds = new Set(localDocs.map((d) => d.id));
  const localChunks = existingChunks.filter((c) => localDocIds.has(c.document_id));

  memStore.docs.clear();
  memStore.chunks.clear();
  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_DOCS, STORE_CHUNKS], 'readwrite');
      tx.objectStore(STORE_DOCS).clear();
      tx.objectStore(STORE_CHUNKS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  await idbPutMany(STORE_DOCS, memStore.docs, [...localDocs, ...remoteDocs]);
  await idbPutMany(STORE_CHUNKS, memStore.chunks, [...localChunks, ...remoteChunks]);
  await setMeta('lastSyncedAt', data?.generated_at ?? new Date().toISOString());
  broadcastLocal('offline-updated');
  return { documents: remoteDocs.length, chunks: remoteChunks.length };
}

/** ส่งออกเป็น "Access Knowledge Pack (.json)" แยกสำหรับย้ายข้อมูลหรือสำรองแบบ Offline */
export async function exportAccessFilePack(): Promise<AccessPackFile> {
  const [documents, chunks] = await Promise.all([
    idbAll<KnowledgeDocument>(STORE_DOCS, memStore.docs),
    idbAll<OfflineKnowledgeChunk>(STORE_CHUNKS, memStore.chunks),
  ]);
  return {
    format: 'nong-lychee-access-pack/v1',
    schema: 'nong_lychee',
    exported_at: new Date().toISOString(),
    documents,
    chunks,
  };
}

/** นำเข้าไฟล์ Access Knowledge Pack (.json) ลงคลังออฟไลน์ในเครื่อง */
export async function importAccessFilePack(rawJson: string): Promise<{ documents: number; chunks: number }> {
  const parsed = JSON.parse(rawJson) as Partial<AccessPackFile>;
  if (parsed.format !== 'nong-lychee-access-pack/v1' || !Array.isArray(parsed.documents) || !Array.isArray(parsed.chunks)) {
    throw new Error('รูปแบบไฟล์ Access Knowledge Pack ไม่ถูกต้อง');
  }
  const now = new Date().toISOString();
  const docs: KnowledgeDocument[] = parsed.documents.map((d) => ({
    ...d,
    id: String(d.id),
    offlineOnly: d.offlineOnly ?? true,
    updated_at: d.updated_at || now,
  }));
  const chunks: OfflineKnowledgeChunk[] = parsed.chunks.map((c) => ({
    ...c,
    id: String(c.id),
    document_id: String(c.document_id),
    updated_at: c.updated_at || now,
  }));
  await idbPutMany(STORE_DOCS, memStore.docs, docs);
  await idbPutMany(STORE_CHUNKS, memStore.chunks, chunks);
  await setMeta('lastSyncedAt', now);
  broadcastLocal('offline-updated');
  return { documents: docs.length, chunks: chunks.length };
}

/** ลงทะเบียน Service Worker (เฉพาะโหมด Production Build เพื่อไม่รบกวน Vite HMR) */
export async function registerOfflineServiceWorker(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) return;
  try {
    await navigator.serviceWorker.register('/sw.js');
  } catch (e) {
    console.warn('SW registration skipped:', e);
  }
}

/** บันทึกหน้าเว็บและไฟล์สำคัญลง Cache API เพื่อให้เปิดเว็บแม้ไม่มีอินเทอร์เน็ต + ซิงก์ข้อมูลถ้าออนไลน์ */
export async function prepareFullOfflineMode(): Promise<{ appCached: boolean; syncedChunks: number }> {
  let appCached = false;
  if (typeof caches !== 'undefined' && typeof document !== 'undefined') {
    try {
      const urls = new Set<string>(['/', '/favicon.svg', '/logo-hadket-2026.png']);
      document.querySelectorAll<HTMLScriptElement>('script[src]').forEach((s) => {
        try {
          const u = new URL(s.src, location.origin);
          if (u.origin === location.origin && !u.pathname.startsWith('/@')) urls.add(u.pathname);
        } catch {
          /* ignore */
        }
      });
      document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]').forEach((l) => {
        try {
          const u = new URL(l.href, location.origin);
          if (u.origin === location.origin) urls.add(u.pathname);
        } catch {
          /* ignore */
        }
      });

      const cache = await caches.open(OFFLINE_CACHE_NAME);
      await Promise.all([...urls].map((u) => cache.add(u).catch(() => {})));
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CACHE_URLS', urls: [...urls] });
      }
      appCached = true;
    } catch (e) {
      console.warn('Cache API failed', e);
    }
  }

  let syncedChunks = 0;
  if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine) {
    try {
      const res = await syncOfflinePackFromSupabase();
      syncedChunks = res.chunks;
    } catch {
      /* ignore if edge offline */
    }
  }
  const status = await getOfflineStatus();
  broadcastLocal('offline-updated');
  return { appCached, syncedChunks: syncedChunks || status.chunkCount };
}

export async function getOfflineStatus(): Promise<OfflineStatus> {
  const [docs, chunks, chats, lastSyncedAt] = await Promise.all([
    idbAll<KnowledgeDocument>(STORE_DOCS, memStore.docs),
    idbAll<OfflineKnowledgeChunk>(STORE_CHUNKS, memStore.chunks),
    idbAll<ChatAnalyticsRow>(STORE_CHATS, memStore.chats),
    getMeta<string>('lastSyncedAt'),
  ]);

  let swCached = false;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const keys = await cache.keys();
      swCached = keys.length > 0;
    } catch {
      swCached = false;
    }
  }

  return {
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    swSupported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    swCached,
    documentCount: docs.length,
    chunkCount: chunks.length,
    chatCount: chats.length,
    lastSyncedAt,
  };
}

export function subscribeOfflineStatus(onChange: () => void): () => void {
  offlineListeners.add(onChange);
  if (typeof window !== 'undefined' && !statusWatchInitialized) {
    statusWatchInitialized = true;
    window.addEventListener('online', () => offlineListeners.forEach((f) => f()));
    window.addEventListener('offline', () => offlineListeners.forEach((f) => f()));
  }
  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BROADCAST_NAME);
      bc.onmessage = () => onChange();
    } catch {
      bc = null;
    }
  }
  return () => {
    offlineListeners.delete(onChange);
    bc?.close();
  };
}

/**
 * เชื่อมต่อช่องทาง Real-time ทั้ง Supabase (nong_lychee.chat_analytics, nong_lychee.documents)
 * และ BroadcastChannel สำหรับการทำงานแบบ Real-time ในเครื่อง/โหมดออฟไลน์
 */
export function subscribeRealtimeDashboard(callbacks: {
  enableSupabaseRealtime: boolean;
  onChatEvent: () => void;
  onDocumentEvent: () => void;
  onStateChange?: (state: RealtimeChannelState) => void;
}): () => void {
  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(BROADCAST_NAME);
      bc.onmessage = (ev) => {
        if (ev.data?.type === 'chat-added') callbacks.onChatEvent();
        else if (ev.data?.type === 'documents-updated' || ev.data?.type === 'offline-updated') callbacks.onDocumentEvent();
      };
    } catch {
      bc = null;
    }
  }

  let supaChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
  if (callbacks.enableSupabaseRealtime && supabase) {
    callbacks.onStateChange?.('connecting');
    supaChannel = supabase
      .channel('nong-lychee-live-dashboard')
      .on('postgres_changes', { event: '*', schema: 'nong_lychee', table: 'chat_analytics' }, () => {
        callbacks.onChatEvent();
      })
      .on('postgres_changes', { event: '*', schema: 'nong_lychee', table: 'documents' }, () => {
        callbacks.onDocumentEvent();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') callbacks.onStateChange?.('realtime');
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          callbacks.onStateChange?.('local-only');
        }
      });
  } else {
    callbacks.onStateChange?.('local-only');
  }

  return () => {
    bc?.close();
    if (supaChannel && supabase) void supabase.removeChannel(supaChannel);
  };
}
