-- =====================================================================
--  supabase/nong-lychee/access_setup.sql
--  สคริปต์ SQL สำหรับ "สิทธิ์และการเชื่อมต่อฐานข้อมูล (DB Access File)" ของน้องลิ้นจี่โดยเฉพาะ
--
--  ใช้ไฟล์นี้เมื่อ: คุณได้รัน schema.sql เวอร์ชันแรกไปแล้ว และต้องการอัปเกรดเฉพาะส่วน:
--   - ตาราง nong_lychee.documents (เก็บทะเบียนไฟล์อัปโหลด / สอนจากแชท / Drive)
--   - เชื่อม chat_analytics -> learned_at / learned_doc_id (ประวัติแชทที่นำมาสอนเป็นความรู้ใหม่)
--   - เปิด Real-time ผ่าน supabase_realtime สำหรับหน้าแดชบอร์ด
--   - RLS + Grants เฉพาะ nong_lychee.admins (ไม่แตะ schema public ของเว็บโรงเรียน)
--
--  หมายเหตุ: ถ้าติดตั้งใหม่ครั้งแรก สามารถรัน schema.sql ไฟล์เดียวได้ครบทั้งหมด
-- =====================================================================

create table if not exists nong_lychee.documents (
  id          uuid primary key default gen_random_uuid(),
  source_type text not null default 'UPLOAD' check (source_type in ('UPLOAD', 'DRIVE', 'TRAINED_CHAT', 'MANUAL')),
  external_id text unique,
  file_name   text not null,
  mime_type   text,
  file_size   bigint not null default 0,
  category    text not null default 'ทั่วไป',
  summary     text,
  chunk_count int not null default 0,
  status      text not null default 'READY' check (status in ('PROCESSING', 'READY', 'ERROR')),
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists documents_updated_at_idx on nong_lychee.documents (updated_at desc);

alter table nong_lychee.knowledge
  add column if not exists document_id uuid references nong_lychee.documents (id) on delete cascade;

create index if not exists knowledge_document_id_idx on nong_lychee.knowledge (document_id);

alter table nong_lychee.chat_analytics
  add column if not exists learned_at timestamptz,
  add column if not exists learned_doc_id uuid references nong_lychee.documents (id) on delete set null;

create or replace function nong_lychee.match_knowledge (
  query_embedding extensions.vector(768),
  match_threshold float default 0.4,
  match_count     int   default 6
)
returns table (
  id         uuid,
  file_name  text,
  category   text,
  content    text,
  similarity float
)
language sql stable
set search_path = nong_lychee, extensions, public
as $$
  select k.id, k.file_name, k.category, k.content,
         (1 - (k.embedding <=> query_embedding))::float as similarity
  from nong_lychee.knowledge k
  where k.embedding is not null
    and 1 - (k.embedding <=> query_embedding) > match_threshold
  order by k.embedding <=> query_embedding
  limit match_count;
$$;

alter table nong_lychee.documents enable row level security;

drop policy if exists "nong_lychee admins read documents" on nong_lychee.documents;
create policy "nong_lychee admins read documents" on nong_lychee.documents
  for select to authenticated
  using (nong_lychee.is_admin());

revoke all on nong_lychee.documents from public, anon, authenticated;
grant all    on nong_lychee.documents to service_role;
grant select on nong_lychee.documents to authenticated;

alter table nong_lychee.documents      replica identity full;
alter table nong_lychee.chat_analytics replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'nong_lychee' and tablename = 'chat_analytics'
    ) then
      alter publication supabase_realtime add table nong_lychee.chat_analytics;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'nong_lychee' and tablename = 'documents'
    ) then
      alter publication supabase_realtime add table nong_lychee.documents;
    end if;
  end if;
end $$;
