import test from 'node:test';
import assert from 'node:assert/strict';
import { reduceCounterEvents, validateCounterEvent } from '../../src/sync/counter-events.mjs';

const base = { counterId: 'custom-zikr-1', epochId: 'epoch-1', value: 10 };
const increment = (overrides = {}) => ({
  schemaVersion: 1,
  operationId: 'inc-A-1',
  counterId: base.counterId,
  deviceId: 'device-A',
  sequence: 1,
  type: 'increment',
  epochId: 'epoch-1',
  amount: 1,
  observedResetId: null,
  ...overrides
});
const reset = (overrides = {}) => ({
  schemaVersion: 1,
  operationId: 'reset-A-2',
  counterId: base.counterId,
  deviceId: 'device-A',
  sequence: 2,
  type: 'reset',
  epochId: 'epoch-2',
  parentEpochId: 'epoch-1',
  value: 0,
  causalContext: { 'device-A': 1, 'device-B': 0 },
  ...overrides
});

test('independent increments are each applied once', () => {
  const result = reduceCounterEvents(base, [
    increment(),
    increment({
      operationId: 'inc-B-1',
      deviceId: 'device-B',
      sequence: 1,
      amount: 3
    })
  ]);
  assert.deepEqual(result.state, { counterId: base.counterId, epochId: 'epoch-1', value: 14 });
  assert.equal(result.conflicts.length, 0);
});

test('duplicate delivery of the same operation is idempotent', () => {
  const op = increment();
  const result = reduceCounterEvents(base, [op, structuredClone(op)]);
  assert.equal(result.state.value, 11);
  assert.deepEqual(result.appliedOperationIds, ['inc-A-1']);
});

test('reusing an operation ID with different content is rejected', () => {
  assert.throws(() => reduceCounterEvents(base, [
    increment(),
    increment({ amount: 2 })
  ]), /operationId reused/);
});

test('reusing a device sequence with different operations is rejected', () => {
  assert.throws(() => reduceCounterEvents(base, [
    increment(),
    increment({ operationId: 'other-op', amount: 2 })
  ]), /Device sequence reused/);
});

test('increment observed by reset is not double-counted', () => {
  const result = reduceCounterEvents(base, [
    increment(),
    reset()
  ]);
  assert.deepEqual(result.state, { counterId: base.counterId, epochId: 'epoch-2', value: 0 });
  assert.deepEqual(result.appliedOperationIds.sort(), ['inc-A-1', 'reset-A-2']);
});

test('increment concurrent with reset is a conflict', () => {
  const result = reduceCounterEvents(base, [
    reset(),
    increment({
      operationId: 'inc-B-1',
      deviceId: 'device-B',
      sequence: 1,
      amount: 5
    })
  ]);
  assert.equal(result.state, null);
  assert.equal(result.conflicts[0].reason, 'increment_concurrent_with_reset');
});

test('increment causally after reset applies to the new epoch', () => {
  const result = reduceCounterEvents(base, [
    reset(),
    increment({
      operationId: 'inc-A-3',
      sequence: 3,
      epochId: 'epoch-2',
      amount: 4,
      observedResetId: 'reset-A-2'
    })
  ]);
  assert.deepEqual(result.state, { counterId: base.counterId, epochId: 'epoch-2', value: 4 });
});

test('increment in a new epoch that does not identify the reset conflicts', () => {
  const result = reduceCounterEvents(base, [
    reset(),
    increment({
      operationId: 'inc-B-1',
      deviceId: 'device-B',
      sequence: 1,
      epochId: 'epoch-2',
      observedResetId: null
    })
  ]);
  assert.equal(result.state, null);
  assert.equal(result.conflicts[0].reason, 'increment_does_not_observe_active_reset');
});

test('two concurrent resets from the same parent epoch conflict', () => {
  const result = reduceCounterEvents(base, [
    reset(),
    reset({
      operationId: 'reset-B-1',
      deviceId: 'device-B',
      sequence: 1,
      epochId: 'epoch-B',
      value: 7,
      causalContext: { 'device-A': 0, 'device-B': 0 }
    })
  ]);
  assert.equal(result.state, null);
  assert.equal(result.conflicts[0].reason, 'concurrent_resets');
});

test('invalid negative increment and reset values are rejected', () => {
  assert.throws(() => validateCounterEvent(increment({ amount: -1 })), /positive safe integer/);
  assert.throws(() => validateCounterEvent(reset({ value: -1 })), /non-negative value/);
});

test('counter reducer rejects safe-integer overflow instead of losing precision', () => {
  assert.throws(() => reduceCounterEvents(
    { ...base, value: Number.MAX_SAFE_INTEGER },
    [increment()]
  ), /maximum safe integer/);
});

test('counter reducer does not mutate base or events', () => {
  const events = [increment(), reset()];
  const beforeBase = structuredClone(base);
  const beforeEvents = structuredClone(events);
  reduceCounterEvents(base, events);
  assert.deepEqual(base, beforeBase);
  assert.deepEqual(events, beforeEvents);
});

test('events for another counter are rejected', () => {
  assert.throws(() => reduceCounterEvents(base, [
    increment({ counterId: 'other-counter' })
  ]), /another counter/);
});


test('increment for an unknown epoch is never silently ignored', () => {
  const result = reduceCounterEvents(base, [
    increment({ epochId: 'unrelated-epoch' })
  ]);
  assert.equal(result.state, null);
  assert.equal(result.conflicts[0].reason, 'unresolved_counter_event');
});

test('reset cannot reuse its parent epoch as the new epoch', () => {
  assert.throws(() => validateCounterEvent(reset({
    epochId: 'epoch-1',
    parentEpochId: 'epoch-1'
  })), /parent epoch/);
});

test('a later reset must causally extend the active reset epoch', () => {
  const first = reset();
  const second = reset({
    operationId: 'reset-A-4',
    sequence: 4,
    epochId: 'epoch-3',
    parentEpochId: 'epoch-2',
    value: 2,
    causalContext: { 'device-A': 3, 'device-B': 0 }
  });
  const afterFirstReset = increment({
    operationId: 'inc-A-3',
    sequence: 3,
    epochId: 'epoch-2',
    amount: 2,
    observedResetId: 'reset-A-2'
  });
  const result = reduceCounterEvents(base, [second, afterFirstReset, first]);
  assert.deepEqual(result.state, { counterId: base.counterId, epochId: 'epoch-3', value: 2 });
});
