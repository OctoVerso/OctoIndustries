alter table public.games drop constraint if exists games_save_level_check;
alter table public.games add constraint games_save_level_check
  check (save_level is null or save_level between 0 and 5);
