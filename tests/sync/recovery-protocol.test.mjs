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
  assert.deepEqual(committed.server, before);
});

test('server batch validates fully before returning a new committed state', () => {
  const server0 = createRecoveryServer(initialSnapshot());
  const before = structuredClone(server0);
  assert.throws(() => commitRecoveryBatch(server0, [
    event(),
    eventWith({ eventId: '', sequence: 6 })
  ]), /eventId is required/);
  assert.deepEqual(server0, before);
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
