-- Additive, backwards-compatible CAS endpoint for personal cloud sync.
-- Does not replace save_my_data_sync(); existing clients continue to work.
create or replace function public.save_my_data_sync_v2(
  p_payload jsonb,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_current public.user_data_sync;
  v_saved public.user_data_sync;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object' using errcode = '22023';
  end if;
  if pg_column_size(p_payload) > 1048576 then
    raise exception 'Payload exceeds 1 MB limit' using errcode = '22001';
  end if;
  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Expected revision must be zero or greater' using errcode = '22023';
  end if;

  -- First writer creates revision 1. Concurrent first writers cannot overwrite
  -- each other: the loser observes the winning row and receives a conflict.
  if p_expected_revision = 0 then
    insert into public.user_data_sync(user_id, payload, revision, updated_at)
    values (v_user_id, p_payload, 1, now())
    on conflict (user_id) do nothing
    returning * into v_saved;

    if found then
      return jsonb_build_object(
        'saved', true,
        'revision', v_saved.revision,
        'updated_at', v_saved.updated_at
      );
    end if;
  end if;

  select * into v_current
  from public.user_data_sync
  where user_id = v_user_id
  for update;

  if not found then
    return jsonb_build_object('saved', false, 'conflict', true, 'revision', 0);
  end if;

  if v_current.revision <> p_expected_revision then
    return jsonb_build_object(
      'saved', false,
      'conflict', true,
      'revision', v_current.revision,
      'updated_at', v_current.updated_at
    );
  end if;

  update public.user_data_sync
  set payload = p_payload,
      revision = revision + 1,
      updated_at = now()
  where user_id = v_user_id
    and revision = p_expected_revision
  returning * into v_saved;

  if not found then
    return jsonb_build_object('saved', false, 'conflict', true);
  end if;

  return jsonb_build_object(
    'saved', true,
    'revision', v_saved.revision,
    'updated_at', v_saved.updated_at
  );
end;
$function$;

revoke all on function public.save_my_data_sync_v2(jsonb, bigint) from public;
revoke all on function public.save_my_data_sync_v2(jsonb, bigint) from anon;
grant execute on function public.save_my_data_sync_v2(jsonb, bigint) to authenticated;
