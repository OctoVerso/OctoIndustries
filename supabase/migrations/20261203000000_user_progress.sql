create table public.user_progress (
  user_id uuid primary key references auth.users (id) on delete cascade,
  highest_level integer not null default 1 check (highest_level >= 1),
  updated_at timestamptz not null default now()
);

alter table public.user_progress enable row level security;

create policy "Users can read their own progress"
  on public.user_progress
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can update their own progress"
  on public.user_progress
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on table public.user_progress from anon, authenticated;
grant select on table public.user_progress to authenticated;

create or replace function public.update_highest_level(
  user_id_param uuid,
  incoming_level integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  final_level integer;
begin
  if user_id_param is null or auth.uid() is distinct from user_id_param then
    raise exception 'User may only update their own progress'
      using errcode = '42501';
  end if;

  if incoming_level is null or incoming_level < 1 then
    raise exception 'incoming_level must be a positive integer'
      using errcode = '22023';
  end if;

  insert into public.user_progress (user_id, highest_level)
  values (user_id_param, incoming_level)
  on conflict (user_id) do update
    set highest_level = greatest(
          public.user_progress.highest_level,
          excluded.highest_level
        ),
        updated_at = now()
  returning highest_level into final_level;

  return final_level;
end;
$function$;

revoke all on function public.update_highest_level(uuid, integer) from public, anon;
grant execute on function public.update_highest_level(uuid, integer) to authenticated;
