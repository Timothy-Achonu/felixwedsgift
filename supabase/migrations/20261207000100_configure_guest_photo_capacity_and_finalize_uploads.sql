-- Keep the admission cap in the database. Raising it requires an explicit
-- operator update to this private row, and the reservation RPC still enforces it.
create table if not exists public.photo_upload_capacity (
  singleton boolean primary key default true check (singleton),
  max_retained_photos integer not null default 500
    check (max_retained_photos between 1 and 100000)
);

insert into public.photo_upload_capacity (singleton, max_retained_photos)
values (true, 500)
on conflict (singleton) do nothing;

alter table public.photo_upload_reservations
  add column if not exists cleanup_claimed_at timestamptz;

alter table public.photo_upload_capacity enable row level security;
revoke all on table public.photo_upload_capacity from public, anon, authenticated;
grant select on table public.photo_upload_capacity to service_role;

create or replace function public.reserve_photo_uploads(
  p_batch_id uuid,
  p_device_hash text,
  p_ip_hash text,
  p_files jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  requested_count integer;
  new_count integer;
  retained_count integer;
  retained_limit integer;
begin
  perform pg_advisory_xact_lock(hashtext('felix-gift-photo-upload-capacity'));

  if p_batch_id is null then
    raise exception 'invalid_batch_id';
  end if;
  if p_device_hash is null or btrim(p_device_hash) = '' then
    raise exception 'invalid_device_hash';
  end if;
  if p_files is null or jsonb_typeof(p_files) <> 'array' then
    raise exception 'invalid_files';
  end if;
  requested_count := jsonb_array_length(p_files);
  if requested_count < 1 or requested_count > 50 then
    raise exception 'invalid_file_count';
  end if;
  if (
    select count(distinct item.id)
    from jsonb_to_recordset(p_files) as item(id uuid)
  ) <> requested_count then
    raise exception 'invalid_files';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_files) as item(id uuid)
    join public.photo_upload_reservations reservation
      on reservation.id = item.id
    where reservation.batch_id is distinct from p_batch_id
       or reservation.device_hash is distinct from p_device_hash
  ) then
    raise exception 'invalid_files';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_files) as item(id uuid)
    join public.photo_upload_reservations reservation
      on reservation.id = item.id
    where reservation.completed_at is not null
       or reservation.cleaned_at is not null
       or reservation.cleanup_claimed_at is not null
       or reservation.expires_at <= now()
  ) then
    raise exception 'reservation_unavailable';
  end if;

  select count(*) into new_count
  from jsonb_to_recordset(p_files) as item(id uuid)
  where not exists (
    select 1 from public.photo_upload_reservations reservation
    where reservation.id = item.id
  );

  if (select count(*) from public.photo_upload_reservations
      where device_hash = p_device_hash and created_at > now() - interval '1 hour') + new_count > 100 then
    raise exception 'device_rate_limit';
  end if;
  if p_ip_hash is not null and
     (select count(*) from public.photo_upload_reservations
      where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') + new_count > 2000 then
    raise exception 'ip_rate_limit';
  end if;

  select max_retained_photos into strict retained_limit
  from public.photo_upload_capacity where singleton = true;
  select
    (select count(*) from public.photos)
    + (select count(*) from public.photo_upload_reservations
       where completed_at is null and cleaned_at is null and expires_at > now())
  into retained_count;
  if retained_count + new_count > retained_limit then
    raise exception 'photo_capacity_reached';
  end if;

  insert into public.photo_upload_reservations (
    id, batch_id, cloudinary_public_id, original_filename,
    declared_mime_type, declared_bytes, device_hash, ip_hash, expires_at
  )
  select item.id, p_batch_id, item.public_id, item.name, item.mime_type,
         item.bytes, p_device_hash, p_ip_hash, now() + interval '30 minutes'
  from jsonb_to_recordset(p_files) as item(
    id uuid, public_id text, name text, mime_type text, bytes integer
  )
  on conflict (id) do nothing;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id,
      'publicId', cloudinary_public_id,
      'expiresAt', expires_at
    ) order by created_at)
    from public.photo_upload_reservations
    where batch_id = p_batch_id and device_hash = p_device_hash
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.reserve_photo_uploads(uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.reserve_photo_uploads(uuid, text, text, jsonb)
  to service_role;

-- Insert the verified provider metadata and mark the reservation completed in
-- one transaction. This closes the orphan race after a network/database error.
create or replace function public.complete_photo_upload(
  p_id uuid,
  p_device_hash text,
  p_secure_url text,
  p_width integer,
  p_height integer,
  p_format text,
  p_bytes integer,
  p_caption text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  reservation public.photo_upload_reservations%rowtype;
  existing public.photos%rowtype;
begin
  select * into reservation
  from public.photo_upload_reservations
  where id = p_id
  for update;

  if not found or reservation.device_hash is distinct from p_device_hash then
    raise exception 'invalid_reservation';
  end if;

  select * into existing from public.photos where id = p_id;
  if found then
    if existing.cloudinary_public_id is distinct from reservation.cloudinary_public_id then
      raise exception 'photo_reservation_conflict';
    end if;
    update public.photo_upload_reservations
    set completed_at = coalesce(completed_at, now()),
        cleanup_claimed_at = null
    where id = p_id;
    return jsonb_build_object('created', false);
  end if;

  if reservation.completed_at is not null
     or reservation.cleaned_at is not null
     or reservation.cleanup_claimed_at is not null
     or reservation.expires_at <= now() then
    raise exception 'reservation_expired';
  end if;
  if p_secure_url is null or length(p_secure_url) > 2048
     or p_width not between 1 and 8192
     or p_height not between 1 and 8192
     or p_format not in ('jpg', 'jpeg', 'png', 'webp')
     or p_bytes not between 1 and 10000000
     or (p_caption is not null and length(p_caption) > 240) then
    raise exception 'invalid_photo_metadata';
  end if;

  insert into public.photos (
    id, cloudinary_public_id, secure_url, original_filename, width, height,
    format, bytes, caption
  ) values (
    p_id, reservation.cloudinary_public_id, p_secure_url,
    reservation.original_filename, p_width, p_height, p_format, p_bytes,
    nullif(btrim(p_caption), '')
  );
  update public.photo_upload_reservations
  set completed_at = now()
  where id = p_id;

  return jsonb_build_object('created', true);
end;
$$;

revoke all on function public.complete_photo_upload(uuid, text, text, integer, integer, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.complete_photo_upload(uuid, text, text, integer, integer, text, integer, text)
  to service_role;

-- Claim cleanup under the same reservation-row lock used by upload completion.
-- This prevents an ambiguous network failure from deleting an asset that a
-- concurrent completion transaction is about to reference.
create or replace function public.claim_photo_upload_cleanup(
  p_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  reservation public.photo_upload_reservations%rowtype;
  claimed_at timestamptz;
begin
  select * into reservation
  from public.photo_upload_reservations
  where id = p_id
  for update;

  if not found or reservation.completed_at is not null or reservation.cleaned_at is not null then
    return null;
  end if;

  if exists (
    select 1 from public.photos
    where id = p_id
       or cloudinary_public_id = reservation.cloudinary_public_id
  ) then
    update public.photo_upload_reservations
    set completed_at = coalesce(completed_at, now()),
        cleanup_claimed_at = null
    where id = p_id;
    return null;
  end if;

  if reservation.cleanup_claimed_at is not null
     and reservation.cleanup_claimed_at > now() - interval '10 minutes' then
    return null;
  end if;

  update public.photo_upload_reservations
  set cleanup_claimed_at = now()
  where id = p_id
  returning cleanup_claimed_at into claimed_at;

  return jsonb_build_object(
    'publicId', reservation.cloudinary_public_id,
    'claimedAt', claimed_at
  );
end;
$$;

revoke all on function public.claim_photo_upload_cleanup(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_photo_upload_cleanup(uuid)
  to service_role;
