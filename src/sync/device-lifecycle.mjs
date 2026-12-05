/**
 * Isolated device lifecycle and tombstone-retention policy.
 *
 * Pure policy helpers only. They do not authenticate callers, persist device
 * records, revoke devices, or prune tombstones.
 */

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validRevision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateDevice(device) {
  if (!device || typeof device !== 'object' || Array.isArray(device) ||
      !validId(device.deviceId) ||
      !['active', 'revoked'].includes(device.status) ||
      !Number.isSafeInteger(device.registeredAt) || device.registeredAt < 0 ||
      !Number.isSafeInteger(device.lastSeenAt) || device.lastSeenAt < device.registeredAt ||
      !validRevision(device.lastAcknowledgedRevision)) {
    throw new TypeError('Invalid registered device record');
  }
  if (device.status === 'active' && device.revokedAt !== null) {
    throw new TypeError('Active device must have revokedAt=null');
  }
  if (device.status === 'revoked' &&
      (!Number.isSafeInteger(device.revokedAt) || device.revokedAt < device.registeredAt)) {
    throw new TypeError('Revoked device requires a valid revokedAt timestamp');
  }
  return true;
}

/**
 * Inactivity is informational. It never revokes a device or authorizes
 * tombstone collection by itself.
 */
export function classifyDeviceActivity(device, now, inactiveAfterMs) {
  validateDevice(device);
  if (!Number.isSafeInteger(now) || now < device.lastSeenAt ||
      !Number.isSafeInteger(inactiveAfterMs) || inactiveAfterMs < 0) {
    throw new TypeError('Invalid activity assessment time or threshold');
  }
  if (device.status === 'revoked') return 'revoked';
  return now - device.lastSeenAt >= inactiveAfterMs ? 'inactive' : 'active';
}

/**
 * A stale device must first download and validate the latest committed
 * snapshot. The server-side acknowledgement, not a client-supplied claim,
 * is the gate that permits pending-event replay.
 */
export function assessDeviceSync(device, currentRevision) {
  validateDevice(device);
  if (!validRevision(currentRevision) ||
      device.lastAcknowledgedRevision > currentRevision) {
    throw new TypeError('Invalid current snapshot revision');
  }
  if (device.status === 'revoked') {
    return { allowed: false, reason: 'device_revoked' };
  }
  if (device.lastAcknowledgedRevision < currentRevision) {
    return {
      allowed: false,
      reason: 'snapshot_refresh_required',
      requiredRevision: currentRevision
    };
  }
  return {
    allowed: true,
    reason: 'ready_for_server_replay',
    replayAgainstCurrentSnapshot: true
  };
}

/**
 * Record acknowledgement only after the client has validated the exact
 * current snapshot. This function returns a proposed record; persistence
 * and caller authentication belong to the server adapter.
 */
export function acknowledgeCurrentSnapshot(device, acknowledgedRevision, currentRevision) {
  validateDevice(device);
  if (device.status !== 'active') throw new Error('Revoked devices cannot acknowledge snapshots');
  if (!validRevision(acknowledgedRevision) || !validRevision(currentRevision) ||
      acknowledgedRevision !== currentRevision ||
      acknowledgedRevision < device.lastAcknowledgedRevision) {
    throw new Error('Snapshot acknowledgement must match the current non-decreasing revision');
  }
  return { ...device, lastAcknowledgedRevision: acknowledgedRevision };
}

/**
 * Conservative tombstone collection gate. All guarantees are explicit
 * prerequisites; inactivity or elapsed wall-clock time is never sufficient.
 */
export function assessTombstonePruning(tombstone, registeredDevices, policy) {
  if (!tombstone || typeof tombstone !== 'object' ||
      !validId(tombstone.syncId) || !validId(tombstone.deletedByEventId) ||
      !Number.isSafeInteger(tombstone.commitRevision) || tombstone.commitRevision < 1) {
    throw new TypeError('Invalid tombstone');
  }
  if (!Array.isArray(registeredDevices)) {
    throw new TypeError('Registered devices must be an array');
  }

  const seen = new Set();
  for (const device of registeredDevices) {
    validateDevice(device);
    if (seen.has(device.deviceId)) throw new TypeError('Duplicate registered device ID');
    seen.add(device.deviceId);
  }

  if (!policy || policy.explicitlyApproved !== true ||
      policy.revokedDevicesCannotWrite !== true ||
      policy.deviceIdsNeverReused !== true ||
      policy.newDevicesReceiveCurrentSnapshot !== true) {
    return { allowed: false, reason: 'retention_policy_not_approved' };
  }

  for (const device of registeredDevices) {
    if (device.status === 'active' &&
        device.lastAcknowledgedRevision < tombstone.commitRevision) {
      return {
        allowed: false,
        reason: 'active_device_has_not_acknowledged_deletion',
        deviceId: device.deviceId
      };
    }
  }

  return { allowed: true, reason: 'all_retention_guards_satisfied' };
}
