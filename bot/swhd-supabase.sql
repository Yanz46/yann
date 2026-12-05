-- Jalankan sekali di Supabase: Dashboard -> SQL Editor -> New query -> tempel -> Run.
-- Tabel daftar video + bucket penyimpanan PRIVAT. Hanya bot (kunci service_role / secret) yang bisa mengaksesnya.

create table if not exists public.swhd_videos (
  id          uuid primary key default gen_random_uuid(),
  owner       text not null,                 -- nomor WhatsApp pemilik video
  name        text not null,                 -- nama file asli
  path        text not null unique,          -- lokasi di storage: <nomor>/<id>.<ext>
  size        bigint not null default 0,
  mimetype    text,
  created_at  timestamptz not null default now()
);
create index if not exists swhd_videos_owner_idx on public.swhd_videos (owner, created_at);

-- RLS aktif tanpa policy = kunci publik (anon) tidak bisa membaca/menulis apa pun
alter table public.swhd_videos enable row level security;

-- bucket privat, maks 50 MB per file (batas paket gratis)
insert into storage.buckets (id, name, public, file_size_limit)
values ('swhd', 'swhd', false, 52428800)
on conflict (id) do nothing;
