# Production personal-sync integration audit

Date: 2026-12-05

## Scope and safety

This is a read-only audit of the connected Supabase production project and the published application source. No database writes, user-data reads, schema changes, Auth actions, or production test requests were performed.

The connected Supabase account exposes one active project for this application. There are no Supabase development branches. A separate staging database is therefore not currently available through the connected project. Creating a Supabase branch can incur charges and was not attempted.

## Current production architecture

- Browser state is stored in the `moyZikrPro` localStorage key, with rotating local recovery snapshots.
- Personal cloud sync serializes the complete personal payload and calls `get_my_data_sync` and `save_my_data_sync`.
- The active client calls the revision-aware RPC signature with both `p_payload` and `p_expected_revision`.
- The legacy one-argument `save_my_data_sync(p_payload)` RPC remains present but deliberately raises an exception requiring a client update.
- Conflict resolution reads the latest conflict pair and current cloud snapshot, then uses the latest cloud revision as the expected revision before writing the selected local snapshot.
- The event journal, three-way merge, counter events, and recovery protocol in PR #3 are isolated prototypes. They are not imported by the published application and do not replace the current snapshot sync.

## Database observations

- `public.user_data_sync` has RLS enabled, a primary key on `user_id`, a JSON-object payload, and a positive bigint revision.
- Its SELECT, INSERT, and UPDATE policies restrict rows to `auth.uid() = user_id`.
- `public.user_data_sync_conflicts` has RLS enabled; its SELECT and INSERT policies restrict rows to the authenticated user's own `user_id`.
- `get_my_data_sync` and `get_my_latest_sync_conflict` are SECURITY INVOKER functions and filter by `auth.uid()`.
- The revision-aware save RPC is SECURITY INVOKER, rejects unauthenticated calls and invalid/oversized payloads, and uses an UPDATE predicate matching the expected revision. On conflict it stores both local-candidate and cloud-current snapshots.
- The connected project currently reports no rows in the conflict table. This is a count only; no personal payloads were inspected.

## Important edge case requiring a staging test

The revision-aware save function uses an INSERT ... ON CONFLICT ... DO UPDATE pattern. When no row exists for a user, the INSERT branch creates revision 1 without checking that `p_expected_revision = 0`. Consequently, a first-time save with a nonzero expected revision may be accepted, even though that expectation is inconsistent with an absent cloud row.

This does not affect the normal client path observed in source, which initializes a new account's revision to 0 when no cloud row exists. However, it weakens the compare-and-swap contract and should be covered by a regression test. Do not change the production RPC until the test is run against an isolated staging database and a reviewed migration is prepared.

## Integration-test boundary

Do not use the production project for synthetic writes. An anonymous sign-in against production can create real Auth users and personal sync rows; even a nominally disposable test would mutate production state.

Before any real two-browser / Supabase integration test:
1. Provision or identify a separate staging project or approved Supabase development branch.
2. Confirm the staging project has the required migrations and no copied production personal data.
3. Use dedicated disposable test accounts only.
4. Test concurrent first-save requests, stale revisions, conflict snapshot pairing, lost responses, duplicate retries, offline recovery, and two-device account restoration.
5. Verify local IndexedDB/localStorage durability separately from server transaction behavior.
6. Keep all test payloads synthetic and assert cleanup only inside staging.

## Recommended next implementation step

Add a dedicated staging-only integration suite for the existing snapshot RPC before wiring any PR #3 event-journal or recovery prototype into production. The first regression case should be: no existing `user_data_sync` row + `p_expected_revision > 0` must not create a new row.

## Explicit non-goals

- No production schema or RPC changes.
- No real-user data inspection or modification.
- No changes to `index.html`, Service Worker, local storage behavior, or statistics.
- No deployment, merge, or production migration.
