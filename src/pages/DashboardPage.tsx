import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Database,
  Download,
  FileText,
  HardDrive,
  Loader2,
  LogOut,
  MessageSquarePlus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { Header } from '../components/Header';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { fetchExecutiveSummary } from '../lib/ai';
import {
  analyzeChatKnowledgeGaps,
  deleteKnowledgeDocument,
  exportAccessFilePack,
  fetchKnowledgeDocuments,
  getLocalChats,
  getOfflineStatus,
  importAccessFilePack,
  ingestSchoolFile,
  prepareFullOfflineMode,
  promoteChatOrManualKnowledge,
  subscribeOfflineStatus,
  subscribeRealtimeDashboard,
  type ChatAnalyticsRow,
  type KnowledgeDocument,
  type OfflineStatus,
  type RealtimeChannelState,
} from '../lib/nongLycheeAccess';

interface TopRow {
  topic_tag: string;
  mode: string;
  channel: string;
  total_questions: number;
  last_asked_at: string;
}

type Tab = 'realtime' | 'knowledge' | 'offline';

const CATEGORIES = [
  'ข้อมูลโรงเรียน',
  'รับสมัครเรียน',
  'ตารางเรียน/วิชาการ',
  'กิจกรรม/ปฏิทิน',
  'บุคลากร',
  'ระเบียบ/คู่มือ',
  'ลิ้นจี่เมืองจัง',
  'การพูดคุยที่เป็นกันเอง',
];

const SOURCE_LABEL: Record<string, string> = {
  UPLOAD: 'อัปโหลดไฟล์',
  DRIVE: 'Google Drive',
  TRAINED_CHAT: 'สอนจากแชท',
  MANUAL: 'สอนโดยตรง',
  SYNC: 'ซิงก์จากฐานข้อมูล',
};

const DEMO_TOP: TopRow[] = [
  { topic_tag: 'รับสมัครเรียน', mode: 'SCHOOL_INFO', channel: 'LINE', total_questions: 42, last_asked_at: new Date().toISOString() },
  { topic_tag: 'ลิ้นจี่เมืองจัง', mode: 'SCHOOL_INFO', channel: 'KIOSK_VOICE', total_questions: 31, last_asked_at: new Date().toISOString() },
  { topic_tag: 'ติววิทยาการคำนวณ', mode: 'TUTOR', channel: 'WEB', total_questions: 24, last_asked_at: new Date().toISOString() },
  { topic_tag: 'ตารางเรียน', mode: 'SCHOOL_INFO', channel: 'WEB', total_questions: 18, last_asked_at: new Date().toISOString() },
  { topic_tag: 'เงินอุดหนุน', mode: 'SCHOOL_INFO', channel: 'LINE', total_questions: 11, last_asked_at: new Date().toISOString() },
];

export function DashboardPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!isSupabaseConfigured);

  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-lychee-50 to-white">
      <Header route="dashboard" />
      <main className="mx-auto max-w-6xl px-4 py-6">
        {!ready ? (
          <p className="text-center text-lychee-700">กำลังโหลด…</p>
        ) : !isSupabaseConfigured ? (
          <Panel demo />
        ) : session ? (
          <Panel />
        ) : (
          <Login />
        )}
      </main>
    </div>
  );
}

function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErr('');
    const { error } = await supabase!.auth.signInWithPassword({ email, password });
    if (error) setErr('อีเมลหรือรหัสผ่านไม่ถูกต้อง');
    setLoading(false);
  };

  return (
    <form onSubmit={submit} className="card mx-auto mt-10 max-w-sm space-y-4 p-6">
      <h2 className="text-lg font-semibold text-lychee-700">เข้าสู่ระบบผู้บริหาร / แอดมิน</h2>
      <p className="text-xs text-lychee-900/70">ผู้ใช้ต้องอยู่ในตาราง nong_lychee.admins เท่านั้น (แยกจากระบบเว็บโรงเรียน)</p>
      <label className="block text-sm">
        อีเมล
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          className="mt-1 w-full rounded-xl border border-lychee-200 px-3 py-2 outline-none focus:ring-2 focus:ring-lychee-200"
        />
      </label>
      <label className="block text-sm">
        รหัสผ่าน
        <input
          type="password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          className="mt-1 w-full rounded-xl border border-lychee-200 px-3 py-2 outline-none focus:ring-2 focus:ring-lychee-200"
        />
      </label>
      {err && (
        <p className="text-sm text-red-600" role="alert">
          {err}
        </p>
      )}
      <button className="btn btn-primary w-full" disabled={loading}>
        {loading ? <Loader2 className="animate-spin" size={16} /> : null} เข้าสู่ระบบ
      </button>
    </form>
  );
}

function Panel({ demo = false }: { demo?: boolean }) {
  const [tab, setTab] = useState<Tab>('realtime');
  const [top, setTop] = useState<TopRow[]>(demo ? DEMO_TOP : []);
  const [rows, setRows] = useState<ChatAnalyticsRow[]>([]);
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [offlineInfo, setOfflineInfo] = useState<OfflineStatus | null>(null);
  const [rtState, setRtState] = useState<RealtimeChannelState>('local-only');
  const [livePulse, setLivePulse] = useState(false);
  const [lastLiveAt, setLastLiveAt] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [days, setDays] = useState(7);
  const [summary, setSummary] = useState('');
  const [sumLoading, setSumLoading] = useState(false);
  const [gapAnalysis, setGapAnalysis] = useState('');
  const [gapLoading, setGapLoading] = useState(false);

  // อัปโหลดไฟล์ & สอนความรู้
  const [uploadCat, setUploadCat] = useState(CATEGORIES[0]);
  const [genQa, setGenQa] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const packImportRef = useRef<HTMLInputElement>(null);

  // ฟอร์มสอนความรู้ / การพูดคุยที่เป็นกันเอง (ทั้งสอนเองและสอนต่อจากประวัติแชท)
  const [teachChatId, setTeachChatId] = useState<string | undefined>(undefined);
  const [teachQ, setTeachQ] = useState('');
  const [teachA, setTeachA] = useState('');
  const [teachCat, setTeachCat] = useState('การพูดคุยที่เป็นกันเอง');
  const [teachSaving, setTeachSaving] = useState(false);

  const [offlineBusy, setOfflineBusy] = useState(false);

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  }, []);

  const refreshOffline = useCallback(() => {
    void getOfflineStatus().then(setOfflineInfo);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');

    const localChats = await getLocalChats();
    const docList = await fetchKnowledgeDocuments();
    setDocs(docList);
    refreshOffline();

    if (demo || !supabase) {
      setRows(localChats);
      if (localChats.length > 0) {
        setTop(buildTopTopicsFromRows(localChats));
      } else {
        setTop(DEMO_TOP);
      }
      setLoading(false);
      return;
    }

    const adm = await supabase.rpc('is_admin');
    if (adm.error) {
      setErr('เชื่อมต่อฐานข้อมูลน้องลิ้นจี่ไม่สำเร็จ (ตรวจสอบว่ารัน supabase/nong-lychee/schema.sql แล้ว และเพิ่ม nong_lychee ใน Exposed schemas)');
      setRows(localChats);
      setLoading(false);
      return;
    }
    if (adm.data !== true) {
      setTop([]);
      setRows([]);
      setErr('บัญชีนี้ยังไม่ได้รับสิทธิ์ดูแดชบอร์ดน้องลิ้นจี่ — ให้ผู้ดูแลระบบเพิ่มบัญชีในตาราง nong_lychee.admins');
      setLoading(false);
      return;
    }

    const since = new Date(Date.now() - days * 86400_000).toISOString();
    const [t, r] = await Promise.all([
      supabase.from('executive_top_topics').select('*'),
      supabase
        .from('chat_analytics')
        .select('id,channel,mode,user_role,question,topic_tag,ai_response,emotion_used,learned_at,learned_doc_id,created_at')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);
    if (t.error || r.error) setErr('โหลดข้อมูลไม่สำเร็จ (ตรวจสอบว่ารัน supabase/nong-lychee/schema.sql หรือ access_setup.sql แล้ว)');
    const remoteRows = (r.data as ChatAnalyticsRow[]) ?? [];
    setTop((t.data as TopRow[]) ?? []);
    setRows([...localChats, ...remoteRows]);
    setLoading(false);
  }, [days, demo, refreshOffline]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => subscribeOfflineStatus(refreshOffline), [refreshOffline]);

  // Real-time stream: Supabase Realtime + BroadcastChannel ข้ามแท็บในเครื่อง
  useEffect(() => {
    const triggerPulse = () => {
      setLivePulse(true);
      setLastLiveAt(new Date().toLocaleTimeString('th-TH'));
      setTimeout(() => setLivePulse(false), 1800);
    };
    return subscribeRealtimeDashboard({
      enableSupabaseRealtime: !demo && Boolean(supabase),
      onChatEvent: () => {
        triggerPulse();
        void load();
      },
      onDocumentEvent: () => {
        triggerPulse();
        void fetchKnowledgeDocuments().then(setDocs);
        refreshOffline();
      },
      onStateChange: setRtState,
    });
  }, [demo, load, refreshOffline]);

  const byChannel = useMemo(() => count(rows, (r) => r.channel), [rows]);
  const byMode = useMemo(() => count(rows, (r) => r.mode), [rows]);
  const byRole = useMemo(() => count(rows, (r) => r.user_role ?? 'ทั่วไป'), [rows]);
  const maxTop = Math.max(1, ...top.map((x) => Number(x.total_questions)));

  const summarize = async () => {
    setSumLoading(true);
    setSummary('');
    try {
      setSummary(
        demo
          ? 'ตัวอย่างรายงาน: เมื่อเชื่อมต่อ Supabase + Gemini API ระบบจะสรุปแนวโน้มคำถามจากทุกช่องทางให้อัตโนมัติ (ตอนนี้สามารถอัปโหลดไฟล์และทดสอบถาม-ตอบ Real-time ในโหมดในเครื่องได้ทันที)'
          : await fetchExecutiveSummary(days),
      );
    } catch {
      setSummary('สร้างรายงานไม่สำเร็จ ตรวจสอบว่า Deploy Edge Function nong-lychee-chat, ตั้งค่า NONG_LYCHEE_GEMINI_API_KEY แล้ว และบัญชีนี้อยู่ใน nong_lychee.admins');
    }
    setSumLoading(false);
  };

  const runGapAnalysis = async () => {
    setGapLoading(true);
    try {
      setGapAnalysis(await analyzeChatKnowledgeGaps(days));
    } catch {
      setGapAnalysis('วิเคราะห์ประวัติแชทไม่สำเร็จ ลองใหม่อีกครั้งค่ะ');
    }
    setGapLoading(false);
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setErr('');
    let okCount = 0;
    let savedMode = '';
    for (const file of Array.from(fileList)) {
      try {
        const res = await ingestSchoolFile(file, {
          category: uploadCat,
          generateQa: genQa,
          onProgress: (st) => setUploadStage(st),
        });
        okCount++;
        savedMode = res.savedTo === 'supabase+offline' ? 'ฐานข้อมูล Supabase + แคชออฟไลน์' : 'คลังออฟไลน์ในเครื่อง';
      } catch (e: any) {
        setErr(e?.message || `อัปโหลดไฟล์ ${file.name} ไม่สำเร็จ`);
      }
    }
    setUploading(false);
    setUploadStage('');
    if (okCount > 0) {
      flashToast(`เรียนรู้เอกสาร ${okCount} ไฟล์สำเร็จ (${savedMode}) — น้องลิ้นจี่พร้อมใช้ตอบทันที!`);
      await load();
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const saveTeaching = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teachQ.trim() || !teachA.trim()) return;
    setTeachSaving(true);
    setErr('');
    try {
      const res = await promoteChatOrManualKnowledge({
        chatId: teachChatId,
        question: teachQ,
        answer: teachA,
        category: teachCat,
      });
      flashToast(
        res.savedTo === 'supabase+offline'
          ? 'บันทึกองค์ความรู้ใหม่ลง Supabase และแคชออฟไลน์แล้ว!'
          : 'บันทึกองค์ความรู้ลงคลังออฟไลน์ในเครื่องแล้ว! ลองถามน้องลิ้นจี่ได้เลย',
      );
      setTeachChatId(undefined);
      setTeachQ('');
      setTeachA('');
      await load();
    } catch (e2: any) {
      setErr(e2?.message || 'บันทึกความรู้ไม่สำเร็จ');
    }
    setTeachSaving(false);
  };

  const handleDeleteDoc = async (doc: KnowledgeDocument) => {
    setErr('');
    try {
      await deleteKnowledgeDocument(doc);
      flashToast(`ลบเอกสาร "${doc.file_name}" แล้ว`);
      await load();
    } catch (e: any) {
      setErr(e?.message || 'ลบเอกสารไม่สำเร็จ');
    }
  };

  const runOfflineCache = async () => {
    setOfflineBusy(true);
    setErr('');
    try {
      const res = await prepareFullOfflineMode();
      refreshOffline();
      flashToast(`โหลดเตรียมใช้งาน Offline เรียบร้อย (มีข้อมูลความรู้ในเครื่อง ${res.syncedChunks} ชิ้น${res.appCached ? ' + แคชตัวเว็บแล้ว' : ''})`);
    } catch (e: any) {
      setErr(e?.message || 'เตรียมข้อมูลออฟไลน์ไม่สำเร็จ');
    }
    setOfflineBusy(false);
  };

  const downloadAccessPack = async () => {
    const pack = await exportAccessFilePack();
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nong-lychee-access-pack-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    flashToast(`ส่งออก Access File (${pack.documents.length} เอกสาร, ${pack.chunks.length} ชิ้นข้อมูล) แล้ว`);
  };

  const handleImportPack = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setErr('');
    try {
      const raw = await file.text();
      const res = await importAccessFilePack(raw);
      flashToast(`นำเข้า Access Pack สำเร็จ (${res.documents} เอกสาร, ${res.chunks} ชิ้นข้อมูล)`);
      await load();
    } catch (e: any) {
      setErr(e?.message || 'นำเข้าไฟล์ Access Pack ไม่สำเร็จ');
    }
    if (packImportRef.current) packImportRef.current.value = '';
  };

  return (
    <div className="space-y-5">
      {demo && (
        <p className="rounded-2xl bg-amber-50 px-4 py-2.5 text-sm text-amber-800 ring-1 ring-amber-200">
          โหมดทดสอบในเครื่อง / ออฟไลน์ — อัปโหลดเอกสารโรงเรียน สอนคำถามพูดคุย และดูแชทอัปเดต Real-time ข้ามแท็บได้ทันที (เชื่อมต่อ Supabase เมื่อต้องการเก็บขึ้นคลาวด์ร่วมกันทุกอุปกรณ์)
        </p>
      )}

      {/* แถบหัวข้อ + สถานะ Real-time + แท็บเมนู */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="text-xl font-semibold text-lychee-700">ศูนย์บริหารคลังความรู้ & แดชบอร์ดน้องลิ้นจี่</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium ${
                rtState === 'realtime'
                  ? 'bg-leaf-50 text-leaf-700 ring-1 ring-leaf-200'
                  : 'bg-lychee-50 text-lychee-700 ring-1 ring-lychee-200'
              }`}
            >
              <Radio size={12} className={livePulse ? 'animate-ping text-leaf-600' : ''} aria-hidden />
              {rtState === 'realtime'
                ? 'Real-time Supabase (nong_lychee)'
                : rtState === 'connecting'
                  ? 'กำลังเชื่อมต่อ Real-time…'
                  : 'Real-time ในเครื่อง (ข้ามแท็บสด)'}
            </span>
            {lastLiveAt && <span className="text-lychee-900/60">อัปเดตสดเมื่อ {lastLiveAt}</span>}
          </div>
        </div>

        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="rounded-full border border-lychee-200 bg-white px-3 py-1.5 text-sm"
          aria-label="ช่วงเวลา"
        >
          {[1, 7, 30, 90].map((d) => (
            <option key={d} value={d}>
              {d} วันล่าสุด
            </option>
          ))}
        </select>
        <button className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> รีเฟรช
        </button>
        {!demo && (
          <button className="btn btn-ghost" onClick={() => void supabase!.auth.signOut()}>
            <LogOut size={15} /> ออกจากระบบ
          </button>
        )}
      </div>

      {/* ปุ่มแท็บ */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="หมวดแดชบอร์ด">
        <button
          role="tab"
          aria-selected={tab === 'realtime'}
          onClick={() => setTab('realtime')}
          className={`btn ${tab === 'realtime' ? 'btn-primary' : 'btn-ghost'}`}
        >
          <Radio size={15} /> ภาพรวม Real-time & สอนจากแชท
        </button>
        <button
          role="tab"
          aria-selected={tab === 'knowledge'}
          onClick={() => setTab('knowledge')}
          className={`btn ${tab === 'knowledge' ? 'btn-primary' : 'btn-ghost'}`}
        >
          <Upload size={15} /> อัปโหลดเอกสาร & สอนพูดคุย ({docs.length})
        </button>
        <button
          role="tab"
          aria-selected={tab === 'offline'}
          onClick={() => setTab('offline')}
          className={`btn ${tab === 'offline' ? 'btn-primary' : 'btn-ghost'}`}
        >
          <Database size={15} /> โหลด Offline & Access File
        </button>
      </div>

      {err && (
        <p className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700" role="alert">
          {err}
        </p>
      )}
      {toast && (
        <p className="rounded-xl bg-leaf-50 px-4 py-2.5 text-sm font-medium text-leaf-800 ring-1 ring-leaf-200" role="status">
          ✓ {toast}
        </p>
      )}

      {/* ==================== TAB 1: REALTIME OVERVIEW & LEARN FROM CHAT ==================== */}
      {tab === 'realtime' && (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
            <section className="card p-5">
              <h3 className="mb-3 font-medium">Top 10 หัวข้อยอดฮิต (Real-time)</h3>
              {top.length === 0 ? (
                <p className="text-sm text-lychee-900/60">ยังไม่มีข้อมูล — ลองคุยกับน้องลิ้นจี่ในหน้าแรกเพื่อดูสถิติขึ้นแบบ Real-time</p>
              ) : (
                <ol className="space-y-2.5">
                  {top.map((t, i) => (
                    <li key={`${t.topic_tag}-${t.mode}-${t.channel}`}>
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="truncate">
                          <b>{i + 1}.</b> {t.topic_tag}{' '}
                          <span className="text-xs text-lychee-900/50">
                            · {t.channel} · {t.mode === 'TUTOR' ? 'ติวเตอร์' : 'ข้อมูลโรงเรียน'}
                          </span>
                        </span>
                        <span className="font-semibold text-lychee-700">{t.total_questions}</span>
                      </div>
                      <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-lychee-50">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-lychee-400 to-lychee-600 transition-all duration-300"
                          style={{ width: `${(Number(t.total_questions) / maxTop) * 100}%` }}
                        />
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section className="card space-y-4 p-5">
              <Stat title="ตามช่องทาง" data={byChannel} demo={demo && rows.length === 0} />
              <Stat title="ตามโหมด" data={byMode} demo={demo && rows.length === 0} />
              <Stat title="ตามผู้ถาม" data={byRole} demo={demo && rows.length === 0} />
              <p className="text-xs text-lychee-900/60">
                {rows.length > 0 ? `บันทึกสนทนาทั้งหมด ${rows.length} รายการ (อัปเดตสดอัตโนมัติ)` : ''}
              </p>
            </section>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <section className="card p-5">
              <div className="mb-3 flex items-center gap-2">
                <h3 className="mr-auto font-medium">รายงานสรุปผู้บริหารโดย Gemini</h3>
                <button className="btn btn-primary" onClick={() => void summarize()} disabled={sumLoading}>
                  {sumLoading ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} สร้างรายงาน
                </button>
              </div>
              {summary ? (
                <div className="whitespace-pre-wrap rounded-2xl bg-lychee-50 p-4 text-sm leading-relaxed">{summary}</div>
              ) : (
                <p className="text-sm text-lychee-900/60">กดปุ่มเพื่อให้ AI สรุปแนวโน้มคำถามและข้อเสนอแนะ</p>
              )}
            </section>

            <section className="card p-5">
              <div className="mb-3 flex items-center gap-2">
                <h3 className="mr-auto font-medium">วิเคราะห์คำถามที่น้องลิ้นจี่ควรเรียนรู้เพิ่ม</h3>
                <button className="btn btn-ghost" onClick={() => void runGapAnalysis()} disabled={gapLoading}>
                  {gapLoading ? <Loader2 size={15} className="animate-spin" /> : <BookOpen size={15} />} วิเคราะห์แชท
                </button>
              </div>
              {gapAnalysis ? (
                <div className="whitespace-pre-wrap rounded-2xl bg-leaf-50 p-4 text-sm leading-relaxed text-leaf-900">
                  {gapAnalysis}
                </div>
              ) : (
                <p className="text-sm text-lychee-900/60">
                  วิเคราะห์จากประวัติการสนทนาว่าเรื่องใดถูกถามบ่อยหรือยังไม่มีเอกสาร เพื่อนำมาสอนหรืออัปโหลดเพิ่ม
                </p>
              )}
            </section>
          </div>

          {/* ประวัติสนทนา Real-time พร้อมปุ่มสอนเป็นความรู้ */}
          <section className="card overflow-x-auto p-5">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h3 className="mr-auto font-medium">ประวัติสนทนาล่าสุด (Real-time) · คลิก “สอนน้อง” เพื่อเก็บเป็นความรู้ใหม่</h3>
              <span className="text-xs text-lychee-900/60">แสดงสูงสุด 30 รายการล่าสุด</span>
            </div>
            {rows.length === 0 ? (
              <p className="text-sm text-lychee-900/60">
                ยังไม่มีประวัติสนทนา — ลองเปิดหน้าแรกหรือหน้า Smart Kiosk แล้วลองถามน้องลิ้นจี่ดูนะคะ แถวใหม่จะเด้งขึ้นมาตรงนี้ทันที
              </p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-lychee-900/60">
                  <tr>
                    <th className="py-1.5 pr-3">เวลา</th>
                    <th className="pr-3">ช่องทาง / ผู้ถาม</th>
                    <th className="pr-3">หมวด</th>
                    <th className="pr-3">คำถาม & คำตอบ</th>
                    <th className="text-right">คลังความรู้</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 30).map((r) => (
                    <tr key={r.id} className="border-t border-lychee-50 align-top">
                      <td className="whitespace-nowrap py-2 pr-3 text-xs text-lychee-900/70">
                        {new Date(r.created_at).toLocaleString('th-TH')}
                      </td>
                      <td className="whitespace-nowrap pr-3 text-xs">
                        <span className="font-medium">{r.channel}</span>
                        <br />
                        <span className="text-lychee-900/60">{r.user_role ?? 'ทั่วไป'}</span>
                      </td>
                      <td className="whitespace-nowrap pr-3 text-xs">
                        <span className="rounded-full bg-lychee-50 px-2 py-0.5 text-lychee-700">{r.topic_tag}</span>
                      </td>
                      <td className="max-w-md py-2 pr-3">
                        <p className="font-medium text-lychee-900">{r.question}</p>
                        {r.ai_response && <p className="mt-0.5 line-clamp-2 text-xs text-lychee-900/70">↳ {r.ai_response}</p>}
                      </td>
                      <td className="whitespace-nowrap py-2 text-right">
                        {r.learned_at ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-leaf-50 px-2.5 py-1 text-xs font-medium text-leaf-700">
                            <CheckCircle2 size={13} /> เรียนรู้แล้ว
                          </span>
                        ) : (
                          <button
                            className="btn btn-ghost !px-3 !py-1 text-xs"
                            onClick={() => {
                              setTeachChatId(r.id);
                              setTeachQ(r.question);
                              setTeachA(r.ai_response ?? '');
                              setTeachCat(r.topic_tag === 'ไม่มีข้อมูล' ? 'ข้อมูลโรงเรียน' : r.topic_tag || 'การพูดคุยที่เป็นกันเอง');
                              setTab('knowledge');
                            }}
                          >
                            <MessageSquarePlus size={13} /> สอนน้อง
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 2: FILE UPLOAD & CONVERSATION TRAINING ==================== */}
      {tab === 'knowledge' && (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            {/* อัปโหลดเอกสารโรงเรียน */}
            <section className="card space-y-4 p-5">
              <div>
                <h3 className="text-base font-semibold text-lychee-700">อัปโหลดเอกสารเกี่ยวกับโรงเรียน</h3>
                <p className="text-xs text-lychee-900/70">
                  รองรับไฟล์ .pdf, .docx (Word), .txt, .md, .csv, .json, .html และรูปภาพประกาศ (.png/.jpg)
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium text-lychee-900/80">
                  หมวดหมู่เอกสาร
                  <select
                    value={uploadCat}
                    onChange={(e) => setUploadCat(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-lychee-200 bg-white px-3 py-2 text-sm"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-lychee-100 bg-lychee-50/50 p-3 text-xs text-lychee-900">
                  <input
                    type="checkbox"
                    checked={genQa}
                    onChange={(e) => setGenQa(e.target.checked)}
                    className="accent-lychee-600"
                  />
                  <span>ให้ AI สรุปและแตกเป็นคู่คำถาม-ตอบพูดคุยด้วย (เมื่อเชื่อม Gemini)</span>
                </label>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  void handleFiles(e.dataTransfer.files);
                }}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && fileInputRef.current?.click()}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition ${
                  dragOver ? 'border-lychee-500 bg-lychee-50' : 'border-lychee-200 bg-lychee-50/30 hover:border-lychee-400'
                }`}
              >
                {uploading ? (
                  <Loader2 size={28} className="animate-spin text-lychee-600" />
                ) : (
                  <Upload size={28} className="text-lychee-600" />
                )}
                <p className="mt-2 text-sm font-medium text-lychee-800">
                  {uploading ? uploadStage || 'กำลังประมวลผลเอกสาร…' : 'คลิกเลือกไฟล์ หรือลากไฟล์มาวางตรงนี้'}
                </p>
                <p className="mt-1 text-xs text-lychee-900/60">ระบบจะแยกเนื้อหา เตรียมบริบทโรงเรียน และเก็บลงฐานข้อมูล + แคชออฟไลน์</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onChange={(e) => void handleFiles(e.target.files)}
                />
              </div>
            </section>

            {/* สอนองค์ความรู้ & สำนวนพูดคุยที่เป็นกันเอง */}
            <form onSubmit={saveTeaching} className="card space-y-3 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold text-lychee-700">
                    {teachChatId ? 'สอนน้องจากประวัติสนทนา' : 'สอนความรู้และสำนวนพูดคุยที่เป็นกันเอง'}
                  </h3>
                  <p className="text-xs text-lychee-900/70">กำหนดคำถามที่พบบ่อยและวิธีตอบที่อบอุ่นเป็นกันเองให้น้องลิ้นจี่จำไว้ใช้</p>
                </div>
                {teachChatId && (
                  <button
                    type="button"
                    className="text-xs text-lychee-600 underline"
                    onClick={() => {
                      setTeachChatId(undefined);
                      setTeachQ('');
                      setTeachA('');
                    }}
                  >
                    ยกเลิก
                  </button>
                )}
              </div>

              <label className="block text-xs font-medium text-lychee-900/80">
                หมวดหมู่
                <select
                  value={teachCat}
                  onChange={(e) => setTeachCat(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-lychee-200 bg-white px-3 py-2 text-sm"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-medium text-lychee-900/80">
                คำถาม / ประโยคที่ผู้ถามมักใช้
                <input
                  required
                  value={teachQ}
                  onChange={(e) => setTeachQ(e.target.value)}
                  placeholder="เช่น รับสมัครนักเรียนใหม่ช่วงไหน หรือ วันนี้โรงเรียนมีกิจกรรมอะไร"
                  className="mt-1 w-full rounded-xl border border-lychee-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-lychee-200"
                />
              </label>

              <label className="block text-xs font-medium text-lychee-900/80">
                คำตอบแบบเป็นกันเองสำหรับน้องลิ้นจี่
                <textarea
                  required
                  rows={3}
                  value={teachA}
                  onChange={(e) => setTeachA(e.target.value)}
                  placeholder="เช่น ช่วงรับสมัครนักเรียนใหม่จะเปิดประมาณเดือนมีนาคมค่ะ คุณพ่อคุณแม่เตรียมสำเนาทะเบียนบ้านกับสูติบัตรน้องมาได้เลยนะคะ น้องลิ้นจี่ยินดีต้อนรับเลยค่ะ"
                  className="mt-1 w-full rounded-xl border border-lychee-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-lychee-200"
                />
              </label>

              <button type="submit" disabled={teachSaving} className="btn btn-primary w-full">
                {teachSaving ? <Loader2 size={15} className="animate-spin" /> : <MessageSquarePlus size={15} />}
                บันทึกเป็นองค์ความรู้ใหม่ให้น้องลิ้นจี่
              </button>
            </form>
          </div>

          {/* รายการเอกสารและความรู้ที่จัดเก็บแล้ว */}
          <section className="card p-5">
            <h3 className="mb-3 font-medium">คลังเอกสารและความรู้ของน้องลิ้นจี่ ({docs.length} รายการ)</h3>
            {docs.length === 0 ? (
              <p className="text-sm text-lychee-900/60">
                ยังไม่มีเอกสารที่อัปโหลด — ลองอัปโหลดไฟล์ .pdf, .docx, .txt หรือสอนคำถามด้านบนได้เลยค่ะ น้องลิ้นจี่จะนำไปใช้ตอบคำถามทันที
              </p>
            ) : (
              <div className="divide-y divide-lychee-50">
                {docs.map((doc) => (
                  <div key={doc.id} className="flex flex-wrap items-start gap-3 py-3">
                    <FileText size={18} className="mt-0.5 shrink-0 text-lychee-600" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-lychee-900">{doc.file_name}</span>
                        <span className="rounded-full bg-lychee-50 px-2 py-0.5 text-[11px] text-lychee-700">
                          {SOURCE_LABEL[doc.source_type] ?? doc.source_type}
                        </span>
                        <span className="rounded-full bg-leaf-50 px-2 py-0.5 text-[11px] text-leaf-700">{doc.category}</span>
                        {doc.offlineOnly && (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800">เก็บในเครื่อง</span>
                        )}
                      </div>
                      {doc.summary && <p className="mt-1 text-xs text-lychee-900/75">{doc.summary}</p>}
                      <p className="mt-1 text-[11px] text-lychee-900/50">
                        {doc.chunk_count} ส่วนความรู้ · อัปเดตเมื่อ {new Date(doc.updated_at).toLocaleString('th-TH')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteDoc(doc)}
                      className="btn btn-ghost !p-2 text-red-600 hover:bg-red-50"
                      aria-label={`ลบ ${doc.file_name}`}
                      title="ลบเอกสารนี้"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 3: OFFLINE LOADING & SEPARATE ACCESS FILE ==================== */}
      {tab === 'offline' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="card space-y-4 p-5">
            <div className="flex items-center gap-2">
              {offlineInfo?.online ?? true ? (
                <Wifi size={20} className="text-leaf-600" />
              ) : (
                <WifiOff size={20} className="text-amber-600" />
              )}
              <h3 className="text-base font-semibold text-lychee-700">การโหลดและใช้งานแบบ Offline</h3>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
              <div className="rounded-2xl bg-lychee-50 p-3">
                <p className="text-xs text-lychee-900/60">สถานะเครือข่าย</p>
                <p className="mt-0.5 font-semibold text-lychee-800">{offlineInfo?.online ? 'ออนไลน์' : 'ออฟไลน์'}</p>
              </div>
              <div className="rounded-2xl bg-lychee-50 p-3">
                <p className="text-xs text-lychee-900/60">ความรู้ในเครื่อง</p>
                <p className="mt-0.5 font-semibold text-lychee-800">
                  {offlineInfo?.documentCount ?? 0} เอกสาร · {offlineInfo?.chunkCount ?? 0} ชิ้น
                </p>
              </div>
              <div className="rounded-2xl bg-lychee-50 p-3">
                <p className="text-xs text-lychee-900/60">แคชตัวเว็บ Offline</p>
                <p className="mt-0.5 font-semibold text-lychee-800">{offlineInfo?.swCached ? 'พร้อมใช้งาน ✓' : 'ยังไม่แคช'}</p>
              </div>
            </div>

            <p className="text-xs leading-relaxed text-lychee-900/75">
              กดปุ่มด้านล่างเพื่อให้เบราว์เซอร์โหลดหน้าเว็บ ไฟล์ไอคอน และคลังความรู้โรงเรียนทั้งหมดจากฐานข้อมูลเก็บไว้ใน IndexedDB + Cache Storage
              ทำให้ตู้ Smart Kiosk และหน้าเว็บยังคงเปิดใช้งานและตอบคำถามจากเอกสารที่อัปโหลดไว้ได้แม้ไม่มีอินเทอร์เน็ต
            </p>

            {offlineInfo?.lastSyncedAt && (
              <p className="text-xs text-leaf-700">
                ซิงก์คลังออฟไลน์ล่าสุด: {new Date(offlineInfo.lastSyncedAt).toLocaleString('th-TH')}
              </p>
            )}

            <button className="btn btn-primary w-full" onClick={() => void runOfflineCache()} disabled={offlineBusy}>
              {offlineBusy ? <Loader2 size={16} className="animate-spin" /> : <HardDrive size={16} />}
              โหลดเว็บ & ซิงก์ข้อมูลไว้ใช้ออฟไลน์ตอนนี้
            </button>
          </section>

          <section className="card space-y-4 p-5">
            <div className="flex items-center gap-2">
              <ShieldCheck size={20} className="text-lychee-600" />
              <h3 className="text-base font-semibold text-lychee-700">Access File แยกและการแยกฐานข้อมูล 100%</h3>
            </div>

            <div className="space-y-2 rounded-2xl bg-lychee-50/70 p-4 text-xs text-lychee-900/80">
              <p>
                <b>1. Frontend Access Module แยก:</b> <code>src/lib/nongLycheeAccess.ts</code> — รวมศูนย์คำสั่งเชื่อมฐานข้อมูล <code>nong_lychee</code>, Realtime, IndexedDB และค้นหาภาษาไทยแบบออฟไลน์
              </p>
              <p>
                <b>2. SQL Access File แยก:</b> <code>supabase/nong-lychee/access_setup.sql</code> และ <code>schema.sql</code> — แยก schema <code>nong_lychee</code> ออกจาก schema <code>public</code> ของเว็บโรงเรียน 100%
              </p>
              <p>
                <b>3. Edge Function อัปโหลด & เทรน:</b> <code>nong-lychee-knowledge</code> — ตรวจสิทธิ์เฉพาะผู้ใช้ใน <code>nong_lychee.admins</code>
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <button type="button" className="btn btn-ghost flex-1" onClick={() => void downloadAccessPack()}>
                <Download size={15} /> ส่งออก Access Pack (.json)
              </button>
              <button type="button" className="btn btn-ghost flex-1" onClick={() => packImportRef.current?.click()}>
                <Upload size={15} /> นำเข้า Access Pack (.json)
              </button>
              <input
                ref={packImportRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleImportPack(e.target.files)}
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function buildTopTopicsFromRows(rows: ChatAnalyticsRow[]): TopRow[] {
  const map = new Map<string, TopRow>();
  for (const r of rows) {
    const k = `${r.topic_tag}::${r.mode}::${r.channel}`;
    const prev = map.get(k);
    if (prev) {
      prev.total_questions++;
      if (r.created_at > prev.last_asked_at) prev.last_asked_at = r.created_at;
    } else {
      map.set(k, {
        topic_tag: r.topic_tag,
        mode: r.mode,
        channel: r.channel,
        total_questions: 1,
        last_asked_at: r.created_at,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.total_questions - a.total_questions).slice(0, 10);
}

function count<T>(rows: T[], key: (r: T) => string): [string, number][] {
  const m = new Map<string, number>();
  rows.forEach((r) => m.set(key(r), (m.get(key(r)) ?? 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function Stat({ title, data, demo }: { title: string; data: [string, number][]; demo: boolean }) {
  const list = demo
    ? ([
        ['LINE', 53],
        ['WEB', 42],
        ['KIOSK_VOICE', 31],
      ] as [string, number][]).slice(0, title === 'ตามช่องทาง' ? 3 : 2)
    : data;
  const total = list.reduce((s, [, n]) => s + n, 0) || 1;
  return (
    <div>
      <h4 className="mb-1.5 text-sm font-medium">{title}</h4>
      <div className="flex flex-wrap gap-2">
        {list.length === 0 && <span className="text-xs text-lychee-900/60">ไม่มีข้อมูล</span>}
        {list.map(([k, n]) => (
          <span key={k} className="rounded-full bg-lychee-50 px-3 py-1 text-xs text-lychee-700">
            {k} <b>{n}</b> ({Math.round((n / total) * 100)}%)
          </span>
        ))}
      </div>
    </div>
  );
}
