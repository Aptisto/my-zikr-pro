import test from 'node:test';
import assert from 'node:assert/strict';
import {
  replaySyncEvents,
  validateEventJournal,
  validateSyncEvent
} from '../../src/sync/event-journal.mjs';

const original = { syncId: 'zikr-1', name: 'Morning', target: 33, counts: { day1: 4 } };
const baseSnapshot = {
  revision: 7,
  entities: [original],
  tombstones: [],
  appliedEventIds: []
};

function event(overrides = {}) {
  return {
    schemaVersion: 1,
    eventId: 'device-A:event-1',
    deviceId: 'device-A',
    sequence: 1,
    previousEventId: null,
    baseRevision: 7,
    entitySyncId: 'zikr-1',
    operation: 'update',
    before: structuredClone(original),
    after: { ...structuredClone(original), target: 50 },
    ...overrides
  };
}

test('validates a well-formed update event', () => {
  assert.equal(validateSyncEvent(event()), true);
});

test('rejects event snapshots whose syncId differs from entitySyncId', () => {
  assert.throws(() => validateSyncEvent(event({
    after: { syncId: 'other-id', name: 'Bad', target: 1 }
  })), /syncId/);
});

test('replays a valid event and records its event ID', () => {
  const result = replaySyncEvents(baseSnapshot, [event()]);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.snapshot.entities[0].target, 50);
  assert.equal(result.snapshot.revision, 8);
  assert.deepEqual(result.snapshot.appliedEventIds, ['device-A:event-1']);
});

test('duplicate delivery of the same immutable event is idempotent', () => {
  const e = event();
  const result = replaySyncEvents(baseSnapshot, [e, structuredClone(e)]);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.snapshot.entities[0].target, 50);
  assert.equal(result.snapshot.appliedEventIds.length, 1);
});

test('reusing an event ID with different content is rejected', () => {
  assert.throws(() => validateEventJournal([
    event(),
    event({ after: { ...original, target: 60 } })
  ]), /reused with different event content/);
});

test('rejects a missing sequence in a device event chain', () => {
  assert.throws(() => validateEventJournal([
    event({ sequence: 1 }),
    event({ eventId: 'device-A:event-3', sequence: 3, previousEventId: 'device-A:event-1' })
  ]), /sequence gap/);
});

test('rejects a broken previous-event link', () => {
  assert.throws(() => validateEventJournal([
    event({ sequence: 1 }),
    event({
      eventId: 'device-A:event-2',
      sequence: 2,
      previousEventId: 'not-the-previous-event',
      before: { ...original, target: 50 },
      after: { ...original, target: 70 }
    })
  ]), /Broken event chain/);
});

test('stale before-state is surfaced without overwriting current data', () => {
  const result = replaySyncEvents(baseSnapshot, [event({
    before: { ...original, target: 20 },
    after: { ...original, target: 50 }
  })]);
  assert.equal(result.conflicts[0].reason, 'stale_before_state');
  assert.equal(result.snapshot.entities[0].target, 33);
  assert.equal(result.snapshot.appliedEventIds.length, 0);
});

test('delete event creates a tombstone instead of erasing deletion history', () => {
  const deletion = event({
    operation: 'delete',
    after: null
  });
  const result = replaySyncEvents(baseSnapshot, [deletion]);
  assert.equal(result.snapshot.entities.length, 0);
  assert.equal(result.snapshot.tombstones[0].syncId, 'zikr-1');
  assert.equal(result.snapshot.tombstones[0].deletedByEventId, deletion.eventId);
});

test('create event adds a new stable entity', () => {
  const creation = event({
    eventId: 'device-A:create-1',
    entitySyncId: 'zikr-new',
    operation: 'create',
    before: null,
    after: { syncId: 'zikr-new', name: 'New zikr', target: 10 }
  });
  const result = replaySyncEvents({ ...baseSnapshot, entities: [] }, [creation]);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.snapshot.entities[0].syncId, 'zikr-new');
});

test('two devices editing the same entity from one base do not silently overwrite', () => {
  const local = event({
    eventId: 'device-A:event-1',
    deviceId: 'device-A',
    after: { ...original, target: 50 }
  });
  const remote = event({
    eventId: 'device-B:event-1',
    deviceId: 'device-B',
    after: { ...original, target: 70 }
  });
  const result = replaySyncEvents(baseSnapshot, [local, remote]);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].reason, 'stale_before_state');
  assert.ok([50, 70].includes(result.snapshot.entities[0].target));
});

test('events based on a future snapshot revision are rejected as conflicts', () => {
  const result = replaySyncEvents(baseSnapshot, [event({ baseRevision: 8 })]);
  assert.equal(result.conflicts[0].reason, 'future_base_revision');
  assert.equal(result.snapshot.entities[0].target, 33);
});

function canonicalForTest(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalForTest).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonicalForTest(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

test('already applied event IDs are not replayed after snapshot restoration when digest matches', () => {
  const restored = {
    ...baseSnapshot,
    appliedEventIds: ['device-A:event-1'],
    appliedEventDigests: { 'device-A:event-1': canonicalForTest(event()) }
  };
  const result = replaySyncEvents(restored, [event()]);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.snapshot.entities[0].target, 33);
});

test('already applied event without a retained digest is rejected as unverifiable', () => {
  const restored = { ...baseSnapshot, appliedEventIds: ['device-A:event-1'] };
  assert.throws(
    () => replaySyncEvents(restored, [event()]),
    /no retained digest/
  );
});

test('already applied event ID with changed content is rejected', () => {
  const restored = {
    ...baseSnapshot,
    appliedEventIds: ['device-A:event-1'],
    appliedEventDigests: { 'device-A:event-1': canonicalForTest(event()) }
  };
  assert.throws(
    () => replaySyncEvents(restored, [event({ after: { ...original, target: 99 } })]),
    /reused with different content/
  );
});

test('replay never mutates the supplied snapshot or event objects', () => {
  const snapshot = structuredClone(baseSnapshot);
  const e = event();
  const beforeSnapshot = JSON.stringify(snapshot);
  const beforeEvent = JSON.stringify(e);
  replaySyncEvents(snapshot, [e]);
  assert.equal(JSON.stringify(snapshot), beforeSnapshot);
  assert.equal(JSON.stringify(e), beforeEvent);
});


test('checkpoint anchors a compacted journal segment at the next sequence', () => {
  const checkpoint = { deviceId: 'device-A', sequence: 4, lastEventId: 'device-A:event-4' };
  const next = event({
    eventId: 'device-A:event-5',
    sequence: 5,
    previousEventId: 'device-A:event-4'
  });
  assert.equal(validateEventJournal([next], [checkpoint]), true);
});

test('checkpoint rejects a missing event after the checkpoint boundary', () => {
  const checkpoint = { deviceId: 'device-A', sequence: 4, lastEventId: 'device-A:event-4' };
  assert.throws(() => validateEventJournal([
    event({ eventId: 'device-A:event-6', sequence: 6, previousEventId: 'device-A:event-5' })
  ], [checkpoint]), /sequence gap/);
});

test('checkpoint rejects a segment with the wrong previous-event anchor', () => {
  const checkpoint = { deviceId: 'device-A', sequence: 4, lastEventId: 'device-A:event-4' };
  assert.throws(() => validateEventJournal([
    event({ eventId: 'device-A:event-5', sequence: 5, previousEventId: 'wrong-anchor' })
  ], [checkpoint]), /Broken event chain/);
});

test('checkpoint rejects events already covered by its compacted prefix', () => {
  const checkpoint = { deviceId: 'device-A', sequence: 4, lastEventId: 'device-A:event-4' };
  assert.throws(() => validateEventJournal([
    event({ eventId: 'device-A:event-4', sequence: 4, previousEventId: 'device-A:event-3' })
  ], [checkpoint]), /at or before checkpoint/);
});

test('replay advances the device checkpoint after successful application', () => {
  const result = replaySyncEvents(baseSnapshot, [event()]);
  assert.deepEqual(result.snapshot.deviceCheckpoints, [{
    deviceId: 'device-A',
    sequence: 1,
    lastEventId: 'device-A:event-1'
  }]);
});

test('replay halts that device chain at its first unresolved event', () => {
  const stale = event({
    before: { ...original, target: 12 },
    after: { ...original, target: 50 }
  });
  const independentCreate = event({
    eventId: 'device-A:event-2',
    sequence: 2,
    previousEventId: 'device-A:event-1',
    entitySyncId: 'zikr-new',
    operation: 'create',
    before: null,
    after: { syncId: 'zikr-new', name: 'New', target: 5 }
  });
  const result = replaySyncEvents(baseSnapshot, [independentCreate, stale]);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.snapshot.entities.some(item => item.syncId === 'zikr-new'), false);
  assert.deepEqual(result.snapshot.deviceCheckpoints, [{
    deviceId: 'device-A',
    sequence: 0,
    lastEventId: null
  }]);
});

test('snapshot validation rejects duplicate stable entity IDs', () => {
  assert.throws(() => replaySyncEvents({
    ...baseSnapshot,
    entities: [original, { ...original }]
  }, []), /duplicate entity syncId/);
});

test('snapshot validation rejects duplicate device checkpoints', () => {
  const checkpoint = { deviceId: 'device-A', sequence: 3, lastEventId: 'e3' };
  assert.throws(() => replaySyncEvents({
    ...baseSnapshot,
    deviceCheckpoints: [checkpoint, checkpoint]
  }, []), /Duplicate device checkpoint/);
});

test('snapshot validation rejects null tombstones instead of treating them as empty', () => {
  assert.throws(() => replaySyncEvents({
    ...baseSnapshot,
    tombstones: null
  }, []), /tombstones must be an array/);
});

test('snapshot validation rejects null device checkpoints instead of treating them as empty', () => {
  assert.throws(() => replaySyncEvents({
    ...baseSnapshot,
    deviceCheckpoints: null
  }, []), /deviceCheckpoints must be an array/);
});

test('a tombstone blocks silent resurrection with the same syncId', () => {
  const tombstoned = {
    ...baseSnapshot,
    entities: [],
    tombstones: [{
      syncId: 'zikr-1',
      deletedByEventId: 'delete-event',
      commitRevision: 7
    }]
  };
  const creation = event({
    eventId: 'device-A:create-again',
    operation: 'create',
    before: null,
    after: { syncId: 'zikr-1', name: 'Resurrected', target: 10 }
  });
  const result = replaySyncEvents(tombstoned, [creation]);
  assert.equal(result.conflicts[0].reason, 'resurrection_requires_new_sync_id');
  assert.equal(result.snapshot.entities.length, 0);
  assert.equal(result.snapshot.tombstones.length, 1);
});

test('rejects event payloads that JSON cloning would silently alter', () => {
  assert.throws(() => validateSyncEvent(event({
    after: { ...original, optional: undefined }
  })), /JSON-safe/);
  assert.throws(() => validateSyncEvent(event({
    after: { ...original, target: Number.NaN }
  })), /JSON-safe/);
  assert.throws(() => validateSyncEvent(event({
    after: { ...original, createdAt: new Date() }
  })), /plain objects and arrays/);
});

test('rejects circular event payloads before canonicalization', () => {
  const after = { ...original, target: 50 };
  after.self = after;
  assert.throws(() => validateSyncEvent(event({ after })), /circular references/);
});

test('rejects sparse arrays nested in entity snapshots', () => {
  const sparse = [];
  sparse.length = 2;
  sparse[1] = 'value';
  assert.throws(() => validateSyncEvent(event({
    after: { ...original, tags: sparse }
  })), /sparse arrays/);
});

test('snapshot validation rejects values that JSON cloning would silently alter', () => {
  assert.throws(() => replaySyncEvents({
    ...baseSnapshot,
    entities: [{ ...original, optional: undefined }]
  }, []), /JSON-safe/);
});

test('validates already-applied event digests even after an earlier device conflict', () => {
  const first = event({
    eventId: 'device-A:event-1',
    sequence: 1,
    before: { ...original, target: 12 },
    after: { ...original, target: 50 }
  });
  const second = event({
    eventId: 'device-A:event-2',
    sequence: 2,
    previousEventId: 'device-A:event-1',
    before: { ...original, target: 50 },
    after: { ...original, target: 70 }
  });
  const restored = {
    ...baseSnapshot,
    appliedEventIds: [second.eventId],
    appliedEventDigests: { [second.eventId]: canonicalForTest(second) }
  };
  assert.throws(
    () => replaySyncEvents(restored, [
      first,
      { ...second, after: { ...original, target: 99 } }
    ]),
    /Applied event ID reused with different content/
  );
});

test('a stale offline create cannot resurrect an entity deleted on another device', () => {
  const tombstoned = {
    ...baseSnapshot,
    entities: [],
    tombstones: [{
      syncId: 'zikr-1',
      deletedByEventId: 'device-B:delete-1',
      commitRevision: 8
    }],
    revision: 8
  };
  const staleCreate = event({
    eventId: 'device-A:old-create',
    operation: 'create',
    before: null,
    after: { syncId: 'zikr-1', name: 'Old offline copy', target: 33 }
  });
  const result = replaySyncEvents(tombstoned, [staleCreate]);
  assert.equal(result.conflicts[0].reason, 'resurrection_requires_new_sync_id');
  assert.equal(result.snapshot.entities.length, 0);
  assert.equal(result.snapshot.tombstones[0].deletedByEventId, 'device-B:delete-1');
  assert.equal(result.snapshot.deviceCheckpoints[0].sequence, 0);
});

test('explicit restore must reference the exact deletion event', () => {
  const tombstoned = {
    ...baseSnapshot,
    entities: [],
    tombstones: [{
      syncId: 'zikr-1',
      deletedByEventId: 'device-B:delete-1',
      commitRevision: 8
    }],
    revision: 8
  };
  const restore = event({
    eventId: 'device-A:restore-1',
    operation: 'restore',
    before: null,
    after: { syncId: 'zikr-1', name: 'Restored intentionally', target: 44 },
    restoreOfEventId: 'device-B:delete-1'
  });
  const result = replaySyncEvents(tombstoned, [restore]);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.snapshot.entities[0].name, 'Restored intentionally');
  assert.equal(result.snapshot.tombstones.length, 0);
});

test('restore without a tombstone or with a different deletion reference is rejected', () => {
  const tombstoned = {
    ...baseSnapshot,
    entities: [],
    tombstones: [{
      syncId: 'zikr-1',
      deletedByEventId: 'device-B:delete-1',
      commitRevision: 8
    }],
    revision: 8
  };
  const mismatch = event({
    operation: 'restore',
    before: null,
    after: { syncId: 'zikr-1', name: 'Wrong restore', target: 44 },
    restoreOfEventId: 'some-other-delete'
  });
  const mismatchResult = replaySyncEvents(tombstoned, [mismatch]);
  assert.equal(mismatchResult.conflicts[0].reason, 'restore_reference_mismatch');
  assert.equal(mismatchResult.snapshot.tombstones.length, 1);

  const missingResult = replaySyncEvents(baseSnapshot, [mismatch]);
  assert.equal(missingResult.conflicts[0].reason, 'restore_without_tombstone');
});

test('restore event schema requires a deletion reference and rejects it on other operations', () => {
  assert.throws(() => validateSyncEvent(event({
    operation: 'restore',
    before: null,
    after: { syncId: 'zikr-1' }
  })), /restoreOfEventId/);
  assert.throws(() => validateSyncEvent(event({
    restoreOfEventId: 'unexpected-delete'
  })), /only valid for restore/);
});
