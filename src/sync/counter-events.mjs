/**
 * Experimental counter event reducer.
 *
 * Pure in-memory logic only. No IDs, timestamps, storage, network, or production
 * counter writes are created here. Concurrent reset/increment is a conflict.
 */

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + stable(value[key])
  ).join(',') + '}';
  return JSON.stringify(value);
}

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validVector(vector) {
  if (!isObject(vector)) return false;
  return Object.entries(vector).every(([deviceId, sequence]) =>
    validId(deviceId) && Number.isSafeInteger(sequence) && sequence >= 0
  );
}

export function validateCounterEvent(event) {
  if (!isObject(event) || event.schemaVersion !== 1 ||
      !validId(event.operationId) || !validId(event.counterId) ||
      !validId(event.deviceId) || !validId(event.epochId) ||
      !Number.isSafeInteger(event.sequence) || event.sequence < 1) {
    throw new TypeError('Invalid counter event identity or sequence');
  }
  if (event.type === 'increment') {
    if (!Number.isSafeInteger(event.amount) || event.amount <= 0) {
      throw new TypeError('Increment amount must be a positive safe integer');
    }
    if (event.observedResetId !== null && !validId(event.observedResetId)) {
      throw new TypeError('observedResetId must be null or a non-empty string');
    }
  } else if (event.type === 'reset') {
    if (!Number.isSafeInteger(event.value) || event.value < 0 ||
        !validId(event.parentEpochId) || event.parentEpochId === event.epochId ||
        !validVector(event.causalContext)) {
      throw new TypeError('Reset requires a non-negative value, parent epoch and causal context');
    }
  } else {
    throw new TypeError('Unsupported counter event type');
  }
  return true;
}

/**
 * Reduce a batch of counter events against a trusted base epoch.
 *
 * Increments already observed by a reset are represented in reset.value and are
 * not added again. Increments authored after observing that reset apply to its
 * new epoch. An old-epoch increment not covered by the reset context is concurrent
 * and blocks the result. Concurrent reset branches also block the result.
 */
export function reduceCounterEvents(base, events) {
  if (!isObject(base) || !validId(base.counterId) || !validId(base.epochId) ||
      !Number.isSafeInteger(base.value) || base.value < 0) {
    throw new TypeError('Invalid counter base state');
  }
  if (!Array.isArray(events)) throw new TypeError('Counter events must be an array');

  const byId = new Map();
  const deviceSequences = new Map();
  for (const event of events) {
    validateCounterEvent(event);
    if (event.counterId !== base.counterId) throw new TypeError('Counter event belongs to another counter');
    const encoded = stable(event);
    if (byId.has(event.operationId)) {
      if (byId.get(event.operationId).encoded !== encoded) {
        throw new TypeError('operationId reused with different content');
      }
      continue;
    }
    byId.set(event.operationId, { event, encoded });
    const key = event.deviceId + ':' + event.sequence;
    if (deviceSequences.has(key) && deviceSequences.get(key) !== encoded) {
      throw new TypeError('Device sequence reused with different counter event');
    }
    deviceSequences.set(key, encoded);
  }

  const unique = [...byId.values()].map(item => item.event);
  const conflicts = [];
  const appliedOperationIds = [];
  let epochId = base.epochId;
  let value = base.value;
  let activeResetId = null;
  const pending = new Set(unique);

  // Apply one causally-linked reset at a time. More than one child reset of the
  // active epoch is a concurrent fork, not an arbitrary winner.
  while (true) {
    const children = unique.filter(event =>
      event.type === 'reset' && event.parentEpochId === epochId
    );
    if (children.length > 1) {
      conflicts.push({
        reason: 'concurrent_resets',
        counterId: base.counterId,
        epochId,
        operationIds: children.map(event => event.operationId).sort()
      });
      break;
    }
    if (children.length === 0) break;

    const reset = children[0];
    const oldEpochIncrements = unique.filter(event =>
      event.type === 'increment' && event.epochId === epochId
    );
    const concurrent = oldEpochIncrements.filter(event =>
      event.sequence > (reset.causalContext[event.deviceId] || 0)
    );
    if (concurrent.length) {
      conflicts.push({
        reason: 'increment_concurrent_with_reset',
        counterId: base.counterId,
        resetOperationId: reset.operationId,
        incrementOperationIds: concurrent.map(event => event.operationId).sort()
      });
      break;
    }

    // The reset value already includes every old-epoch increment in its
    // causal context. Do not replay those increments on top of reset.value.
    for (const event of oldEpochIncrements) {
      if (event.sequence <= (reset.causalContext[event.deviceId] || 0)) {
        appliedOperationIds.push(event.operationId);
        pending.delete(event);
      }
    }
    value = reset.value;
    epochId = reset.epochId;
    activeResetId = reset.operationId;
    appliedOperationIds.push(reset.operationId);
    pending.delete(reset);
  }

  if (conflicts.length === 0) {
    const increments = unique.filter(event =>
      event.type === 'increment' && event.epochId === epochId
    );
    for (const event of increments) {
      if (event.observedResetId !== activeResetId) {
        conflicts.push({
          reason: activeResetId ? 'increment_does_not_observe_active_reset' : 'unknown_counter_epoch',
          counterId: base.counterId,
          operationId: event.operationId,
          epochId: event.epochId
        });
        continue;
      }
      if (value > Number.MAX_SAFE_INTEGER - event.amount) {
        throw new RangeError('Counter value exceeds the maximum safe integer');
      }
      value += event.amount;
      appliedOperationIds.push(event.operationId);
      pending.delete(event);
    }
  }

  for (const event of pending) {
    const alreadyReported = conflicts.some(item =>
      item.operationId === event.operationId ||
      item.resetOperationId === event.operationId ||
      (item.operationIds || []).includes(event.operationId) ||
      (item.incrementOperationIds || []).includes(event.operationId)
    );
    if (!alreadyReported) {
      conflicts.push({
        reason: 'unresolved_counter_event',
        counterId: base.counterId,
        operationId: event.operationId
      });
    }
  }

  return {
    state: conflicts.length ? null : {
      counterId: base.counterId,
      epochId,
      value
    },
    appliedOperationIds: conflicts.length ? [] : appliedOperationIds.sort(),
    conflicts
  };
}
