alter table public.player_save_operations
  add column if not exists request_hash text;

update public.player_save_operations
set request_hash = 'legacy'
where request_hash is null;

create index if not exists player_save_operations_recent_owner_idx
  on public.player_save_operations (user_id, created_at desc);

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
  v_request_hash text;
  v_payload_hash text;
  v_revision bigint;
  v_times jsonb := '[]'::jsonb;
  v_current_times jsonb;
  v_value integer;
  v_current_value integer;
  v_completed integer := 0;
  v_unchanged boolean := false;
  v_item jsonb;
  v_i integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_game_id is null or p_slot_id is null or p_save_version is null
     or p_payload is null or p_payload_hash is null or p_operation_id is null then
    raise exception 'Save merge requires game, slot, version, payload, hash, and operation'
      using errcode = '22023';
  end if;
  if p_game_id <> 'b-cubed'
     or p_slot_id !~ '^[a-z0-9][a-z0-9_-]{0,63}$'
     or p_save_version <> 1
     or p_payload_hash !~ '^sha256-[a-f0-9]{64}$'
     or octet_length(p_payload::text) > 65536
     or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Invalid save merge fields' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_object_keys(p_payload) as fields(key)
    where fields.key not in ('format', 'times', 'music', 'sound')
  ) then
    raise exception 'Unsupported B-Cubed save fields' using errcode = '22023';
  end if;
  if p_payload->>'format' is distinct from 'b-cubed-save'
     or jsonb_typeof(p_payload->'times') is distinct from 'array' then
    raise exception 'Unsupported or invalid B-Cubed save' using errcode = '22023';
  end if;
  if jsonb_array_length(p_payload->'times') <> 30 then
    raise exception 'B-Cubed saves must contain exactly 30 level times' using errcode = '22023';
  end if;
  if (p_payload ? 'music' and jsonb_typeof(p_payload->'music') is distinct from 'boolean')
     or (p_payload ? 'sound' and jsonb_typeof(p_payload->'sound') is distinct from 'boolean') then
    raise exception 'B-Cubed preferences must be boolean values' using errcode = '22023';
  end if;

  for v_i in 0..29 loop
    v_item := p_payload->'times'->v_i;
    if jsonb_typeof(v_item) is distinct from 'number'
       or v_item::text !~ '^-?(0|[1-9][0-9]*)$' then
      raise exception 'B-Cubed completion times must be integers' using errcode = '22023';
    end if;
    v_value := v_item::text::integer;
    if v_value < -1 or v_value > 86400 then
      raise exception 'B-Cubed completion time is outside the supported range' using errcode = '22023';
    end if;
  end loop;

  v_request_hash := 'sha256-' || encode(
    sha256(convert_to(jsonb_build_object(
      'gameId', p_game_id,
      'slotId', p_slot_id,
      'saveVersion', p_save_version,
      'payload', p_payload,
      'expectedRevision', p_expected_revision
    )::text, 'UTF8')),
    'hex'
  );

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  select * into v_operation
  from public.player_save_operations
  where user_id = v_user_id and operation_id = p_operation_id
  for update;
  if found then
    if v_operation.game_id is distinct from p_game_id
       or v_operation.slot_id is distinct from p_slot_id
       or (v_operation.request_hash <> 'legacy' and v_operation.request_hash is distinct from v_request_hash) then
      raise exception 'Operation ID was already used with a different save request' using errcode = '22023';
    end if;
    select * into v_current
    from public.player_game_saves
    where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id;
    if not found then
      raise exception 'Idempotency operation belongs to a missing save' using errcode = '22023';
    end if;
    return jsonb_build_object(
      'idempotent', true,
      'revision', v_current.revision,
      'saveVersion', v_current.save_version,
      'payload', v_current.payload,
      'payloadHash', v_current.payload_hash,
      'progressSummary', v_current.progress_summary,
      'updatedAt', v_current.updated_at
    );
  end if;

  if (
    select count(*) from public.player_save_operations
    where user_id = v_user_id and created_at >= now() - interval '1 minute'
  ) >= 60 then
    raise exception 'Save request rate limit exceeded' using errcode = '54000';
  end if;

  select * into v_current
  from public.player_game_saves
  where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id
  for update;

  if v_current.revision is not null and p_expected_revision is not null
     and p_expected_revision <> v_current.revision then
    raise exception 'Save revision conflict' using errcode = 'P0002';
  end if;

  v_current_times := coalesce(v_current.payload->'times', '[]'::jsonb);
  for v_i in 0..29 loop
    v_value := (p_payload->'times'->v_i)::text::integer;
    v_current_value := -1;
    if jsonb_typeof(v_current_times->v_i) = 'number'
       and (v_current_times->v_i)::text ~ '^-?(0|[1-9][0-9]*)$' then
      v_current_value := (v_current_times->v_i)::text::integer;
      if v_current_value < -1 or v_current_value > 86400 then v_current_value := -1; end if;
    end if;
    if v_value = -1 then
      v_value := v_current_value;
    elsif v_current_value >= 0 then
      v_value := least(v_value, v_current_value);
    end if;
    v_times := v_times || jsonb_build_array(v_value);
    if v_value >= 0 then v_completed := v_completed + 1; end if;
  end loop;

  v_payload := jsonb_build_object('format', 'b-cubed-save', 'times', v_times);
  if p_payload ? 'music' then
    v_payload := v_payload || jsonb_build_object('music', p_payload->'music');
  elsif v_current.payload ? 'music' then
    v_payload := v_payload || jsonb_build_object('music', v_current.payload->'music');
  end if;
  if p_payload ? 'sound' then
    v_payload := v_payload || jsonb_build_object('sound', p_payload->'sound');
  elsif v_current.payload ? 'sound' then
    v_payload := v_payload || jsonb_build_object('sound', v_current.payload->'sound');
  end if;
  v_progress := jsonb_build_object('completedLevels', v_completed, 'totalLevels', 30);
  v_payload_hash := 'sha256-' || encode(sha256(convert_to(v_payload::text, 'UTF8')), 'hex');

  if v_current.revision is not null and v_current.payload = v_payload then
    v_revision := v_current.revision;
    v_unchanged := true;
  elsif v_current.revision is null then
    v_revision := 1;
    insert into public.player_game_saves
      (user_id, game_id, slot_id, save_version, revision, payload, payload_hash, progress_summary)
    values
      (v_user_id, p_game_id, p_slot_id, p_save_version, v_revision, v_payload, v_payload_hash, v_progress);
  else
    v_revision := v_current.revision + 1;
    insert into public.player_save_revisions
      (user_id, game_id, slot_id, revision, save_version, payload, payload_hash, progress_summary)
    values
      (v_user_id, p_game_id, p_slot_id, v_current.revision, v_current.save_version,
       v_current.payload, v_current.payload_hash, v_current.progress_summary);
    update public.player_game_saves
    set save_version = p_save_version,
        revision = v_revision,
        payload = v_payload,
        payload_hash = v_payload_hash,
        progress_summary = v_progress,
        updated_at = now()
    where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id;
    delete from public.player_save_revisions
    where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id
      and revision not in (
        select revision from public.player_save_revisions
        where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id
        order by revision desc limit 10
      );
  end if;

  insert into public.player_save_operations
    (user_id, operation_id, game_id, slot_id, resulting_revision, request_hash)
  values
    (v_user_id, p_operation_id, p_game_id, p_slot_id, v_revision, v_request_hash);

  delete from public.player_save_operations
  where user_id = v_user_id and created_at < now() - interval '90 days';

  select * into v_current
  from public.player_game_saves
  where user_id = v_user_id and game_id = p_game_id and slot_id = p_slot_id;

  return jsonb_build_object(
    'idempotent', false,
    'unchanged', v_unchanged,
    'revision', v_current.revision,
    'saveVersion', v_current.save_version,
    'payload', v_current.payload,
    'payloadHash', v_current.payload_hash,
    'progressSummary', v_current.progress_summary,
    'updatedAt', v_current.updated_at
  );
end;
$function$;

revoke all on function public.merge_player_save(text, text, integer, jsonb, text, uuid, bigint) from public, anon;
grant execute on function public.merge_player_save(text, text, integer, jsonb, text, uuid, bigint) to authenticated;
