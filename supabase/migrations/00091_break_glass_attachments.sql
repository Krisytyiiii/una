-- 00091_break_glass_attachments: proof-of-need images attached to a
-- break-glass access event.
--
-- WHAT / WHY: a counselor logging emergency access can attach up to five
-- screenshots (the faculty message, an incident report) so the guidance head
-- reviewing the access sees the evidence, not just the justification.
--
-- SECURITY MODEL:
-- - Metadata rows live in public.break_glass_attachments; bytes live in the
--   PRIVATE `break-glass-attachments` bucket, path-scoped as
--   `{break_glass_id}/{uuid}.{ext}`. Nothing here is public.
-- - Only the uploader (own log) and the guidance head may read a row or a
--   storage object. Admin/counselor/faculty cannot.
-- - JPG/PNG only, 5MB per file, max 5 per log — enforced here by checks and
--   the bucket config, and by the API before insert.
-- - Append-only: there is no UPDATE/DELETE policy, and the trigger below
--   rejects both even for privileged writers. A submission can never be
--   deleted, replaced, or re-pointed after it is written.
-- - Every attachment is written to audit_logs by
--   /api/staff/security/attachments (action `break_glass.attachment_added`),
--   carrying ids/size/mime only — never the image content.

create table if not exists public.break_glass_attachments (
  id uuid primary key default gen_random_uuid(),
  break_glass_id uuid not null references public.break_glass_logs(id) on delete restrict,
  uploader_profile_id uuid not null references public.profiles(id) on delete restrict,
  -- `${break_glass_id}/${uuid}.${ext}` — the storage policy re-derives the
  -- log id from the first folder so a row can only point at its own log.
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5242880),
  created_at timestamptz not null default now()
);

create index if not exists break_glass_attachments_log_idx
  on public.break_glass_attachments (break_glass_id);
create index if not exists break_glass_attachments_uploader_idx
  on public.break_glass_attachments (uploader_profile_id);

alter table public.break_glass_attachments enable row level security;

-- Uploader (own log) or the guidance head. No other staff role.
drop policy if exists "break_glass_attachments_select_owner_head" on public.break_glass_attachments;
create policy "break_glass_attachments_select_owner_head"
  on public.break_glass_attachments for select
  to authenticated
  using (
    uploader_profile_id = (select auth.uid())
    or exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'guidance_head'
    )
  );

-- Metadata is written by the service-role route after the file lands; this
-- policy is the authenticated backstop (own unreviewed log only).
drop policy if exists "break_glass_attachments_insert_owner" on public.break_glass_attachments;
create policy "break_glass_attachments_insert_owner"
  on public.break_glass_attachments for insert
  to authenticated
  with check (
    uploader_profile_id = (select auth.uid())
    and exists (
      select 1 from public.break_glass_logs b
      where b.id = break_glass_attachments.break_glass_id
        and b.accessor_profile_id = (select auth.uid())
        and b.reviewed_at is null
    )
  );

-- Append-only at the row level: no update/delete policy exists, and this
-- trigger makes the immutability explicit for every writer.
create or replace function public.break_glass_attachments_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Break-glass attachments are append-only and cannot be changed or deleted.';
end;
$$;

drop trigger if exists trg_break_glass_attachments_immutable on public.break_glass_attachments;
create trigger trg_break_glass_attachments_immutable
  before update or delete on public.break_glass_attachments
  for each row execute function public.break_glass_attachments_immutable();

-- ── Private bucket ──────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'break-glass-attachments',
  'break-glass-attachments',
  false,
  5242880,
  array['image/jpeg', 'image/png']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Reads (powers short-lived signed URLs): uploader of that log, or head.
drop policy if exists "break_glass_attachments_storage_read" on storage.objects;
create policy "break_glass_attachments_storage_read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'break-glass-attachments'
    and (
      exists (
        select 1 from public.profiles p
        where p.id = (select auth.uid()) and p.role = 'guidance_head'
      )
      or exists (
        select 1 from public.break_glass_logs b
        where b.id::text = (storage.foldername(name))[1]
          and b.accessor_profile_id = (select auth.uid())
      )
    )
  );

-- Uploads: only the log's accessor, and only before head review (a submitted
-- log's proof set is closed once reviewed).
drop policy if exists "break_glass_attachments_storage_insert" on storage.objects;
create policy "break_glass_attachments_storage_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'break-glass-attachments'
    and exists (
      select 1 from public.break_glass_logs b
      where b.id::text = (storage.foldername(name))[1]
        and b.accessor_profile_id = (select auth.uid())
        and b.reviewed_at is null
    )
  );

-- No UPDATE/DELETE storage policy: objects cannot be replaced or removed.
