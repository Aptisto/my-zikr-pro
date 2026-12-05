import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeObject,
  mergeScalarMap,
  mergeEntityArray,
  mergePersonalSnapshots
} from '../../src/sync/three-way-merge.mjs';

test('independent object field changes merge', () => {
  const result = mergeObject({ theme: 'light', sound: true }, { theme: 'dark', sound: true }, { theme: 'light', sound: false });
  assert.deepEqual(result.merged, { theme: 'dark', sound: false });
  assert.equal(result.conflicts.length, 0);
});

test('same field changed differently is a conflict, not last-write-wins', () => {
  const result = mergeObject({ theme: 'light' }, { theme: 'dark' }, { theme: 'system' });
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.merged.theme, 'light');
});

test('independent date counters merge; no addition is performed', () => {
  const result = mergeScalarMap({ '2026-12-05': 10 }, { '2026-12-05': 12 }, { '2026-12-05': 10, '2026-12-06': 4 });
  assert.deepEqual(result.merged, { '2026-12-05': 12, '2026-12-06': 4 });
  const concurrent = mergeScalarMap({ day: 10 }, { day: 12 }, { day: 13 });
  assert.equal(concurrent.conflicts.length, 1);
  assert.equal(concurrent.merged.day, 10);
});

test('entity records merge independent fields and per-day counts', () => {
  const base = [{ syncId: 'a', name: 'A', target: 33, counts: { day1: 3 } }];
  const local = [{ syncId: 'a', name: 'A local', target: 33, counts: { day1: 4 } }];
  const remote = [{ syncId: 'a', name: 'A', target: 99, counts: { day1: 3, day2: 2 } }];
  const result = mergeEntityArray(base, local, remote);
  assert.deepEqual(result.merged, [{ syncId: 'a', name: 'A local', target: 99, counts: { day1: 4, day2: 2 } }]);
  assert.equal(result.conflicts.length, 0);
});

test('delete versus edit is surfaced as a conflict', () => {
  const base = [{ syncId: 'a', name: 'A', counts: {} }];
  const result = mergeEntityArray(base, [], [{ syncId: 'a', name: 'A edited', counts: {} }]);
  assert.equal(result.conflicts[0].reason, 'delete_vs_update');
  assert.deepEqual(result.merged, []);
});

test('new records with same stable identity but different content conflict', () => {
  const result = mergeEntityArray([], [{ syncId: 'same', name: 'local', counts: {} }], [{ syncId: 'same', name: 'remote', counts: {} }]);
  assert.equal(result.conflicts[0].reason, 'identity_collision');
});

test('legacy records without syncId are rejected instead of guessed', () => {
  assert.throws(() => mergeEntityArray([], [{ id: 1 }], []), /stable syncId/);
});

test('duplicate stable IDs are rejected and task records do not gain count fields', () => {
  assert.throws(() => mergeEntityArray([], [{ syncId: 'x' }, { syncId: 'x' }], []), /duplicate syncId/);
  const result = mergeEntityArray([{ syncId: 'task-1', title: 'A' }], [{ syncId: 'task-1', title: 'B' }], [{ syncId: 'task-1', title: 'A' }], 'tasks');
  assert.deepEqual(result.merged, [{ syncId: 'task-1', title: 'B' }]);
});

test('snapshot merge keeps conflict list and does not mutate inputs', () => {
  const base = { schemaVersion: 1, db: { items: [], tasks: [], adhkarCounts: {}, theme: 'light', history: {} } };
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.db.theme = 'dark';
  remote.db.history = { day1: 4 };
  const before = JSON.stringify(base);
  const result = mergePersonalSnapshots(base, local, remote);
  assert.equal(result.payload.db.theme, 'dark');
  assert.deepEqual(result.payload.db.history, { day1: 4 });
  assert.equal(result.conflicts.length, 0);
  assert.equal(JSON.stringify(base), before);
});

test('snapshot merge rejects explicit null collection containers', () => {
  const valid = {
    schemaVersion: 1,
    db: { items: [], tasks: [], adhkarCounts: {}, history: {} }
  };
  for (const [field, invalid] of [
    ['items', null],
    ['tasks', null],
    ['adhkarCounts', null],
    ['history', null]
  ]) {
    const local = structuredClone(valid);
    local.db[field] = invalid;
    assert.throws(
      () => mergePersonalSnapshots(valid, local, valid),
      new RegExp('db\\.' + field)
    );
  }
});

test('simultaneous counter reset and increment conflict', () => {
  const result = mergeScalarMap({ day: 20 }, { day: 0 }, { day: 21 });
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].path, 'map.day');
});

test('malformed counter maps are explicit conflicts instead of being silently treated as empty', () => {
  const base = [{ syncId: 'a', name: 'A', counts: { day1: 4 } }];
  const local = [{ syncId: 'a', name: 'A', counts: null }];
  const remote = [{ syncId: 'a', name: 'A', counts: { day1: 5 } }];
  const result = mergeEntityArray(base, local, remote);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].reason, 'invalid_counts_map');
  assert.equal(result.conflicts[0].path, 'items[a].counts');
});

test('object merge preserves prototype-sensitive keys as ordinary own data', () => {
  const base = JSON.parse('{"__proto__":"base","constructor":"base"}');
  const local = JSON.parse('{"__proto__":"local","constructor":"base"}');
  const remote = JSON.parse('{"__proto__":"base","constructor":"remote"}');
  const result = mergeObject(base, local, remote);

  assert.equal(Object.getPrototypeOf(result.merged), Object.prototype);
  assert.equal(Object.hasOwn(result.merged, '__proto__'), true);
  assert.equal(result.merged.__proto__, 'local');
  assert.equal(result.merged.constructor, 'remote');
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.merged)),
    JSON.parse('{"__proto__":"local","constructor":"remote"}')
  );
});

test('nested counter maps preserve prototype-sensitive date and counter keys', () => {
  const base = {
    ['__proto__']: { ['constructor']: 1, ['toString']: 2 }
  };
  const local = {
    ['__proto__']: { ['constructor']: 3, ['toString']: 2 }
  };
  const remote = {
    ['__proto__']: { ['constructor']: 1, ['toString']: 4 }
  };
  const result = mergePersonalSnapshots(
    { schemaVersion: 1, db: { items: [], tasks: [], history: {}, adhkarCounts: base } },
    { schemaVersion: 1, db: { items: [], tasks: [], history: {}, adhkarCounts: local } },
    { schemaVersion: 1, db: { items: [], tasks: [], history: {}, adhkarCounts: remote } }
  );
  assert.equal(result.conflicts.length, 0);
  assert.equal(Object.hasOwn(result.payload.db.adhkarCounts, '__proto__'), true);
  assert.equal(result.payload.db.adhkarCounts.__proto__.constructor, 3);
  assert.equal(result.payload.db.adhkarCounts.__proto__.toString, 4);
});
