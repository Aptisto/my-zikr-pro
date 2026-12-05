/**
 * Pure crash/retry model for sync recovery.
 *
 * This is a deterministic protocol model for tests, not a storage adapter.
 * It performs no I/O and does not claim browser or database atomicity.
 */

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertJsonData(value, label, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object') {
    throw new TypeError(label + ' must contain only JSON-safe values');
  }
  if (ancestors.has(value)) throw new TypeError(label + ' must not contain circular references');
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : (prototype !== Object.prototype && prototype !== null)) {
    throw new TypeError(label + ' must contain only plain objects and arrays');
  }
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some(key => typeof key === 'symbol')) {
    throw new TypeError(label + ' must not contain symbol keys');
  }
  const keys = Object.keys(value);
  if (array && (ownKeys.length !== keys.length + 1 || keys.length !== value.length ||
      keys.some(key => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))) {
    throw new TypeError(label + ' must not contain sparse arrays or extra array properties');
  }
  for (const key of array ? keys : Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new TypeError(label + ' must not contain accessors or non-enumerable properties');
    }
    ancestors.add(value);
    assertJsonData(descriptor.value, label, ancestors);
    ancestors.delete(value);
  }
}

function clone(value) {
  return structuredClone(value);
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + stable(value[key])
  ).join(',') + '}';
  return JSON.stringify(value);
}

function requireId(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(label + ' is required');
}

function validateSnapshot(snapshot) {
  if (!isObject(snapshot)) throw new TypeError('Invalid recovery snapshot');
  assertJsonData(snapshot, 'Recovery snapshot');
  if (!Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < 0 || !Array.isArray(snapshot.appliedEventIds) ||
      snapshot.appliedEventIds.some(id => typeof id !== 'string' || !id.trim()) ||
      new Set(snapshot.appliedEventIds).size !== snapshot.appliedEventIds.length) {
    throw new TypeError('Invalid recovery snapshot');
  }
  const appliedIds = new Set(snapshot.appliedEventIds);
  if (snapshot.eventDigests !== undefined) {
    if (!isObject(snapshot.eventDigests)) throw new TypeError('Invalid recovery event digests');
    for (const [eventId, digest] of Object.entries(snapshot.eventDigests)) {
      if (!appliedIds.has(eventId) || typeof digest !== 'string' || !digest) {
        throw new TypeError('Invalid recovery event digest entry');
      }
    }
  }
  const owners = snapshot.deviceSequenceOwners === undefined ? [] : snapshot.deviceSequenceOwners;
  if (!Array.isArray(owners)) throw new TypeError('Invalid device sequence owners');
  const sequenceKeys = new Set();
  const ownedEventIds = new Set();
  for (const owner of owners) {
    if (!isObject(owner) || typeof owner.deviceId !== 'string' || !owner.deviceId.trim() ||
        !Number.isSafeInteger(owner.sequence) || owner.sequence < 1 ||
        typeof owner.eventId !== 'string' || !appliedIds.has(owner.eventId)) {
      throw new TypeError('Invalid device sequence owner');
    }
    const key = JSON.stringify([owner.deviceId, owner.sequence]);
    if (sequenceKeys.has(key) || ownedEventIds.has(owner.eventId)) {
      throw new TypeError('Duplicate device sequence owner');
    }
    sequenceKeys.add(key);
    ownedEventIds.add(owner.eventId);
  }
}

function validateEvent(event) {
  if (!isObject(event)) throw new TypeError('Invalid pending event');
  assertJsonData(event, 'Pending event');
  requireId(event.eventId, 'eventId');
  requireId(event.deviceId, 'deviceId');
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
    throw new TypeError('Invalid pending event sequence');
  }
}

function assertAppliedEventMatches(snapshot, event) {
  const digest = snapshot.eventDigests?.[event.eventId];
  if (typeof digest !== 'string' || !digest) {
    throw new TypeError('Applied pending event has no retained digest; refusing unverifiable replay');
  }
  if (digest !== stable(event)) {
    throw new TypeError('Applied pending event ID reused with different content');
  }
}

export function createRecoveryClient(snapshot, pendingEvents = []) {
  validateSnapshot(snapshot);
  const ids = new Set();
  for (const event of pendingEvents) {
    validateEvent(event);
    if (ids.has(event.eventId)) throw new TypeError('Duplicate pending event ID');
    ids.add(event.eventId);
  }
  return {
    snapshot: clone(snapshot),
    pendingEvents: clone(pendingEvents),
    stagedSnapshot: null,
    lastServerAck: null
  };
}

export function createRecoveryServer(snapshot) {
  validateSnapshot(snapshot);
  const eventContentById = Object.create(null);
  const suppliedDigests = isObject(snapshot.eventDigests) ? snapshot.eventDigests : {};
  for (const id of snapshot.appliedEventIds) {
    eventContentById[id] = Object.hasOwn(suppliedDigests, id)
      ? suppliedDigests[id]
      : null;
  }
  const eventSequenceByDevice = Object.create(null);
  for (const owner of snapshot.deviceSequenceOwners || []) {
    eventSequenceByDevice[JSON.stringify([owner.deviceId, owner.sequence])] = owner.eventId;
  }
  return {
    snapshot: clone(snapshot),
    eventContentById,
    eventSequenceByDevice
  };
}

/** Append durably in the model; repeated identical append is idempotent. */
export function appendPendingEvent(client, event) {
  validateEvent(event);
  const isAlreadyApplied = client.snapshot.appliedEventIds.includes(event.eventId);
  if (isAlreadyApplied) assertAppliedEventMatches(client.snapshot, event);
  const existing = client.pendingEvents.find(item => item.eventId === event.eventId);
  if (existing) {
    if (stable(existing) !== stable(event)) throw new TypeError('Pending event ID reused with different content');
    return clone(client);
  }
  if (isAlreadyApplied) return clone(client);
  return {
    ...clone(client),
    pendingEvents: [...clone(client.pendingEvents), clone(event)]
  };
}

/**
 * Atomic server-side batch model with optimistic revision checking.
 * A new accepted batch advances revision once. Same event ID + same content
 * is idempotent; changed content or reused device sequence is rejected.
 * Compacted IDs without retained digests cannot be safely replay-verified.
 */
export function commitRecoveryBatch(server, events, expectedRevision = server.snapshot.revision) {
  if (!Array.isArray(events)) throw new TypeError('Events must be an array');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new TypeError('Invalid expected server revision');
  }
  if (expectedRevision !== server.snapshot.revision) {
    throw new Error('Stale server revision; fetch latest snapshot and retry');
  }
  const next = clone(server);
  // Keep attacker-controlled IDs out of Object.prototype and distinguish
  // absent keys from inherited names such as "constructor" and "toString".
  next.eventContentById = Object.assign(Object.create(null), server.eventContentById);
  next.eventSequenceByDevice = Object.assign(Object.create(null), server.eventSequenceByDevice);
  const seenInBatch = new Map();
  const newlyAccepted = [];
  for (const event of events) {
    validateEvent(event);
    const encoded = stable(event);
    if (seenInBatch.has(event.eventId) && seenInBatch.get(event.eventId) !== encoded) {
      throw new TypeError('Batch reuses event ID with different content');
    }
    seenInBatch.set(event.eventId, encoded);
    const hasExisting = Object.hasOwn(next.eventContentById, event.eventId);
    const existing = hasExisting ? next.eventContentById[event.eventId] : undefined;
    if (hasExisting) {
      if (existing === null) {
        throw new TypeError('Compacted event has no retained digest; refusing unverifiable replay');
      }
      if (existing !== encoded) {
        throw new TypeError('Server event ID reused with different content');
      }
      continue;
    }
    const sequenceKey = JSON.stringify([event.deviceId, event.sequence]);
    const hasSequenceOwner = Object.hasOwn(next.eventSequenceByDevice, sequenceKey);
    const sequenceOwner = hasSequenceOwner ? next.eventSequenceByDevice[sequenceKey] : undefined;
    if (hasSequenceOwner && sequenceOwner !== event.eventId) {
      throw new TypeError('Device sequence reused by another event');
    }
    next.eventContentById[event.eventId] = encoded;
    next.eventSequenceByDevice[sequenceKey] = event.eventId;
    next.snapshot.eventDigests = Object.assign(
      Object.create(null),
      next.snapshot.eventDigests || {}
    );
    next.snapshot.eventDigests[event.eventId] = encoded;
    next.snapshot.deviceSequenceOwners = [
      ...(next.snapshot.deviceSequenceOwners || []),
      {
        deviceId: event.deviceId,
        sequence: event.sequence,
        eventId: event.eventId
      }
    ];
    newlyAccepted.push(event.eventId);
  }
  if (newlyAccepted.length) {
    next.snapshot.revision += 1;
    next.snapshot.appliedEventIds = [
      ...next.snapshot.appliedEventIds,
      ...newlyAccepted
    ];
  }
  return {
    server: next,
    acknowledgement: {
      revision: next.snapshot.revision,
      acceptedEventIds: [...seenInBatch.keys()].filter(id =>
        next.snapshot.appliedEventIds.includes(id)
      ).sort()
    }
  };
}

/** Record a response without deleting local pending events. */
export function recordRecoveryAck(client, acknowledgement) {
  if (!isObject(acknowledgement) || !Number.isSafeInteger(acknowledgement.revision) ||
      !Array.isArray(acknowledgement.acceptedEventIds)) {
    throw new TypeError('Invalid server acknowledgement');
  }
  return { ...clone(client), lastServerAck: clone(acknowledgement) };
}

/** Download and validate a candidate snapshot before local installation. */
export function stageRecoverySnapshot(client, snapshot) {
  validateSnapshot(snapshot);
  if (snapshot.revision < client.snapshot.revision) {
    throw new TypeError('Refusing snapshot revision rollback');
  }
  const ackIds = new Set(client.lastServerAck?.acceptedEventIds || []);
  const snapshotIds = new Set(snapshot.appliedEventIds);
  for (const id of ackIds) {
    if (!snapshotIds.has(id)) throw new TypeError('Snapshot does not include acknowledged event');
  }
  if (client.lastServerAck && snapshot.revision < client.lastServerAck.revision) {
    throw new TypeError('Snapshot is older than acknowledged server revision');
  }
  return { ...clone(client), stagedSnapshot: clone(snapshot) };
}

/**
 * Models one atomic local snapshot-pointer swap. Pending events are intentionally
 * retained until cleanup; replay must filter events already in appliedEventIds.
 */
export function installStagedRecoverySnapshot(client) {
  if (!client.stagedSnapshot) throw new TypeError('No validated snapshot is staged');
  return {
    ...clone(client),
    snapshot: clone(client.stagedSnapshot)
  };
}

/** Idempotent cleanup after installation; safe to retry after interruption. */
export function cleanupRecoveredPendingEvents(client) {
  const applied = new Set(client.snapshot.appliedEventIds);
  const pendingEvents = [];
  for (const event of client.pendingEvents) {
    if (applied.has(event.eventId)) {
      validateEvent(event);
      assertAppliedEventMatches(client.snapshot, event);
    } else {
      pendingEvents.push(event);
    }
  }
  return {
    ...clone(client),
    pendingEvents: clone(pendingEvents),
    stagedSnapshot: null,
    lastServerAck: null
  };
}

/** Only pending events not already covered by the trusted snapshot may replay. */
export function getReplayablePendingEvents(client) {
  const applied = new Set(client.snapshot.appliedEventIds);
  const replayable = [];
  for (const event of client.pendingEvents) {
    if (applied.has(event.eventId)) {
      validateEvent(event);
      assertAppliedEventMatches(client.snapshot, event);
    } else {
      replayable.push(event);
    }
  }
  return replayable.map(clone);
}

/** Restore requires a complete snapshot plus its original pending event set. */
export function restoreRecoveryBackup(backup) {
  if (!isObject(backup) || !Array.isArray(backup.pendingEvents)) {
    throw new TypeError('Backup must include snapshot and pending events');
  }
  return createRecoveryClient(backup.snapshot, backup.pendingEvents);
}
