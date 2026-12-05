-- REVIEW-ONLY SQL PATCH
-- Do not apply to production directly. Validate in an isolated Supabase staging project first.
-- Fixes the first-write compare-and-swap gap while preserving the existing RPC signature.

create or replace function public.save_my_data_sync(
  p_payload jsonb,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  saved public.user_data_sync;
  current_row public.user_data_sync;
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object' using errcode = '22023';
  end if;

  if pg_column_size(p_payload) > 1048576 then
    raise exception 'Payload exceeds 1 MB limit' using errcode = '22001';
  end if;

  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Expected revision is required' using errcode = '22023';
  end if;

  if p_expected_revision = 0 then
    -- A first write is valid only while the row is absent (insert) or still at revision 0.
    -- Concurrent first writers serialize through the unique user_id constraint.
    insert into public.user_data_sync(user_id, payload, revision, updated_at)
    values (uid, p_payload, 1, now())
    on conflict (user_id) do update
      set payload = excluded.payload,
          revision = public.user_data_sync.revision + 1,
          updated_at = now()
      where public.user_data_sync.revision = 0
    returning * into saved;
  else
    -- Existing rows are updated only when their revision matches the caller's snapshot.
    update public.user_data_sync
       set payload = p_payload,
           revision = revision + 1,
           updated_at = now()
     where user_id = uid
       and revision = p_expected_revision
    returning * into saved;
  end if;

  if found then
    return jsonb_build_object(
      'ok', true,
      'conflict', false,
      'revision', saved.revision,
      'updated_at', saved.updated_at
    );
  end if;

  select * into current_row
    from public.user_data_sync
   where user_id = uid;

  -- There is no cloud snapshot to pair with a local candidate. Return a revision-0
  -- conflict instead of accepting a mismatched first write or raising an opaque error.
  if not found then
    return jsonb_build_object(
      'ok', false,
      'conflict', true,
      'revision', 0,
      'updated_at', null
    );
  end if;

  insert into public.user_data_sync_conflicts(
    user_id, expected_revision, current_revision, payload, snapshot_kind
  )
  values
    (uid, p_expected_revision, current_row.revision, p_payload, 'local_candidate'),
    (uid, p_expected_revision, current_row.revision, current_row.payload, 'cloud_current');

  return jsonb_build_object(
    'ok', false,
    'conflict', true,
    'revision', current_row.revision,
    'updated_at', current_row.updated_at
  );
end;
$function$;

-- Required staging regression cases before approval:
-- 1. No row + expected_revision=0 => insert succeeds at revision 1.
-- 2. No row + expected_revision>0 => conflict, no row is created.
-- 3. Existing revision N + expected_revision=N => update succeeds at N+1.
-- 4. Existing revision N + expected_revision<>N => conflict pair is recorded.
-- 5. Two concurrent first writes at expected_revision=0 => exactly one succeeds;
--    the other receives a conflict, and the row revision remains 1.
-- 6. Unauthenticated, malformed, oversized, null, and negative-revision inputs
--    retain the existing rejection behavior.
