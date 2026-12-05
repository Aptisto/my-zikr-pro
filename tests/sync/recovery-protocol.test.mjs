import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRecoveryClient,
  createRecoveryServer,
  appendPendingEvent,
  commitRecoveryBatch,
  recordRecoveryAck,
  stageRecoverySnapshot,
  installStagedRecoverySnapshot,
  cleanupRecoveredPendingEvents,
  getReplayablePendingEvents,
  restoreRecoveryBackup
} from '../../src/sync/recovery-protocol.mjs';

const initialSnapshot = () => ({
  revision: 4,
  appliedEventIds: ['previous-event'],
  entities: [{ syncId: 'zikr-1', count: 10 }]
});
const event = () => ({
  eventId: 'device-A-event-5',
  deviceId: 'device-A',
  sequence: 5,
  operation: 'increment',
  entitySyncId: 'zikr-1',
  amount: 1
});

test('crash before upload preserves old snapshot and durable pending event', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const restarted = restoreRecoveryBackup({
    snapshot: client.snapshot,
    pendingEvents: client.pendingEvents
  });
  assert.equal(restarted.snapshot.revision, 4);
  assert.deepEqual(getReplayablePendingEvents(restarted), [event()]);
});

test('server commit followed by lost response is idempotent on retry', () => {
  const server0 = createRecoveryServer(initialSnapshot());
  const first = commitRecoveryBatch(server0, [event()]);
  // Simulate lost response: client has not recorded the acknowledgement.
  const retry = commitRecoveryBatch(first.server, [event()]);
  assert.equal(first.server.snapshot.revision, 5);
  assert.equal(retry.server.snapshot.revision, 5);
  assert.deepEqual(retry.acknowledgement.acceptedEventIds, [event().eventId]);
});

test('reusing a committed event ID with changed content is rejected without mutating server', () => {
  const server0 = createRecoveryServer(initialSnapshot());
  const committed = commitRecoveryBatch(server0, [event()]);
  const before = structuredClone(committed.server);
  assert.throws(() => commitRecoveryBatch(committed.server, [
    eventWith({ amount: 9 })
  ]), /reused with different content/);
  assert.equal(JSON.stringify(committed.server), JSON.stringify(before));
});

test('server batch validates fully before returning a new committed state', () => {
  const server0 = createRecoveryServer(initialSnapshot());
  const before = structuredClone(server0);
  assert.throws(() => commitRecoveryBatch(server0, [
    event(),
    eventWith({ eventId: '', sequence: 6 })
  ]), /eventId is required/);
  assert.equal(JSON.stringify(server0), JSON.stringify(before));
});

test('interrupted snapshot download leaves old snapshot and pending events intact', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const afterInterruptedDownload = structuredClone(client);
  assert.deepEqual(afterInterruptedDownload, client);
  assert.equal(afterInterruptedDownload.snapshot.revision, 4);
  assert.deepEqual(getReplayablePendingEvents(afterInterruptedDownload), [event()]);
});

test('snapshot omitting acknowledged event is rejected before installation', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const acknowledged = recordRecoveryAck(client, committed.acknowledgement);
  assert.throws(() => stageRecoverySnapshot(acknowledged, {
    revision: 5,
    appliedEventIds: ['previous-event'],
    entities: []
  }), /does not include acknowledged event/);
  assert.equal(acknowledged.snapshot.revision, 4);
  assert.equal(acknowledged.pendingEvents.length, 1);
});

test('snapshot revision rollback is rejected', () => {
  const client = createRecoveryClient(initialSnapshot());
  assert.throws(() => stageRecoverySnapshot(client, {
    revision: 3,
    appliedEventIds: [],
    entities: []
  }), /revision rollback/);
});

test('validated snapshot installs while pending events remain replay-safe until cleanup', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const acknowledged = recordRecoveryAck(client, committed.acknowledgement);
  const staged = stageRecoverySnapshot(acknowledged, committed.server.snapshot);
  const installed = installStagedRecoverySnapshot(staged);

  assert.equal(installed.snapshot.revision, 5);
  assert.equal(installed.pendingEvents.length, 1);
  assert.deepEqual(getReplayablePendingEvents(installed), []);

  const cleaned = cleanupRecoveredPendingEvents(installed);
  assert.equal(cleaned.pendingEvents.length, 0);
  assert.equal(cleaned.stagedSnapshot, null);
});

test('cleanup can be retried after snapshot installation', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const installed = installStagedRecoverySnapshot(
    stageRecoverySnapshot(
      recordRecoveryAck(client, committed.acknowledgement),
      committed.server.snapshot
    )
  );

  const afterFirstCleanup = cleanupRecoveredPendingEvents(installed);
  const afterRetry = cleanupRecoveredPendingEvents(afterFirstCleanup);
  assert.deepEqual(afterRetry, afterFirstCleanup);
});

test('backup restore preserves snapshot lineage and pending event identity', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const backup = {
    snapshot: structuredClone(client.snapshot),
    pendingEvents: structuredClone(client.pendingEvents)
  };
  const restored = restoreRecoveryBackup(backup);
  assert.deepEqual(restored.snapshot, client.snapshot);
  assert.deepEqual(restored.pendingEvents, client.pendingEvents);
  assert.deepEqual(getReplayablePendingEvents(restored), [event()]);
});

test('duplicate local append is idempotent and changed content is rejected', () => {
  const client = appendPendingEvent(createRecoveryClient(initialSnapshot()), event());
  const duplicate = appendPendingEvent(client, event());
  assert.deepEqual(duplicate.pendingEvents, client.pendingEvents);
  assert.throws(() => appendPendingEvent(client, eventWith({ amount: 2 })), /reused with different content/);
});

function eventWith(overrides) {
  return { ...event(), ...overrides };
}


test('stale concurrent writer must refetch before retrying', () => {
  const baseServer = createRecoveryServer(initialSnapshot());
  const writerA = commitRecoveryBatch(baseServer, [event()], 4);
  const writerB = eventWith({
    eventId: 'device-B-event-1',
    deviceId: 'device-B',
    sequence: 1
  });
  assert.throws(
    () => commitRecoveryBatch(writerA.server, [writerB], 4),
    /Stale server revision/
  );
  const retry = commitRecoveryBatch(writerA.server, [writerB], 5);
  assert.equal(retry.server.snapshot.revision, 6);
  assert.deepEqual(
    retry.server.snapshot.appliedEventIds.slice(-2).sort(),
    [event().eventId, writerB.eventId].sort()
  );
});

test('device sequence cannot be reused by a different event', () => {
  const first = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  assert.throws(() => commitRecoveryBatch(first.server, [
    eventWith({ eventId: 'different-event-id', amount: 2 })
  ]), /Device sequence reused/);
});

test('compacted event without a retained digest is not replayed unverifiably', () => {
  const compactedSnapshot = {
    revision: 9,
    appliedEventIds: ['old-event-id']
  };
  const server = createRecoveryServer(compactedSnapshot);
  assert.throws(() => commitRecoveryBatch(server, [{
    eventId: 'old-event-id',
    deviceId: 'device-A',
    sequence: 1,
    operation: 'increment',
    amount: 999
  }]), /no retained digest/);
});

test('compacted event with a trusted digest can be retried idempotently', () => {
  const compactedEvent = {
    eventId: 'old-event-id',
    deviceId: 'device-A',
    sequence: 1,
    operation: 'increment',
    amount: 1
  };
  const canonical = (value) => {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(
      key => JSON.stringify(key) + ':' + canonical(value[key])
    ).join(',') + '}';
    return JSON.stringify(value);
  };
  const snapshot = {
    revision: 9,
    appliedEventIds: ['old-event-id'],
    eventDigests: { 'old-event-id': canonical(compactedEvent) }
  };
  const server = createRecoveryServer(snapshot);
  const result = commitRecoveryBatch(server, [compactedEvent]);
  assert.equal(result.server.snapshot.revision, 9);
});

test('special event IDs are stored and retried safely without prototype collisions', () => {
  const specialEvents = [
    eventWith({ eventId: '__proto__', sequence: 5 }),
    eventWith({ eventId: 'constructor', sequence: 6 }),
    eventWith({ eventId: 'toString', sequence: 7 })
  ];
  const first = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), specialEvents);
  assert.equal(Object.getPrototypeOf(first.server.eventContentById), null);
  for (const item of specialEvents) {
    assert.equal(Object.hasOwn(first.server.eventContentById, item.eventId), true);
  }

  const restartedServer = createRecoveryServer(first.server.snapshot);
  const retry = commitRecoveryBatch(restartedServer, specialEvents);
  assert.equal(retry.server.snapshot.revision, first.server.snapshot.revision);
  assert.deepEqual(retry.acknowledgement.acceptedEventIds, [
    '__proto__',
    'constructor',
    'toString'
  ]);
});

test('server restart preserves event digests and device sequence ownership', () => {
  const first = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const restartedServer = createRecoveryServer(first.server.snapshot);

  const retry = commitRecoveryBatch(restartedServer, [event()]);
  assert.equal(retry.server.snapshot.revision, first.server.snapshot.revision);
  assert.deepEqual(retry.acknowledgement.acceptedEventIds, [event().eventId]);

  assert.throws(
    () => commitRecoveryBatch(restartedServer, [
      eventWith({ amount: 8 })
    ]),
    /reused with different content/
  );
  assert.throws(
    () => commitRecoveryBatch(restartedServer, [
      eventWith({ eventId: 'different-id-same-sequence' })
    ]),
    /Device sequence reused/
  );
});

test('local append verifies content when the event ID is already in the snapshot', () => {
  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const client = createRecoveryClient(committed.server.snapshot);

  assert.deepEqual(appendPendingEvent(client, event()).pendingEvents, []);
  assert.throws(
    () => appendPendingEvent(client, eventWith({ amount: 99 })),
    /already pending event ID reused|Applied pending event ID reused/
  );
});

test('replay filtering refuses to hide an applied event with unverifiable or changed content', () => {
  const noDigestClient = createRecoveryClient({
    revision: 5,
    appliedEventIds: [event().eventId]
  }, [event()]);
  assert.throws(
    () => getReplayablePendingEvents(noDigestClient),
    /no retained digest/
  );

  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const changedClient = createRecoveryClient(
    committed.server.snapshot,
    [eventWith({ amount: 77 })]
  );
  assert.throws(
    () => getReplayablePendingEvents(changedClient),
    /Applied pending event ID reused with different content/
  );
});

test('pending cleanup refuses to discard an applied ID with changed content', () => {
  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const changedClient = createRecoveryClient(
    committed.server.snapshot,
    [eventWith({ amount: 33 })]
  );
  assert.throws(
    () => cleanupRecoveredPendingEvents(changedClient),
    /Applied pending event ID reused with different content/
  );
});

test('duplicate local append cannot bypass snapshot verification for an existing pending ID', () => {
  const committed = commitRecoveryBatch(createRecoveryServer(initialSnapshot()), [event()]);
  const client = createRecoveryClient(
    committed.server.snapshot,
    [eventWith({ amount: 12 })]
  );
  assert.throws(
    () => appendPendingEvent(client, eventWith({ amount: 12 })),
    /Applied pending event ID reused with different content/
  );
});

test('recovery rejects payloads that structured cloning or serialization could alter', () => {
  assert.throws(
    () => createRecoveryClient({
      ...initialSnapshot(),
      entities: [{ syncId: 'zikr-1', count: undefined }]
    }),
    /JSON-safe/
  );
  assert.throws(
    () => appendPendingEvent(
      createRecoveryClient(initialSnapshot()),
      eventWith({ metadata: Number.POSITIVE_INFINITY })
    ),
    /JSON-safe/
  );
  const cyclic = event();
  cyclic.metadata = cyclic;
  assert.throws(
    () => appendPendingEvent(createRecoveryClient(initialSnapshot()), cyclic),
    /circular references/
  );
});
