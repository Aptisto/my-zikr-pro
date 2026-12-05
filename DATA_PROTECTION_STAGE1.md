# Stage 1 — personal data protection

## Confirmed defects

1. `save_my_data_sync(p_payload)` unconditionally replaces the row for the authenticated user and increments its revision. It has no compare-and-swap check.
2. The browser uploads a full local snapshot whenever `mzp_cloud_dirty=1`, without comparing the cloud revision with the revision from which the local copy was derived.
3. `applyPersonalCloudSnapshot()` only merges adhkar counters by taking the larger value. Zikr counters, tasks, history, and settings are otherwise replaced by the cloud snapshot.
4. `saveSettingsBackup()` stores only a subset of settings, not the complete personal database.

## Additive database migration

`supabase/migrations/20261205000100_add_revision_checked_sync.sql` adds `save_my_data_sync_v2(payload, expected_revision)`.

- expected revision 0 creates the first cloud snapshot only if none exists;
- a matching revision saves and increments the revision;
- a stale revision returns `saved=false, conflict=true` and the current revision;
- existing `save_my_data_sync` remains untouched for backward compatibility;
- only authenticated users can execute the new RPC; it derives the owner from `auth.uid()`.

This migration is staged in GitHub only. It has NOT been applied to production Supabase.

## Remaining client rollout work

1. Persist the last cloud revision locally alongside the snapshot.
2. On load, compare local base revision and cloud revision before applying or uploading.
3. If the cloud revision advanced, preserve both copies and enter a conflict-resolution path; never upload the stale snapshot automatically.
4. Merge only fields with well-defined semantics. Counters may use monotonic max only if reset semantics are represented separately. Tasks/history/settings need stable IDs and timestamps or explicit conflict choices.
5. Exercise the validated import/restore flow on real browsers and verify backup recovery after interruption.

## Test matrix before production

- two devices editing the same account while online;
- device A offline, device B saves, then A reconnects;
- simultaneous first login on two devices;
- cloud row missing while local data exists;
- local dirty flag set after a restore;
- malformed/oversized payload;
- account switch/sign-out;
- rollback to a previous backup;
- verify Arabic text and harakat remain byte-for-byte unchanged.

## Release constraints

Do not change `sw.js`, update lifecycle code, or delivery metadata without explicit approval. The production database and GitHub Pages deployment remain unchanged until the client rollout and tests are reviewed.

## Client-side CAS integration (staged, not deployed)

The staged browser client now calls `save_my_data_sync_v2` and stores the last acknowledged cloud revision locally.

- If the local copy is dirty and has a known base revision, it attempts a revision-checked save.
- If the server revision changed, the client stores a local conflict snapshot and stops automatic uploads.
- - Conflict UI provides downloads for both the preserved local snapshot and current cloud snapshot.
- Cloud restore requires confirmation, saves a pre-restore local snapshot, and applies the selected cloud payload without merging local adhkar counters into it.
- Ordinary cloud application retains the existing adhkar max-counter merge behavior.
- A full local backup export is available from the data/storage settings panel. It includes the complete personal payload (`db` plus free tasbih count) and format/version metadata.
- Legacy clients without a known base revision do not blindly upload over an existing cloud row; they enter the same conflict-preservation path.

Full backup import is now staged: it accepts only the versioned app backup format, enforces a 5 MB file limit, validates core structure and record types, blocks import while a sync conflict is unresolved, saves a pre-import snapshot, and clears the old base revision so the next sync must re-check the cloud revision. A stale cloud copy therefore enters conflict preservation rather than being overwritten blindly.

Remaining: browser/device testing, including interruption during import, low local storage, offline import, and two-device revision conflicts. These changes are staged only. No production migration has been applied and no production data has been changed.


## Additional static review

A source review found that the staged CAS client save routine used `await` but was declared as a regular function. This would prevent the page script from parsing. The declaration is now `async function savePersonalCloudSnapshot(...)` (commit `363b572`). A follow-up scan found no other `await` usage in ordinary named function declarations; the remaining occurrence is inside an async IIFE.

This is a static source check only. No browser runtime, real Supabase account, migration, or two-device test has been executed. Treat the branch as unverified until those tests pass.
