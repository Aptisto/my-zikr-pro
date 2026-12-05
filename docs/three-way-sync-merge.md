# Three-way sync merge prototype

This is an isolated, pure merge prototype. It is not imported by `index.html`
and is not part of the production synchronization path.

## Rules

- Compare base, local, and remote snapshots.
- Merge independent field changes.
- Surface same-field concurrent edits, delete-vs-update, and stable-ID collisions.
- Treat counter values as absolute state. Never add or take max when both sides changed.
- Require stable string `syncId` on records before collection merge. Legacy numeric IDs
  must be migrated with a collision-safe mapping before this module can be integrated.
- Do not apply `payload` when `conflicts.length > 0`.
- Recompute derived aggregates such as daily history from canonical merged records
  during a later integration phase; do not merge derived totals as independent events.

## Test

```sh
node --test tests/sync/three-way-merge.test.mjs
```

## Not implemented

No event ledger, tombstone persistence, syncId migration, base-snapshot persistence,
Supabase RPC, localStorage writes, or production integration. Those require separate
design and migration tests.
