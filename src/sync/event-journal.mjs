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

const OPERATIONS = new Set(['create', 'update', 'delete']);

/**
 * Validate a single immutable event envelope.
 * before/after are full entity snapshots, not partial patches.
 */
export function validateSyncEvent(event) {
  if (!isObject(event)) throw new TypeError('Event must be an object');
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
  for (const snapshot of [before, after]) {
    if (snapshot !== null && snapshot.syncId !== event.entitySyncId) {
      throw new TypeError('Snapshot syncId must match entitySyncId');
    }
  }
  return true;
}

/**
 * Check per-device event ordering and immutable event-ID uniqueness.
 * Events from multiple devices may interleave; each device chain must remain
 * contiguous from sequence 1 in this first prototype.
 */
export function validateEventJournal(events) {
  if (!Array.isArray(events)) throw new TypeError('Journal must be an array');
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
    list.sort((a, b) => a.sequence - b.sequence);
    for (let i = 0; i < list.length; i++) {
      const expectedSequence = i + 1;
      if (list[i].sequence !== expectedSequence) {
        throw new TypeError('Event sequence gap for device ' + deviceId);
      }
      const expectedPrevious = i === 0 ? null : list[i - 1].eventId;
      if (list[i].previousEventId !== expectedPrevious) {
        throw new TypeError('Broken event chain for device ' + deviceId);
      }
    }
  }
  return true;
}

/**
 * Replay a journal over a snapshot. Repeated identical event delivery is
 * idempotent. A stale before-state is reported as a conflict; it is never
 * overwritten. Deletions are retained as tombstones in the returned state.
 */
export function replaySyncEvents(snapshot, events) {
  if (!isObject(snapshot) || !Array.isArray(snapshot.entities) ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
    throw new TypeError('Snapshot must contain revision and entities[]');
  }
  for (const entity of snapshot.entities) {
    if (!isObject(entity) || !validId(entity.syncId)) {
      throw new TypeError('Snapshot entities require stable syncId values');
    }
  }
  validateEventJournal(events);

  const entities = new Map(snapshot.entities.map(entity => [entity.syncId, clone(entity)]));
  const appliedEventIds = new Set(snapshot.appliedEventIds || []);
  const conflicts = [];
  const tombstones = new Map((snapshot.tombstones || []).map(item => [item.syncId, clone(item)]));
  const ordered = [...events].sort((a, b) =>
    a.baseRevision - b.baseRevision ||
    a.deviceId.localeCompare(b.deviceId) ||
    a.sequence - b.sequence
  );

  for (const event of ordered) {
    if (appliedEventIds.has(event.eventId)) continue;
    if (event.baseRevision > snapshot.revision) {
      conflicts.push({ eventId: event.eventId, reason: 'future_base_revision', entitySyncId: event.entitySyncId });
      continue;
    }

    const current = entities.has(event.entitySyncId) ? entities.get(event.entitySyncId) : null;
    if (canonical(current) !== canonical(event.before)) {
      conflicts.push({
        eventId: event.eventId,
        reason: current === null ? 'entity_missing' : 'stale_before_state',
        entitySyncId: event.entitySyncId,
        expected: clone(event.before),
        current: clone(current)
      });
      continue;
    }

    if (event.operation === 'delete') {
      entities.delete(event.entitySyncId);
      tombstones.set(event.entitySyncId, {
        syncId: event.entitySyncId,
        deletedByEventId: event.eventId,
        baseRevision: event.baseRevision
      });
    } else {
      entities.set(event.entitySyncId, clone(event.after));
      tombstones.delete(event.entitySyncId);
    }
    appliedEventIds.add(event.eventId);
  }

  return {
    snapshot: {
      revision: snapshot.revision,
      entities: [...entities.values()].sort((a, b) => a.syncId.localeCompare(b.syncId)),
      tombstones: [...tombstones.values()].sort((a, b) => a.syncId.localeCompare(b.syncId)),
      appliedEventIds: [...appliedEventIds].sort()
    },
    conflicts
  };
}
