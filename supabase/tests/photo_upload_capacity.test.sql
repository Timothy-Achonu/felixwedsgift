begin;

select plan(16);

update public.photo_upload_capacity
set max_retained_photos = 3
where singleton = true;

insert into public.photo_upload_reservations (
  id, batch_id, cloudinary_public_id, original_filename, declared_mime_type,
  declared_bytes, device_hash, expires_at, completed_at
) values
  ('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'wedding/test/pending', 'pending.jpg', 'image/jpeg', 1, 'test-device', now() + interval '1 hour', now()),
  ('00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'wedding/test/approved', 'approved.jpg', 'image/jpeg', 1, 'test-device', now() + interval '1 hour', now()),
  ('00000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', 'wedding/test/rejected', 'rejected.jpg', 'image/jpeg', 1, 'test-device', now() + interval '1 hour', now());

insert into public.photos (
  id, cloudinary_public_id, secure_url, cloudinary_delivery_type,
  original_filename, width, height, format, bytes, status, approved_at
) values
  ('00000000-0000-4000-8000-000000000001', 'wedding/test/pending', 'https://res.cloudinary.com/test/image/upload/pending.jpg', 'authenticated', 'pending.jpg', 100, 100, 'jpg', 1, 'PENDING', null),
  ('00000000-0000-4000-8000-000000000002', 'wedding/test/approved', 'https://res.cloudinary.com/test/image/upload/approved.jpg', 'upload', 'approved.jpg', 100, 100, 'jpg', 1, 'APPROVED', now()),
  ('00000000-0000-4000-8000-000000000003', 'wedding/test/rejected', 'https://res.cloudinary.com/test/image/upload/rejected.jpg', 'authenticated', 'rejected.jpg', 100, 100, 'jpg', 1, 'REJECTED', null);

set local role service_role;

select is(
  (select count(*)::integer from public.photos),
  3,
  'pending, approved, and rejected rows all occupy retained photo capacity'
);

select throws_ok(
  $$select public.reserve_photo_uploads(
    '20000000-0000-4000-8000-000000000001', 'test-device-2', null,
    '[{"id":"00000000-0000-4000-8000-000000000004","public_id":"wedding/test/4","name":"four.jpg","mime_type":"image/jpeg","bytes":1}]'::jsonb
  )$$,
  'P0001',
  'photo_capacity_reached',
  'a new reservation is rejected when all three statuses reach the cap'
);

delete from public.photos
where id = '00000000-0000-4000-8000-000000000003';

select is(
  (select count(*)::integer from public.photos),
  2,
  'a deleted photo row no longer occupies retained photo capacity'
);

select lives_ok(
  $$select public.reserve_photo_uploads(
    '20000000-0000-4000-8000-000000000002', 'test-device-2', null,
    '[{"id":"00000000-0000-4000-8000-000000000004","public_id":"wedding/test/4","name":"four.jpg","mime_type":"image/jpeg","bytes":1}]'::jsonb
  )$$,
  'one active upload reservation fills the third slot'
);

select throws_ok(
  $$select public.reserve_photo_uploads(
    '20000000-0000-4000-8000-000000000003', 'test-device-3', null,
    '[{"id":"00000000-0000-4000-8000-000000000005","public_id":"wedding/test/5","name":"five.jpg","mime_type":"image/jpeg","bytes":1}]'::jsonb
  )$$,
  'P0001',
  'photo_capacity_reached',
  'unexpired uncompleted reservations consume capacity'
);

update public.photo_upload_reservations
set expires_at = now() - interval '1 minute'
where id = '00000000-0000-4000-8000-000000000004';

select is(
  public.claim_photo_upload_cleanup(
    '00000000-0000-4000-8000-000000000004'
  )->>'publicId',
  'wedding/test/4',
  'expired cleanup claims the asset under the reservation lock'
);

select ok(
  public.claim_photo_upload_cleanup(
    '00000000-0000-4000-8000-000000000004'
  ) is null,
  'a second cleanup worker does not take an active lease'
);

update public.photo_upload_reservations
set cleanup_claimed_at = now() - interval '11 minutes'
where id = '00000000-0000-4000-8000-000000000004';

select is(
  public.claim_photo_upload_cleanup(
    '00000000-0000-4000-8000-000000000004'
  )->>'publicId',
  'wedding/test/4',
  'a cleanup lease can be reclaimed after a crashed worker'
);

select throws_ok(
  $$select public.complete_photo_upload(
    '00000000-0000-4000-8000-000000000004', 'test-device-2',
    'https://res.cloudinary.com/test/image/upload/test.jpg',
    1200, 800, 'jpg', 1024, null
  )$$,
  'P0001',
  'reservation_expired',
  'a cleanup claim prevents a later completion from referencing a destroyed asset'
);

select lives_ok(
  $$select public.reserve_photo_uploads(
    '20000000-0000-4000-8000-000000000005', 'test-device-5', null,
    '[{"id":"00000000-0000-4000-8000-000000000005","public_id":"wedding/test/5","name":"five.jpg","mime_type":"image/jpeg","bytes":1}]'::jsonb
  )$$,
  'expired incomplete reservations stop consuming retained capacity'
);

reset role;
update public.photo_upload_capacity
set max_retained_photos = 1000
where singleton = true;
set local role service_role;

select is(
  (select max_retained_photos from public.photo_upload_capacity where singleton),
  1000,
  'the singleton capacity setting stores an operator-selected cap'
);

select lives_ok(
  $$select public.reserve_photo_uploads(
    '20000000-0000-4000-8000-000000000004', 'test-device-4', null,
    '[{"id":"00000000-0000-4000-8000-000000000006","public_id":"wedding/test/6","name":"six.jpg","mime_type":"image/jpeg","bytes":1}]'::jsonb
  )$$,
  'the database-enforced cap can be raised to 1,000 without changing the RPC'
);

select is(
  public.complete_photo_upload(
    '00000000-0000-4000-8000-000000000006', 'test-device-4',
    'https://res.cloudinary.com/test/image/upload/test.jpg',
    1200, 800, 'jpg', 1024, 'test caption'
  )->>'created',
  'true',
  'completion inserts metadata and closes its reservation atomically'
);

select is(
  (select completed_at is not null from public.photo_upload_reservations
   where id = '00000000-0000-4000-8000-000000000006'),
  true,
  'successful completion marks the reservation completed'
);

select is(
  public.complete_photo_upload(
    '00000000-0000-4000-8000-000000000006', 'test-device-4',
    'https://res.cloudinary.com/test/image/upload/test.jpg',
    1200, 800, 'jpg', 1024, 'test caption'
  )->>'created',
  'false',
  'completion is idempotent for the already stored matching photo'
);

select throws_ok(
  $$select public.reserve_photo_uploads(
    '20000000-0000-4000-8000-000000000004', 'test-device-4', null,
    '[{"id":"00000000-0000-4000-8000-000000000006","public_id":"wedding/test/6","name":"six.jpg","mime_type":"image/jpeg","bytes":1024}]'::jsonb
  )$$,
  'P0001',
  'reservation_unavailable',
  'a completed reservation cannot be reused to authorize another Cloudinary upload'
);

select * from finish();
rollback;
