# Three-way sync merge prototype

All modules in this document are isolated prototypes. None is imported by
`index.html` or used by production synchronization.

## Merge rules

- Compare base, local, and remote snapshots.
- Merge independent field changes.
- Surface same-field concurrent edits, delete-vs-update, and stable-ID collisions.
- Treat counter values as absolute state. Never add or take max when both sides changed.
- Require stable string `syncId` on records before collection merge.
- Do not apply a merge candidate when `conflicts.length > 0`.
- Recompute derived aggregates such as daily history from canonical merged records
  during a later integration phase; do not merge derived totals as independent events.

## Legacy identity migration

`src/sync/legacy-id-migration.mjs` is a pure migration planner. It does not write
storage, call the network, generate IDs, or modify application data.

1. A one-time manifest must be created from the authoritative cloud baseline.
2. The caller supplies a unique `syncId` allocator when creating that manifest.
3. A device record receives a baseline `syncId` only when both its legacy ID and
   complete canonical content fingerprint match exactly one manifest entry.
4. Missing matches, edited legacy records, duplicate records, and ambiguous baseline
   identities remain unresolved. The planner never guesses or merges them.
5. Existing `syncId` values are preserved, but duplicate stable IDs are rejected.
6. Records created after migration need device-scoped unique IDs from the future
   production creation path. This prototype does not implement that creation path.

A fingerprint match is only a match to the immutable migration baseline; it is not
a general identity algorithm for future records.

## Event journal prototype

`src/sync/event-journal.mjs` defines immutable event envelopes and a pure replay
function. It performs no storage, network, hashing, timestamping, or ID generation.

Each event carries:
- immutable `eventId`, `deviceId`, per-device `sequence`, and `previousEventId`;
- `baseRevision` and stable `entitySyncId`;
- operation `create`, `update`, or `delete`;
- full `before` and `after` entity snapshots (not partial patches).

Replay validates the device event chain, skips already-applied event IDs, checks
that the current entity equals the event's before-state, and refuses stale or
future-base changes as explicit conflicts. Delete events produce tombstones rather
than silently erasing deletion history.

Checkpoint-aware prototype behavior:
- Snapshots may carry per-device checkpoints (deviceId, contiguous sequence,
  lastEventId). A compacted segment must begin at checkpoint.sequence + 1 and link
  to checkpoint.lastEventId; without a checkpoint, the chain begins at sequence 1.
- Replay advances a checkpoint only through the contiguous prefix of successfully
  applied events. At the first unresolved event, replay halts that device's chain;
  later events from that device remain pending. Other devices can still be replayed.
- Replay returns a proposed next snapshot revision when at least one new event is
  applied. This is a pure candidate only; it is not a database commit.
- Duplicate entity IDs, malformed checkpoints, and tombstone/active-entity overlap
  are rejected. A tombstone blocks silent resurrection with the same syncId.

Important remaining prototype limitations:
- When two devices concurrently modify the same entity from the same base, replay
  deterministically applies at most one event and reports the other as a conflict.
  It does not auto-merge field-level changes.
- Event IDs and previous-event links are structural consistency checks, not
  cryptographic tamper protection. A production design needs authenticated
  identity, server-side validation, and an integrity strategy.
- This journal is generic entity-level machinery; it is not yet mapped to the
  app's zikr counters, built-in adhkar counters, tasks, or derived history semantics.
- The replay result is a test model, not a persisted snapshot format. Checkpoint
  authenticity, server-side atomic commit, retention/acknowledgement policy, and
  real storage crash recovery remain unimplemented.

## Current application data shape

The production app stores user-created zikrs in `db.items` and tasks in
`db.tasks`, both using numeric legacy IDs. Zikr counters live in each item's
`counts`; daily history is stored separately in `db.history`; built-in adhkar
counters live in `db.adhkarCounts`. Daily history is partly derived from zikr
counters. These collections must not be treated as interchangeable events.

## Automated tests

```sh
node --test tests/sync/three-way-merge.test.mjs
node --test tests/sync/legacy-id-migration.test.mjs
node --test tests/sync/two-device-scenarios.test.mjs
node --test tests/sync/event-journal.test.mjs
```

The two-device tests are deterministic snapshot simulations, not live Supabase,
browser, or physical-device integration tests.

## Not implemented

No production base-snapshot persistence, event persistence, tombstone persistence,
device identity registration, event compaction, task-specific lifecycle migration,
Supabase RPC changes, localStorage writes, or production integration. Legacy records
that do not uniquely match the authoritative baseline require explicit reconciliation.
