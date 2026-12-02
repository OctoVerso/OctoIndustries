-- Keep device and diagnostic details in the existing private inquiry JSONB column.
-- This is additive for installations that predate device diagnostics.
alter table public.feedback
  add column if not exists device_info jsonb not null default '{}'::jsonb;
