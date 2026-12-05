# Sync event ledger and snapshot checkpoint design

Status: design only. This document does not authorize production integration.

## Goals and non-goals

The event journal is intended to preserve user-authored changes across offline devices,
retries, and interrupted synchronization. A replayable event log alone is not enough:
it needs a trusted base snapshot, a defined checkpoint boundary, stable entity IDs,
and explicit conflict handling.

This design is not a CRDT and does not promise automatic resolution of concurrent
edits. It must never guess which user's data is correct.

## Proposed snapshot envelope

A persisted snapshot should be an immutable envelope with these logical fields:

- `schemaVersion`: format version, independent of the app release version.
- `snapshotId`: globally unique ID allocated by the trusted writer.
- `revision`: monotonically increasing server revision.
- `parentRevision`: revision from which this snapshot was committed.
- `createdByDeviceId`: authenticated device identity, not a user-editable label.
- `deviceCheckpoints`: for each device, the highest contiguous accepted sequence and
  its corresponding last event ID.
- `entities`: canonical records keyed by stable `syncId`.
- `tombstones`: deletion markers, including entity ID, deleting event ID and commit
  revision. A tombstone is retained until every registered device has acknowledged a
  checkpoint at or beyond its deletion revision, or an explicit account-recovery
  policy handles inactive devices.
- `integrity`: algorithm identifier and digest over a canonical serialization.

The digest is an integrity check, not authentication. The server must authenticate
the writer and enforce ownership; clients must not be trusted to advance another
device's checkpoint or revision. The canonicalization and digest implementation
must be specified and tested before persistence is implemented.

A snapshot is accepted only if its schema, revision lineage, unique entity IDs,
unique tombstones, checkpoint uniqueness, and integrity metadata validate. A client
must reject a snapshot with a revision lower than the last accepted revision unless
the user enters an explicit recovery flow. Revision gaps are not automatically errors:
the server may return the newest complete snapshot, but its parent lineage must remain
verifiable.

## Event envelope and ordering

Each immutable event needs:

- `schemaVersion`, `eventId`, authenticated `deviceId`, per-device `sequence`;
- `previousEventId` linking to the preceding event from that device;
- `baseRevision` and the snapshot ID the event was authored against;
- `entitySyncId`, operation type, and complete before/after state or a typed operation;
- a stable operation payload whose meaning does not depend on wall-clock timestamps.

The server enforces unique (deviceId, sequence) and eventId. Re-delivery of the same
event is idempotent; reuse of an ID or sequence with different content is rejected.
Wall-clock timestamps may aid diagnostics only. They must not decide conflict winners.

A device chain is contiguous from its registered checkpoint + 1, not necessarily from
sequence 1 forever. The checkpoint's lastEventId anchors the first retained event.
Compaction may remove an event prefix only after a snapshot atomically commits the
resulting state and checkpoint. The snapshot and checkpoint update must be one server
transaction. The client must never delete its local pending events before receiving
and validating that committed snapshot.

## Replay and conflict rules

1. Validate the snapshot envelope and all event envelopes before replay.
2. Ignore an event only when its immutable eventId is already included in the trusted
   snapshot's applied-event set or is covered by that device's accepted checkpoint.
3. Reject gaps, broken previous-event links, duplicate IDs with changed content, and
   events whose base snapshot is unknown or from a future revision.
4. Apply an event only when its declared precondition matches the current canonical
   entity state. Otherwise persist a conflict candidate; do not overwrite the entity.
5. Keep deletes as tombstones. A later update cannot silently resurrect a tombstoned
   entity; recreation must use a new syncId or an explicit restore operation.
6. A conflict blocks automatic commit for the affected entity. The local and remote
   candidates must remain recoverable until an explicit resolution is committed.
7. A committed snapshot advances revision and per-device checkpoints atomically.

The current pure journal prototype is stricter and simpler: it validates complete
chains from sequence 1 and uses full before/after entity snapshots. It is not yet a
checkpoint-aware implementation of this design.

## Counter semantics — separate from entity CRUD

Counters must not be represented as ordinary absolute entity edits if concurrent
increment and reset behavior is expected.

- An increment is a uniquely identified operation scoped to a counter and counter
  epoch. Duplicate delivery of the same operation ID counts once.
- A reset/set starts a new epoch and records the causal context (the per-device
  checkpoints or vector context observed by the resetting device).
- Increments causally after the reset belong to the new epoch.
- An increment concurrent with a reset is ambiguous under the product's current
  semantics. It must be surfaced for resolution or handled by a specifically approved
  product rule; it must not be silently added to the new value or discarded.
- Built-in adhkar counts, custom zikr counts, task completion, and derived daily
  history are distinct domains. Their event semantics must be specified separately.
- Daily history that is derivable from canonical counter events must be recomputed
  from those events; it must not also be independently merged as another source of
  truth.

An isolated pure prototype now exists in `src/sync/counter-events.mjs`. It models
positive increments with unique operation IDs, reset/set events that start a new
epoch, and a causal context vector on reset. Increments observed by the reset are
already represented by its value and are not double-counted. Increments authored
after observing the reset identify that reset and apply to the new epoch. An old-epoch
increment outside the reset's causal context, a new-epoch increment that does not
identify the active reset, or concurrent reset branches produce conflicts.

This prototype is deliberately strict and incomplete: it does not persist a vector
clock, authenticate device sequence claims, infer causality from wall-clock time,
or define separate production semantics for built-in adhkar, custom zikr, tasks,
and history. It has no integration with the existing app counters. The scalar-map
merge remains unchanged and conservative.

## Crash and retry boundaries

The eventual client storage adapter must prove these boundaries with fault injection:

- crash before local event append: no event is acknowledged as durable;
- crash after append but before upload: event is retried with the same ID and sequence;
- server commit succeeds but response is lost: retry is idempotent and fetches the
  already committed revision;
- snapshot download is interrupted: old snapshot and pending events remain usable;
- new snapshot is validated but local atomic replacement fails: old state remains
  recoverable and the new snapshot can be retried;
- local snapshot replacement succeeds but cleanup fails: replay/cleanup is idempotent;
- restore from backup preserves pending events and checkpoint lineage.

A pure transition model now exists in `src/sync/recovery-protocol.mjs`,
with tests in `tests/sync/recovery-protocol.test.mjs`. It models local pending-event
append, idempotent server batch acceptance, lost-response retry, acknowledgement
recording, snapshot staging and validation, snapshot installation, replay filtering,
idempotent cleanup, and backup restoration. The model rejects revision rollback and
snapshots that omit events already acknowledged by the server.

The model also includes optimistic revision checks for concurrent writers,
per-device sequence uniqueness persisted across server-model reconstruction, and
refusal to replay a compacted event whose content digest is unavailable. Accepted
canonical event digests and device/sequence ownership are copied into the proposed
snapshot so a reconstructed server model can validate retries and reject sequence
reuse. The local client model also verifies the retained event content before
ignoring an already-applied pending ID during append, replay filtering, or cleanup;
an ID match alone never authorizes silent discard. A snapshot that compacts events
must retain trusted canonical event digests (or an equally strong verifiable
checkpoint mechanism) if it expects the server to validate old event-ID retries.

The model deliberately represents server and client states as immutable values. It
does not provide real transaction isolation, browser storage atomicity, durable writes,
network retry, authenticated device identity, cryptographic digest generation or
verification, snapshot authenticity, or quota/interruption guarantees. Its revision
check specifies the compare-and-swap behavior a real server transaction must enforce;
the pure model cannot prove that the database enforces it under concurrent requests. Browser storage atomicity must be tested in real
browsers with quota and interruption scenarios. Server atomicity must be covered by
database transaction tests and concurrent-request tests.


## Retention, compaction, and resource bounds

The current pure prototypes intentionally do not prune applied event IDs, retained
event-content digests, device checkpoints, tombstones, or client pending events.
Their metadata therefore grows with accepted activity. This is a known scalability
limitation, not a production retention policy. No arbitrary count or byte limit is
safe to add before the product defines what happens to an offline device that returns
after the limit has been reached.

A checkpoint can make the event *bodies* before its contiguous boundary unnecessary
for state reconstruction, but it does not by itself prove that an old event ID can
never be replayed with altered content. If the server promises indefinite idempotent
retry validation, it must retain sufficient identity evidence indefinitely (for
example, canonical event digests or a formally specified compact commitment). Simply
deleting old IDs or digests weakens that guarantee. A checkpoint-only policy may
instead reject every event at or below the trusted device sequence boundary, but
that requires authenticated device identity, immutable device sequence allocation,
global event-ID uniqueness rules, and a defined response to device restoration or
sequence rollback. Those conditions are not yet implemented by the prototype.

Before production integration, specify and test:
- maximum serialized event size and maximum batch size, with deterministic splitting
  and retry behavior for oversized uploads;
- maximum pending-event storage and the user-visible recovery path when browser quota
  is exhausted (never silently discard an event);
- retention and revocation rules for inactive devices and tombstones;
- whether old event-ID retries remain verifiable forever or become explicitly stale
  after a trusted checkpoint, including the exact server rejection behavior;
- bounded diagnostic/error metadata that cannot grow with every retry.

Until these policies and their failure behavior are approved, preserve correctness
metadata rather than pruning it. The prototypes have no production storage adapter
and currently impose no resource quotas; their test success does not establish
long-running memory, browser-quota, or server-storage safety.

## Rollout gates

Before production integration:

1. Approve stable device identity and registration/revocation policy.
2. Finalize entity identity migration for legacy records; unresolved records stay
   quarantined and are never guessed.
3. Review the isolated counter-event prototype, then define counter epochs and
   product behavior for concurrent increment/reset separately for each counter domain.
4. Implement checkpoint-aware validation/replay and canonical digest tests.
5. Implement transactional server snapshot/checkpoint commits and RLS/RPC tests.
6. Implement a client storage adapter with fault-injection tests and backup recovery;
   treat the pure recovery model as a specification aid, not evidence of browser durability.
7. Run two real browser profiles against a staging backend, including offline,
   simultaneous edits, retries, deletion, reset, account sign-out and restore.
8. Review privacy, retention, device revocation, and inactive-device tombstone policy.
9. Obtain explicit approval before any production wiring or release.

Until all gates pass, the event journal remains an isolated experiment.


## Legacy migration and long-offline deletion audit

The legacy-ID planner now rejects non-JSON inputs before fingerprinting. Undefined
values, non-finite numbers, accessors, symbol keys, sparse/decorated arrays, exotic
objects, and circular references cannot be normalized into a misleading identity.
Authoritative baseline records must have a nonblank legacy ID, and blank device IDs
remain unresolved. Fingerprints still include the complete record; therefore an
edited legacy record is intentionally quarantined rather than guessed into a cloud
identity. These checks are isolated planner behavior and do not migrate production
records.

A separate deletion limitation remains in the current three-way merge prototype:
entity arrays represent absence as deletion but do not carry a durable tombstone
collection or a trusted deletion checkpoint. If a stale device reconnects after a
deletion and presents an old record against a base snapshot in which that record is
already absent, the merge cannot distinguish an old copy from a legitimate new
creation with the same syncId. It may therefore treat the old record as a new
addition. This is a resurrection risk for long-offline devices.

Do not integrate deletion/merge behavior into production until a tombstone protocol
is specified. At minimum it must define immutable deletion identity, authenticated
deletion revision/event, tombstone propagation to every registered device, inactive
device expiry/revocation, explicit restore semantics, and the behavior of a device
returning after tombstone retention has ended. A tombstone must not be pruned merely
because currently active devices acknowledged it unless the inactive-device policy
makes later stale writes impossible or explicitly rejects them.

The three-way merge prototype also now preserves prototype-sensitive keys such as
`__proto__`, `constructor`, and `toString` as ordinary own data properties. This
prevents JavaScript object prototype setters from silently dropping user keys during
merge. Regression tests cover both ordinary object fields and nested counter maps.

These are audit findings and prototype safeguards only. No production tombstones,
deletion policy, migration writes, or user-data transformations have been deployed.


## Explicit deletion and restore semantics — isolated prototype

The event journal now models deletion as a tombstone carrying the entity `syncId`,
the immutable deleting `eventId`, and the proposed commit revision. Snapshot
validation requires a positive tombstone commit revision that does not exceed the
snapshot revision. A tombstone and an active entity with the same `syncId` cannot
coexist in one snapshot.

A stale device cannot revive a deleted entity by sending an ordinary update or
create event with the same `syncId`. Updates against tombstones conflict. A create
using a tombstoned ID is rejected as `resurrection_requires_new_sync_id`; ordinary
recreation must use a new stable ID.

An intentional restore is a distinct `restore` event. It requires
`before=null`, a complete entity in `after`, and `restoreOfEventId` equal to the
exact tombstone's `deletedByEventId`. A missing tombstone or mismatched deletion
reference is a conflict. Only this explicit operation removes the tombstone.
This is a deterministic state-machine rule, not an authorization system: a future
server must independently authenticate the user/device and enforce whether that
actor may restore the record.

The prototype does not yet define tombstone garbage collection, registered-device
expiry, account-level recovery, or a maximum offline interval. Therefore it
intentionally retains tombstones indefinitely. A production system must either
retain deletion evidence indefinitely or revoke/expire inactive device identities
and reject their stale writes after a documented recovery flow. No age-based
tombstone cleanup is safe without that policy.

The current restore operation is still a pure replay rule. It does not expose a
user-facing restore UI, persist restore approvals, or provide transactional server
enforcement. It is not connected to production storage or the live sync RPC.


## Returning devices and tombstone retention — isolated policy model

The isolated policy helper in `src/sync/device-lifecycle.mjs` defines a conservative
return path for a device that has been offline while the account's snapshot advanced:

1. Device registration and revocation state are server-owned records. A client-supplied
   device ID or claimed snapshot revision is not proof of registration or acknowledgement.
2. A revoked device is rejected before its pending events are considered. It must use
   a separately authenticated recovery/re-enrollment flow; the old device identity
   must not silently become active again.
3. An active device whose server-recorded acknowledgement is behind the current
   snapshot must first download and validate that exact current snapshot.
4. Only after the server records acknowledgement of the current revision may its
   pending events be considered for replay against the current snapshot. Old pending
   events are not blindly applied: tombstones and before-state preconditions must
   still reject stale resurrection or surface a conflict.
5. Inactivity is an informational classification only. Elapsed time does not
   automatically revoke a device, authorize stale writes, or permit tombstone cleanup.

The pure helper also describes a possible tombstone-pruning gate. Pruning is denied
unless an explicit retention policy has been approved, every currently active
registered device has acknowledged at least the deletion revision, revoked devices
are technically unable to write, device IDs are never reused, and newly enrolled
devices always receive the current snapshot. An unacknowledged active device blocks
pruning. A revoked device does not block pruning only under all of those explicit
guarantees.

These are modeled prerequisites, not implemented server controls. The helper does
not authenticate users/devices, persist acknowledgements, revoke registrations,
prevent ID reuse, enforce snapshot delivery, authorize restore, or delete tombstones.
The model is not connected to production sync. Until a transactional server adapter
enforces the guarantees and dedicated backend tests prove them, production tombstones
must not be pruned. Event-ID digest retention is a separate concern and is not
made safe by tombstone collection.
