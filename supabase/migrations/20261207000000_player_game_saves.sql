create table if not exists public.player_game_saves (
  user_id uuid not null references auth.users (id) on delete cascade,
  game_id text not null,
  slot_id text not null,
  save_version integer not null check (save_version >= 1),
  revision bigint not null default 1 check (revision >= 1),
  payload jsonb not null,
  payload_hash text not null,
  progress_summary jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, game_id, slot_id),
  constraint player_game_saves_game_id_check check (game_id ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  constraint player_game_saves_slot_id_check check (slot_id ~ '^[a-z0-9][a-z0-9_-]*$'),
  constraint player_game_saves_hash_check check (payload_hash ~ '^sha256-[a-f0-9]{64}$')
);

create table if not exists public.player_save_operations (
  user_id uuid not null references auth.users (id) on delete cascade,
  operation_id uuid not null,
  game_id text not null,
  slot_id text not null,
  resulting_revision bigint not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id),
  foreign key (user_id, game_id, slot_id)
    references public.player_game_saves (user_id, game_id, slot_id)
    on delete cascade
);

create table if not exists public.player_save_revisions (
  user_id uuid not null references auth.users (id) on delete cascade,
  game_id text not null,
  slot_id text not null,
  revision bigint not null check (revision >= 1),
  save_version integer not null check (save_version >= 1),
  payload jsonb not null,
  payload_hash text not null,
  progress_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, game_id, slot_id, revision),
  foreign key (user_id, game_id, slot_id)
    references public.player_game_saves (user_id, game_id, slot_id)
    on delete cascade
);

create index if not exists player_game_saves_owner_game_idx
  on public.player_game_saves (user_id, game_id, slot_id);
create index if not exists player_save_operations_owner_created_idx
  on public.player_save_operations (user_id, created_at desc);
create index if not exists player_save_revisions_owner_game_idx
  on public.player_save_revisions (user_id, game_id, slot_id, revision desc);

alter table public.player_game_saves enable row level security;
alter table public.player_save_operations enable row level security;
alter table public.player_save_revisions enable row level security;

create policy "Users can read their own player game saves"
  on public.player_game_saves for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can read their own player save operations"
  on public.player_save_operations for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can read their own player save revisions"
  on public.player_save_revisions for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.player_game_saves from anon, authenticated;
revoke all on table public.player_save_operations from anon, authenticated;
revoke all on table public.player_save_revisions from anon, authenticated;
grant select on table public.player_game_saves to authenticated;
grant select on table public.player_save_operations to authenticated;
grant select on table public.player_save_revisions to authenticated;

create or replace function public.merge_player_save(
  p_game_id text,
  p_slot_id text,
  p_save_version integer,
  p_payload jsonb,
  p_payload_hash text,
  p_operation_id uuid,
  p_expected_revision bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_operation public.player_save_operations;
  v_current public.player_game_saves;
  v_payload jsonb;
  v_progress jsonb;
  v_revision bigint;
  v_times jsonb;
  v_current_times jsonb;
  v_fastest integer;
  v_current_fastest integer;
  v_completed integer;
  v_i integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;
  if p_game_id is null or p_slot_id is null or p_save_version is null
     or p_payload is null or p_payload_hash is null or p_operation_id is null then
    raise exception 'Save merge requires game, slot, version, payload, hash, and operation'
      using errcode = '22023';
  end if;
  if p_game_id !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
     or p_slot_id !~ '^[a-z0-9][a-z0-9_-]*$'
     or p_save_version < 1
     or p_payload_hash !~ '^sha256-[a-f0-9]{64}$'
     or octet_length(p_payload::text) > 65536 then
    raise exception 'Invalid save merge fields'
      using errcode = '22023';
  end if;

  select *
    into v_operation
  from public.player_save_operations
  where user_id = v_user_id
    and operation_id = p_operation_id
  for update;
  if found then
    select *
      into v_current
    from public.player_game_saves
    where user_id = v_user_id
      and game_id = p_game_id
      and slot_id = p_slot_id;
    if v_current is null then
      raise exception 'Idempotency operation belongs to a different save'
        using errcode = '22023';
    end if;
    if v_operation.game_id is distinct from p_game_id
       or v_operation.slot_id is distinct from p_slot_id then
      raise exception 'Idempotency operation conflicts with this save'
        using errcode = '22023';
    end if;
    return jsonb_build_object(
      'idempotent', true,
      'revision', v_current.revision,
      'saveVersion', v_current.save_version,
      'payload', v_current.payload,
      'progressSummary', v_current.progress_summary,
      'updatedAt', v_current.updated_at
    );
  end if;

  if p_game_id <> 'b-cubed'
     or p_save_version <> 1
     or p_payload->>'format' is distinct from 'b-cubed-save'
     or jsonb_typeof(p_payload->'times') <> 'array'
     or jsonb_array_length(p_payload->'times') <> 30 then
    raise exception 'Unsupported or invalid B-Cubed save'
      using errcode = '22023';
  end if;

  v_times := '[]'::jsonb;
  v_completed := 0;
  for v_i in 0..29 loop
    if jsonb_typeof(p_payload->'times'->v_i) is distinct from 'number' then
      raise exception 'B-Cubed times must contain 30 numbers'
        using errcode = '22023';
    end if;
  end loop;

  select *
    into v_current
  from public.player_game_saves
  where user_id = v_user_id
    and game_id = p_game_id
    and slot_id = p_slot_id
  for update;

  if v_current is null then
    v_payload := p_payload;
  else
    v_payload := p_payload;
    v_current_times := v_current.payload->'times';
    v_times := '[]'::jsonb;
    for v_i in 0..29 loop
      v_fastest := null;
      begin
        v_fastest := round((p_payload->'times'->v_i)::text::numeric)::integer;
      exception when others then v_fastest := null; end;
      v_current_fastest := null;
      begin
        v_current_fastest := round((v_current_times->v_i)::text::numeric)::integer;
      exception when others then v_current_fastest := null; end;
      if v_fastest is not null and v_fastest >= 0
         and (v_current_fastest is null or v_current_fastest < 0 or v_fastest < v_current_fastest) then
        v_current_fastest := v_fastest;
      end if;
      if v_current_fastest is null then v_current_fastest := -1; end if;
      v_times := v_times || jsonb_build_array(v_current_fastest);
    end loop;
    v_payload := jsonb_set(p_payload, '{times}', v_times, true);
  end if;

  v_completed := 0;
  for v_i in 0..29 loop
    begin
      v_fastest := round((v_payload->'times'->v_i)::text::numeric)::integer;
      if v_fastest >= 0 then v_completed := v_completed + 1; end if;
    exception when others then
      v_fastest := -1;
    end;
  end loop;
  v_progress := jsonb_build_object(
    'completedLevels', v_completed,
    'totalLevels', 30
  );

  if v_current is null then
    v_revision := 1;
    insert into public.player_game_saves
      (user_id, game_id, slot_id, save_version, revision, payload, payload_hash, progress_summary)
    values
      (v_user_id, p_game_id, p_slot_id, p_save_version, v_revision, v_payload, p_payload_hash, v_progress);
  else
    v_revision := v_current.revision + 1;
    insert into public.player_save_revisions
      (user_id, game_id, slot_id, revision, save_version, payload, payload_hash, progress_summary)
    values
      (v_user_id, p_game_id, p_slot_id, v_current.revision,
       v_current.save_version, v_current.payload, v_current.payload_hash, v_current.progress_summary);
    delete from public.player_save_revisions
    where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id
      and revision not in (
        select revision from public.player_save_revisions
        where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id
        order by revision desc limit 10
      );
    update public.player_game_saves
    set save_version = p_save_version,
        revision = v_revision,
        payload = v_payload,
        payload_hash = p_payload_hash,
        progress_summary = v_progress,
        updated_at = now()
    where user_id = v_user_id
      and game_id = p_game_id
      and slot_id = p_slot_id;
  end if;

  insert into public.player_save_operations
    (user_id, operation_id, game_id, slot_id, resulting_revision)
  values
    (v_user_id, p_operation_id, p_game_id, p_slot_id, v_revision)
  on conflict (user_id, operation_id) do nothing;

  select *
    into v_current
  from public.player_game_saves
  where user_id = v_user_id
    and game_id = p_game_id
    and slot_id = p_slot_id;

  return jsonb_build_object(
    'idempotent', false,
    'revision', v_current.revision,
    'saveVersion', v_current.save_version,
    'payload', v_current.payload,
    'progressSummary', v_current.progress_summary,
    'updatedAt', v_current.updated_at
  );
end;
$function$;

revoke all on function public.merge_player_save(text, text, integer, jsonb, text, uuid, bigint) from public, anon;
grant execute on function public.merge_player_save(text, text, integer, jsonb, text, uuid, bigint) to authenticated;
