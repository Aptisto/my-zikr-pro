import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePersonalSnapshots } from '../../src/sync/three-way-merge.mjs';

const base = {
  schemaVersion: 1,
  db: {
    items: [
      { syncId: 'zikr-a', id: 1, name: 'Morning', target: 33, counts: { '2026-12-04': 4 } },
      { syncId: 'zikr-b', id: 2, name: 'Evening', target: 99, counts: {} }
    ],
    tasks: [{ syncId: 'task-a', id: 1, title: 'Read', done: false }],
    adhkarCounts: { '2026-12-04': { 'subhanallah': 5, 'alhamdulillah': 0 } },
    history: { '2026-12-04': 9 },
    nextId: 3
  }
};

function snapshot(dbChanges = {}) {
  return { schemaVersion: 1, db: { ...structuredClone(base.db), ...structuredClone(dbChanges) } };
}

test('two offline devices with independent changes converge after exchange', () => {
  const deviceA = snapshot({
    items: [
      { ...base.db.items[0], target: 50 },
      base.db.items[1],
      { syncId: 'device-A:new-1', id: 3, name: 'A offline addition', target: 10, counts: {} }
    ]
  });
  const deviceB = snapshot({
    items: [
      base.db.items[0],
      { ...base.db.items[1], name: 'Evening updated' },
      { syncId: 'device-B:new-1', id: 3, name: 'B offline addition', target: 20, counts: {} }
    ]
  });

  const first = mergePersonalSnapshots(base, deviceA, deviceB);
  assert.equal(first.conflicts.length, 0);
  assert.deepEqual(first.payload.db.items.map(item => item.syncId).sort(),
    ['device-A:new-1', 'device-B:new-1', 'zikr-a', 'zikr-b']);
  assert.equal(first.payload.db.items.find(item => item.syncId === 'zikr-a').target, 50);
  assert.equal(first.payload.db.items.find(item => item.syncId === 'zikr-b').name, 'Evening updated');

  // Once both devices adopt the exact merged snapshot, a second exchange is stable.
  const second = mergePersonalSnapshots(base, first.payload, first.payload);
  assert.equal(second.conflicts.length, 0);
  assert.deepEqual(second.payload, first.payload);
});

test('independent edits to separate fields of one record merge', () => {
  const local = snapshot({ items: [{ ...base.db.items[0], target: 50 }, base.db.items[1]] });
  const remote = snapshot({ items: [{ ...base.db.items[0], name: 'Morning updated' }, base.db.items[1]] });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.equal(result.conflicts.length, 0);
  assert.deepEqual(
    (({ name, target }) => ({ name, target }))(result.payload.db.items[0]),
    { name: 'Morning updated', target: 50 }
  );
});

test('same-field concurrent edits are explicit conflicts', () => {
  const local = snapshot({ items: [{ ...base.db.items[0], target: 50 }, base.db.items[1]] });
  const remote = snapshot({ items: [{ ...base.db.items[0], target: 70 }, base.db.items[1]] });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.ok(result.conflicts.some(item => item.path === 'db.items[zikr-a].target'));
});

test('delete on one device versus edit on another is a conflict', () => {
  const local = snapshot({ items: [base.db.items[1]] });
  const remote = snapshot({ items: [{ ...base.db.items[0], name: 'Edited remotely' }, base.db.items[1]] });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.ok(result.conflicts.some(item =>
    item.path === 'db.items[zikr-a]' && item.reason === 'delete_vs_update'
  ));
});

test('two new records with distinct device-scoped IDs survive numeric ID collision', () => {
  const local = snapshot({ items: [...base.db.items, {
    syncId: 'device-A:42', id: 42, name: 'Local offline', target: 5, counts: {}
  }] });
  const remote = snapshot({ items: [...base.db.items, {
    syncId: 'device-B:42', id: 42, name: 'Remote offline', target: 6, counts: {}
  }] });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.payload.db.items.filter(item => item.id === 42).length, 2);
});

test('same new stable ID created differently on both devices is not silently merged', () => {
  const local = snapshot({ items: [...base.db.items, {
    syncId: 'collision-id', id: 3, name: 'Local', target: 5, counts: {}
  }] });
  const remote = snapshot({ items: [...base.db.items, {
    syncId: 'collision-id', id: 3, name: 'Remote', target: 6, counts: {}
  }] });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.ok(result.conflicts.some(item =>
    item.path === 'db.items[collision-id]' && item.reason === 'identity_collision'
  ));
});

test('independent counter changes merge, but competing reset and increment conflict', () => {
  const local = snapshot({ adhkarCounts: {
    '2026-12-04': { subhanallah: 8, alhamdulillah: 5 }
  } });
  const remote = snapshot({ adhkarCounts: {
    '2026-12-04': { subhanallah: 5, alhamdulillah: 7 }
  } });
  const independent = mergePersonalSnapshots(base, local, remote);
  assert.equal(independent.conflicts.length, 0);
  assert.deepEqual(independent.payload.db.adhkarCounts['2026-12-04'],
    { subhanallah: 8, alhamdulillah: 7 });

  const reset = snapshot({ adhkarCounts: { '2026-12-04': { subhanallah: 0 } } });
  const increment = snapshot({ adhkarCounts: { '2026-12-04': { subhanallah: 8 } } });
  const competing = mergePersonalSnapshots(base, reset, increment);
  assert.ok(competing.conflicts.some(item => item.path.includes('subhanallah')));
});

test('history derived totals are not added when both devices update them', () => {
  const local = snapshot({ history: { '2026-12-04': 12 } });
  const remote = snapshot({ history: { '2026-12-04': 14 } });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.ok(result.conflicts.some(item => item.path === 'db.history.2026-12-04'));
  assert.notEqual(result.payload.db.history['2026-12-04'], 26);
});

test('task deletion versus completion edit is surfaced', () => {
  const local = snapshot({ tasks: [] });
  const remote = snapshot({ tasks: [{ ...base.db.tasks[0], done: true }] });
  const result = mergePersonalSnapshots(base, local, remote);
  assert.ok(result.conflicts.some(item =>
    item.path === 'db.tasks[task-a]' && item.reason === 'delete_vs_update'
  ));
});
