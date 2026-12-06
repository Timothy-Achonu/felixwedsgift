alter table public.wedding_settings
  drop column if exists ceremony_time,
  drop column if exists reception_time;

drop table if exists public.schedule_items;
