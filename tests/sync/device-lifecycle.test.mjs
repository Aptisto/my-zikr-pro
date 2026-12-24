import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acknowledgeCurrentSnapshot,
  assessDeviceSync,
  assessTombstonePruning,
  classifyDeviceActivity
} from '../../src/sync/device-lifecycle.mjs';

const activeDevice = (overrides = {}) => ({
  deviceId: 'device-A',
  status: 'active',
  registeredAt: 100,
  lastSeenAt: 200,
  lastAcknowledgedRevision: 7,
  revokedAt: null,
  ...overrides
});

const approvedPolicy = {
  explicitlyApproved: true,
  revokedDevicesCannotWrite: true,
  deviceIdsNeverReused: true,
  newDevicesReceiveCurrentSnapshot: true
};

const tombstone = {
  syncId: 'zikr-1',
  deletedByEventId: 'device-B:delete-1',
  commitRevision: 8
};

test('a long-offline device is classified inactive but is not automatically revoked', () => {
  const device = activeDevice({ lastSeenAt: 100 });
  assert.equal(classifyDeviceActivity(device, 100000, 1000), 'inactive');
  assert.deepEqual(assessDeviceSync(device, 8), {
    allowed: false,
    reason: 'snapshot_refresh_required',
    requiredRevision: 8
  });
});

test('a returning device must acknowledge the current snapshot before replay', () => {
  const stale = activeDevice();
  assert.equal(assessDeviceSync(stale, 8).reason, 'snapshot_refresh_required');

  const acknowledged = acknowledgeCurrentSnapshot(stale, 8, 8);
  assert.equal(acknowledged.lastAcknowledgedRevision, 8);
  assert.deepEqual(assessDeviceSync(acknowledged, 8), {
    allowed: true,
    reason: 'ready_for_server_replay',
    replayAgainstCurrentSnapshot: true
  });
});

test('snapshot acknowledgement cannot skip or move backwards from current revision', () => {
  const device = activeDevice({ lastAcknowledgedRevision: 8 });
  assert.throws(() => acknowledgeCurrentSnapshot(device, 7, 8), /current/);
  assert.throws(() => acknowledgeCurrentSnapshot(device, 9, 8), /current/);
});

test('revoked device cannot sync or acknowledge a snapshot', () => {
  const revoked = activeDevice({
    status: 'revoked',
    revokedAt: 300
  });
  assert.deepEqual(assessDeviceSync(revoked, 8), {
    allowed: false,
    reason: 'device_revoked'
  });
  assert.equal(classifyDeviceActivity(revoked, 400, 100), 'revoked');
  assert.throws(() => acknowledgeCurrentSnapshot(revoked, 8, 8), /Revoked/);
});

test('tombstone cannot be pruned while an active device has not acknowledged deletion', () => {
  const devices = [
    activeDevice({ deviceId: 'device-A', lastAcknowledgedRevision: 8 }),
    activeDevice({ deviceId: 'device-B', lastAcknowledgedRevision: 7 })
  ];
  assert.deepEqual(assessTombstonePruning(tombstone, devices, approvedPolicy), {
    allowed: false,
    reason: 'active_device_has_not_acknowledged_deletion',
    deviceId: 'device-B'
  });
});

test('revoked devices do not block pruning only when every explicit safety guard is approved', () => {
  const devices = [
    activeDevice({ deviceId: 'device-A', lastAcknowledgedRevision: 8 }),
    activeDevice({ deviceId: 'device-old', status: 'revoked', revokedAt: 500 })
  ];
  assert.deepEqual(assessTombstonePruning(tombstone, devices, approvedPolicy), {
    allowed: true,
    reason: 'all_retention_guards_satisfied'
  });
});

test('incomplete retention policy always preserves tombstones', () => {
  for (const key of Object.keys(approvedPolicy)) {
    const policy = { ...approvedPolicy, [key]: false };
    assert.equal(assessTombstonePruning(tombstone, [], policy).allowed, false);
  }
  assert.equal(assessTombstonePruning(tombstone, [], {}).reason, 'retention_policy_not_approved');
});

test('invalid device metadata and duplicate device IDs are rejected', () => {
  assert.throws(() => assessDeviceSync(activeDevice({ lastAcknowledgedRevision: -1 }), 8));
  assert.throws(() => assessTombstonePruning(tombstone, [
    activeDevice(),
    activeDevice()
  ], approvedPolicy), /Duplicate/);
});
