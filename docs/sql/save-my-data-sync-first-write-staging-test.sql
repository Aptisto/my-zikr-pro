-- STAGING-ONLY regression script for save_my_data_sync(p_payload, p_expected_revision).
--
-- Preconditions:
-- 1. Run only against a disposable Supabase STAGING project.
-- 2. Apply the reviewed candidate function from save-my-data-sync-first-write-fix.review.sql
--    to staging first.
-- 3. Replace the UUID below with an existing dedicated staging Auth user's UUID.
-- 4. Execute as a role that can SET LOCAL ROLE authenticated (for example, staging SQL
--    editor with sufficient privileges). The transaction is rolled back at the end.
--
-- Never run this script against production. It deliberately exercises writes.

begin;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'REPLACE-WITH-STAGING-AUTH-USER-UUID', true);
select set_config('request.jwt.claims',
  '{"sub":"REPLACE-WITH-STAGING-AUTH-USER-UUID","role":"authenticated"}', true);

do $test$
declare
  test_uid uuid := auth.uid();
  result jsonb;
  current_revision bigint;
begin
  if test_uid is null then
    raise exception 'Test setup failed: auth.uid() is null';
  end if;

  if exists (select 1 from public.user_data_sync where user_id = test_uid) then
    raise exception 'Test setup failed: dedicated staging user already has a sync row; use a fresh test user';
  end if;

  -- Case 1: absent row + nonzero expected revision must not create a row.
  result := public.save_my_data_sync('{"test":"wrong-first-revision"}'::jsonb, 7);
  if coalesce((result->>'ok')::boolean, true) is not false
     or coalesce((result->>'conflict')::boolean, false) is not true
     or (result->>'revision')::bigint <> 0 then
    raise exception 'Case 1 failed: expected a revision-0 conflict, got %', result;
  end if;
  if exists (select 1 from public.user_data_sync where user_id = test_uid) then
    raise exception 'Case 1 failed: mismatched first write created a row';
  end if;

  -- Case 2: absent row + expected revision 0 creates revision 1.
  result := public.save_my_data_sync('{"test":"first-write"}'::jsonb, 0);
  if coalesce((result->>'ok')::boolean, false) is not true
     or (result->>'revision')::bigint <> 1 then
    raise exception 'Case 2 failed: expected successful revision 1, got %', result;
  end if;

  -- Case 3: stale expected revision 0 must conflict and preserve revision 1.
  result := public.save_my_data_sync('{"test":"stale-write"}'::jsonb, 0);
  if coalesce((result->>'ok')::boolean, true) is not false
     or coalesce((result->>'conflict')::boolean, false) is not true
     or (result->>'revision')::bigint <> 1 then
    raise exception 'Case 3 failed: expected conflict at revision 1, got %', result;
  end if;

  select revision into current_revision
    from public.user_data_sync where user_id = test_uid;
  if current_revision <> 1 then
    raise exception 'Case 3 failed: stale write changed revision to %', current_revision;
  end if;

  -- Case 4: correct expected revision 1 advances to revision 2.
  result := public.save_my_data_sync('{"test":"second-write"}'::jsonb, 1);
  if coalesce((result->>'ok')::boolean, false) is not true
     or (result->>'revision')::bigint <> 2 then
    raise exception 'Case 4 failed: expected successful revision 2, got %', result;
  end if;

  raise notice 'PASS: first-write revision guard, stale-write conflict, and valid update';
end;
$test$;

rollback;

-- Concurrency case (run separately using two simultaneous authenticated sessions
-- for the same fresh staging Auth user):
-- A. Both sessions call save_my_data_sync(payload, 0) at the same time.
-- B. Exactly one must return ok=true, revision=1.
-- C. The other must return conflict=true, revision=1.
-- D. The final user_data_sync row must have revision=1, never 2.
-- Use a new disposable staging user for this test. Do not simulate concurrency
-- sequentially; sequential calls do not prove concurrent transaction behavior.
