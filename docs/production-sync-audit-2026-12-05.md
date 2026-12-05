# Production personal-sync audit — 2026-12-05

## Scope and safety

Read-only inspection of the production main application and its connected Supabase project. No SQL writes, schema changes, RPC deployments, user-row reads, browser writes, or production changes were performed. The feature branch prototypes are not imported by the production app.

## Current architecture observed

- The app persists its main data object in localStorage under moyZikrPro.
- The personal cloud payload is a full snapshot: { schemaVersion: 1, db, freeTasbihCount }.
- pushEnabled is intentionally excluded from the cloud payload.
- A local recovery copy and previous copy are stored in localStorage keys mzp_data_backup_v1 and mzp_data_backup_previous_v1.
- Cloud operations use get_my_data_sync, revision-aware save_my_data_sync(p_payload, p_expected_revision), and get_my_latest_sync_conflict.
- The one-argument save_my_data_sync(p_payload) overload intentionally raises an exception requiring a revision-aware client.
- No IndexedDB adapter or event journal integration was found in production index.html.
- The application signs in anonymously when there is no session. A real multi-device test must prove that both browser profiles use the same authenticated Supabase user ID; two unrelated anonymous sessions are not a same-account test.

## Database observations

- public.user_data_sync and public.user_data_sync_conflicts have RLS enabled.
- Their observed row policies are scoped to the authenticated role; sync RPC execute grants observed for these functions are to authenticated (and postgres), not anon.
- The revision-aware save RPC validates authentication, object payload, a 1 MB payload limit, and a non-negative expected revision. It performs an INSERT ... ON CONFLICT ... DO UPDATE ... WHERE current.revision = expected compare-and-swap and stores both conflict candidates when the revision does not match.
- The connected Supabase project currently has no development branches. The only connected database discovered is the production project, so it is not an acceptable target for destructive or synthetic integration tests.
- Supabase security checks returned no critical findings. Warning-level findings include callable SECURITY DEFINER functions elsewhere in the public schema; these require a separate function-by-function authorization review and are not changed by this audit.

## Findings requiring correction before real offline/multi-device rollout

### P1 — Dirty local snapshots can bypass conflict detection

In syncPersonalCloud(), the app reads the current cloud snapshot and unconditionally assigns its revision to personalCloudRevision. If mzp_cloud_dirty === '1', it then sends the local full snapshot using that newly fetched revision.

This defeats the intended stale-base detection for offline edits: a device can work offline, another device can update the cloud, and the returning device can fetch the new revision and overwrite it with its stale full local snapshot. The database compare-and-swap is functioning as designed; the client refreshes the expected revision immediately before using it.

Required correction: retain the revision on which the dirty local snapshot was based. When local state is dirty, do not replace that base revision with the latest cloud revision before save. A mismatch must enter the existing conflict path or a reviewed merge path. A user explicitly choosing keep local may intentionally fetch the latest revision immediately before that user-authorized overwrite.

### P1 — Max-based adhkar count reconciliation loses concurrent increments

In applyPersonalCloudSnapshot(), per-day/per-item adhkarCounts values are reconciled using Math.max(localCount, cloudCount).

If two devices start from the same count and each records an increment while offline, both can arrive at the same higher absolute value. Taking the maximum preserves only one increment, not both. This is not a safe counter merge.

Required correction: do not silently use max as a multi-device counter merge. Until a proven event/operation-ID counter protocol is integrated, preserve both snapshots and surface a conflict rather than claiming all increments were merged. The counter-event prototype in this PR is not yet production-ready and must not be wired in without a separate rollout review.

### P1 — Local recovery is limited by localStorage

The backup is written to localStorage and contains a serialized full data object. It is not an independent durable store. Browser quota exhaustion, storage eviction, private browsing restrictions, or a damaged localStorage origin can prevent backup writes. The code logs backup failure but cannot guarantee recovery.

Required correction: design a versioned IndexedDB adapter with atomic snapshot + pending-operation transactions, quota/error handling, and exportable backup. Do not migrate or delete existing localStorage data until the adapter has passed browser tests and a reversible migration plan is approved.

## Required test plan

Use a dedicated staging Supabase project and synthetic test users only. The connected project has no development branch, and this audit did not create one.

1. Same-user identity: provision one test identity, sign in to two isolated browser contexts, and assert equal auth.uid() before testing.
2. Offline stale-base race: both contexts start at revision N. Disconnect A, edit A; leave B online and edit/save B to N+1; reconnect A. Expected: A receives a conflict and does not overwrite B silently.
3. Concurrent counter race: both contexts start with count C; each performs one increment offline. Expected: final result is C+2, or the system explicitly preserves a conflict. C+1 is a failure.
4. Lost response: commit succeeds server-side but response is dropped. Retrying must not duplicate the operation or increment revision twice.
5. Browser restart: close/reopen the browser after a local write and before upload. Verify the pending state remains recoverable.
6. Quota/storage failure: simulate IndexedDB quota errors and blocked/open-version-change cases. Ensure the app does not report a successful durable save.
7. Restore: restore a backup into a clean test profile and verify data and statistics without touching real accounts.
8. Regression: verify prayer settings, local-only preferences, push settings, tasks, zikr counts, adhkar history, and custom items remain correct.

## Gate

Do not connect the event journal, counter reducer, or recovery prototype to production code until:
- the P1 stale-base and counter-loss cases are fixed and regression-tested;
- a staging environment and test identity exist;
- IndexedDB durability and migration tests pass on Chromium and at least one mobile browser;
- the server-side event acceptance design has authenticated device identity, atomic revision enforcement, idempotency, and retained integrity evidence;
- a reviewed migration and rollback plan exists.

This document is an audit finding and test specification only. It does not change production behavior.