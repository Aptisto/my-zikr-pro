# Three-way sync merge prototype

This is an isolated, pure merge prototype. It is not imported by `index.html`
and is not part of the production synchronization path.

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

This conservative rule deliberately prefers a visible unresolved record over
silently merging two distinct user records or losing an independent edit. A
fingerprint match is only a match to the immutable migration baseline; it is not
a general identity algorithm for future records.

## Current application data shape

The production app currently stores user-created zikrs in `db.items` and tasks in
`db.tasks`, both using numeric legacy IDs. Zikr counters live in each item's
`counts`; daily history is stored separately in `db.history`; built-in adhkar
counters live in `db.adhkarCounts`. Daily history is partly derived from zikr
counters. These collections must not be treated as interchangeable events.

## Automated tests

```sh
node --test tests/sync/three-way-merge.test.mjs
node --test tests/sync/legacy-id-migration.test.mjs
node --test tests/sync/two-device-scenarios.test.mjs
```

The two-device suite simulates offline changes on both sides and checks independent
edits, conflicting edits, delete-vs-update, colliding legacy numeric IDs, stable-ID
collisions, independent counters, reset-versus-increment, and derived-history
conflicts. These are deterministic snapshot simulations, not live Supabase or
browser/device integration tests.

## Not implemented

No event ledger, tombstone persistence, base-snapshot persistence, device identity
storage, task-specific lifecycle migration, Supabase RPC changes, localStorage writes,
or production integration. Existing legacy records that do not uniquely match the
authoritative baseline require explicit reconciliation before merge integration.
