/**
 * Experimental append-only event journal primitives.
 *
 * This module is intentionally isolated from the production app. It validates
 * and replays caller-supplied events against a snapshot; it does not persist,
 * transmit, timestamp, hash, or generate identifiers.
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

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value)) {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonical(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

function clone(value) {
  return value === null ? null : JSON.parse(JSON.stringify(value));
}

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

const OPERATIONS = new Set(['create', 'update', 'delete', 'restore']);

export function validateSyncEvent(event) {
  if (!isObject(event)) throw new TypeError('Event must be an object');
  assertJsonData(event, 'Event');
  if (event.schemaVersion !== 1) throw new TypeError('Unsupported event schemaVersion');
  if (!validId(event.eventId) || !validId(event.deviceId) || !validId(event.entitySyncId)) {
    throw new TypeError('eventId, deviceId and entitySyncId must be non-empty strings');
  }
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
    throw new TypeError('sequence must be a positive safe integer');
  }
  if (!Number.isSafeInteger(event.baseRevision) || event.baseRevision < 0) {
    throw new TypeError('baseRevision must be a non-negative safe integer');
  }
  if (event.previousEventId !== null && !validId(event.previousEventId)) {
    throw new TypeError('previousEventId must be null or a non-empty string');
  }
  if (!OPERATIONS.has(event.operation)) throw new TypeError('Unsupported event operation');

  const before = event.before;
  const after = event.after;
  if (event.operation === 'create' && (before !== null || !isObject(after))) {
    throw new TypeError('create requires before=null and an object after snapshot');
  }
  if (event.operation === 'update' && (!isObject(before) || !isObject(after))) {
    throw new TypeError('update requires object before and after snapshots');
  }
  if (event.operation === 'delete' && (!isObject(before) || after !== null)) {
    throw new TypeError('delete requires an object before snapshot and after=null');
  }
  if (event.operation === 'restore' &&
      (before !== null || !isObject(after) || !validId(event.restoreOfEventId))) {
    throw new TypeError('restore requires before=null, an object after snapshot, and restoreOfEventId');
  }
  if (event.operation !== 'restore' && event.restoreOfEventId !== undefined) {
    throw new TypeError('restoreOfEventId is only valid for restore events');
  }
  for (const snapshot of [before, after]) {
    if (snapshot !== null && snapshot.syncId !== event.entitySyncId) {
      throw new TypeError('Snapshot syncId must match entitySyncId');
    }
  }
  return true;
}

function normalizeCheckpoints(checkpoints = []) {
  if (!Array.isArray(checkpoints)) throw new TypeError('deviceCheckpoints must be an array');
  const result = new Map();
  for (const checkpoint of checkpoints) {
    if (!isObject(checkpoint) || !validId(checkpoint.deviceId) ||
        !Number.isSafeInteger(checkpoint.sequence) || checkpoint.sequence < 0 ||
        (checkpoint.lastEventId !== null && !validId(checkpoint.lastEventId))) {
      throw new TypeError('Invalid device checkpoint');
    }
    if ((checkpoint.sequence === 0) !== (checkpoint.lastEventId === null)) {
      throw new TypeError('Checkpoint sequence 0 must have lastEventId=null; positive checkpoints require an event ID');
    }
    if (result.has(checkpoint.deviceId)) throw new TypeError('Duplicate device checkpoint');
    result.set(checkpoint.deviceId, {
      deviceId: checkpoint.deviceId,
      sequence: checkpoint.sequence,
      lastEventId: checkpoint.lastEventId
    });
  }
  return result;
}

/**
 * Validate a journal segment relative to trusted per-device checkpoints.
 * A segment may start at any sequence only when its checkpoint anchors it.
 * Without a checkpoint, the expected first event is sequence 1 / previous=null.
 */
export function validateEventJournal(events, checkpoints = []) {
  if (!Array.isArray(events)) throw new TypeError('Journal must be an array');
  const checkpointMap = normalizeCheckpoints(checkpoints);
  const eventIds = new Map();
  const deviceEvents = new Map();

  for (const event of events) {
    validateSyncEvent(event);
    const encoded = canonical(event);
    if (eventIds.has(event.eventId)) {
      if (eventIds.get(event.eventId) !== encoded) {
        throw new TypeError('eventId reused with different event content: ' + event.eventId);
      }
      continue;
    }
    eventIds.set(event.eventId, encoded);
    const list = deviceEvents.get(event.deviceId) || [];
    list.push(event);
    deviceEvents.set(event.deviceId, list);
  }

  for (const [deviceId, list] of deviceEvents) {
    const checkpoint = checkpointMap.get(deviceId) || {
      sequence: 0,
      lastEventId: null
    };
    list.sort((a, b) => a.sequence - b.sequence);
    let expectedSequence = checkpoint.sequence + 1;
    let expectedPrevious = checkpoint.lastEventId;

    for (const event of list) {
      // Events covered by a checkpoint are not replayed. They are accepted only
      // as a whole prefix ending at the checkpoint boundary, never mixed into
      // the post-checkpoint segment.
      if (event.sequence <= checkpoint.sequence) {
        throw new TypeError('Journal contains event at or before checkpoint for device ' + deviceId);
      }
      if (event.sequence !== expectedSequence) {
        throw new TypeError('Event sequence gap for device ' + deviceId);
      }
      if (event.previousEventId !== expectedPrevious) {
        throw new TypeError('Broken event chain for device ' + deviceId);
      }
      expectedSequence += 1;
      expectedPrevious = event.eventId;
    }
  }
  return true;
}

function validateSnapshot(snapshot) {
  if (!isObject(snapshot)) throw new TypeError('Snapshot must be an object');
  assertJsonData(snapshot, 'Snapshot');
  if (!Array.isArray(snapshot.entities) ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
    throw new TypeError('Snapshot must contain revision and entities[]');
  }
  const entityIds = new Set();
  for (const entity of snapshot.entities) {
    if (!isObject(entity) || !validId(entity.syncId)) {
      throw new TypeError('Snapshot entities require stable syncId values');
    }
    if (entityIds.has(entity.syncId)) throw new TypeError('Snapshot contains duplicate entity syncId');
    entityIds.add(entity.syncId);
  }
  const tombstones = snapshot.tombstones === undefined ? [] : snapshot.tombstones;
  if (!Array.isArray(tombstones)) throw new TypeError('Snapshot tombstones must be an array');
  const tombstoneIds = new Set();
  for (const item of tombstones) {
    if (!isObject(item) || !validId(item.syncId) || !validId(item.deletedByEventId) ||
        !Number.isSafeInteger(item.commitRevision) || item.commitRevision < 1 ||
        item.commitRevision > snapshot.revision) {
      throw new TypeError('Invalid snapshot tombstone');
    }
    if (tombstoneIds.has(item.syncId) || entityIds.has(item.syncId)) {
      throw new TypeError('Duplicate or active entity tombstone');
    }
    tombstoneIds.add(item.syncId);
  }
  if (snapshot.appliedEventIds !== undefined &&
      (!Array.isArray(snapshot.appliedEventIds) ||
       snapshot.appliedEventIds.some(id => !validId(id)) ||
       new Set(snapshot.appliedEventIds).size !== snapshot.appliedEventIds.length)) {
    throw new TypeError('Invalid appliedEventIds');
  }
  if (snapshot.appliedEventDigests !== undefined) {
    if (!isObject(snapshot.appliedEventDigests)) {
      throw new TypeError('Invalid appliedEventDigests');
    }
    const appliedIds = new Set(snapshot.appliedEventIds || []);
    for (const [eventId, digest] of Object.entries(snapshot.appliedEventDigests)) {
      if (!validId(eventId) || !appliedIds.has(eventId) ||
          typeof digest !== 'string' || digest.length === 0) {
        throw new TypeError('Invalid applied event digest');
      }
    }
  }
  const checkpoints = snapshot.deviceCheckpoints === undefined ? [] : snapshot.deviceCheckpoints;
  return normalizeCheckpoints(checkpoints);
}

/**
 * Replay a post-checkpoint journal segment over a committed snapshot.
 * Identical duplicate delivery is idempotent. Stale preconditions are conflicts.
 */
export function replaySyncEvents(snapshot, events) {
  const checkpointMap = validateSnapshot(snapshot);
  validateEventJournal(events, [...checkpointMap.values()]);

  const entities = new Map(snapshot.entities.map(entity => [entity.syncId, clone(entity)]));
  const appliedEventIds = new Set(snapshot.appliedEventIds || []);
  const appliedEventDigests = Object.assign(Object.create(null), snapshot.appliedEventDigests || {});
  const initialAppliedEventIds = new Set(appliedEventIds);
  const conflicts = [];
  const tombstones = new Map((snapshot.tombstones || []).map(item => [item.syncId, clone(item)]));
  const ordered = [...new Map(events.map(event => [event.eventId, event])).values()].sort((a, b) =>
    a.deviceId.localeCompare(b.deviceId) ||
    a.sequence - b.sequence
  );
  const blockedDevices = new Set();
  const nextCheckpoints = new Map([...checkpointMap].map(([id, cp]) => [id, { ...cp }]));

  for (const event of ordered) {
    if (appliedEventIds.has(event.eventId)) {
      const retainedDigest = appliedEventDigests[event.eventId];
      if (typeof retainedDigest !== 'string') {
        throw new TypeError('Applied event has no retained digest; refusing unverifiable replay: ' + event.eventId);
      }
      if (retainedDigest !== canonical(event)) {
        throw new TypeError('Applied event ID reused with different content: ' + event.eventId);
      }
      continue;
    }
    if (blockedDevices.has(event.deviceId)) continue;
    if (event.baseRevision > snapshot.revision) {
      conflicts.push({ eventId: event.eventId, reason: 'future_base_revision', entitySyncId: event.entitySyncId });
      blockedDevices.add(event.deviceId);
      continue;
    }

    const current = entities.has(event.entitySyncId) ? entities.get(event.entitySyncId) : null;
    const existingTombstone = tombstones.get(event.entitySyncId);
    if (existingTombstone && event.operation !== 'restore' && event.operation !== 'create') {
      conflicts.push({
        eventId: event.eventId,
        reason: 'entity_tombstoned',
        entitySyncId: event.entitySyncId,
        tombstone: clone(existingTombstone)
      });
      blockedDevices.add(event.deviceId);
      continue;
    }
    if (event.operation === 'restore' &&
        (!existingTombstone || existingTombstone.deletedByEventId !== event.restoreOfEventId)) {
      conflicts.push({
        eventId: event.eventId,
        reason: existingTombstone ? 'restore_reference_mismatch' : 'restore_without_tombstone',
        entitySyncId: event.entitySyncId,
        tombstone: existingTombstone ? clone(existingTombstone) : null
      });
      blockedDevices.add(event.deviceId);
      continue;
    }
    if (canonical(current) !== canonical(event.before)) {
      conflicts.push({
        eventId: event.eventId,
        reason: current === null ? 'entity_missing' : 'stale_before_state',
        entitySyncId: event.entitySyncId,
        expected: clone(event.before),
        current: clone(current)
      });
      blockedDevices.add(event.deviceId);
      continue;
    }
    if (event.operation === 'create' && existingTombstone) {
      conflicts.push({ eventId: event.eventId, reason: 'resurrection_requires_new_sync_id', entitySyncId: event.entitySyncId });
      blockedDevices.add(event.deviceId);
      continue;
    }

    if (event.operation === 'delete') {
      entities.delete(event.entitySyncId);
      tombstones.set(event.entitySyncId, {
        syncId: event.entitySyncId,
        deletedByEventId: event.eventId,
        commitRevision: snapshot.revision + 1
      });
    } else if (event.operation === 'restore') {
      entities.set(event.entitySyncId, clone(event.after));
      tombstones.delete(event.entitySyncId);
    } else {
      entities.set(event.entitySyncId, clone(event.after));
    }
    appliedEventIds.add(event.eventId);
    appliedEventDigests[event.eventId] = canonical(event);
  }

  // Advance only through a contiguous prefix of successfully applied events.
  // A conflict must remain pending; later events cannot checkpoint past it.
  const eventsByDevice = new Map();
  for (const event of events) {
    const list = eventsByDevice.get(event.deviceId) || [];
    if (!list.some(item => item.eventId === event.eventId)) list.push(event);
    eventsByDevice.set(event.deviceId, list);
  }
  for (const [deviceId, list] of eventsByDevice) {
    const checkpoint = nextCheckpoints.get(deviceId) || {
      deviceId,
      sequence: 0,
      lastEventId: null
    };
    list.sort((a, b) => a.sequence - b.sequence);
    for (const event of list) {
      if (event.sequence <= checkpoint.sequence) continue;
      if (event.sequence !== checkpoint.sequence + 1 || !appliedEventIds.has(event.eventId)) break;
      checkpoint.sequence = event.sequence;
      checkpoint.lastEventId = event.eventId;
    }
    nextCheckpoints.set(deviceId, checkpoint);
  }

  return {
    snapshot: {
      // This is a proposed next snapshot revision, not a persisted commit.
      revision: [...appliedEventIds].some(id => !initialAppliedEventIds.has(id))
        ? snapshot.revision + 1
        : snapshot.revision,
      entities: [...entities.values()].sort((a, b) => a.syncId.localeCompare(b.syncId)),
      tombstones: [...tombstones.values()].sort((a, b) => a.syncId.localeCompare(b.syncId)),
      appliedEventIds: [...appliedEventIds].sort(),
      appliedEventDigests,
      deviceCheckpoints: [...nextCheckpoints.values()].sort((a, b) => a.deviceId.localeCompare(b.deviceId))
    },
    conflicts
  };
}
