import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLegacySyncManifest,
  legacyRecordFingerprint,
  planLegacySyncIdMigration
} from '../../src/sync/legacy-id-migration.mjs';

const baseline = [
  { id: 1, name: 'Morning zikr', target: 33, counts: { '2026-12-04': 7 } },
  { id: 2, name: 'Evening zikr', target: 99, counts: {} }
];

function manifestFor(records = baseline) {
  return createLegacySyncManifest(records, (_record, index) => 'cloud-baseline-' + (index + 1));
}

test('same shared baseline record maps to the same stable ID on two devices', () => {
  const manifest = manifestFor();
  const deviceA = planLegacySyncIdMigration(structuredClone(baseline), manifest);
  const deviceB = planLegacySyncIdMigration(structuredClone(baseline), manifest);
  assert.equal(deviceA.canApply, true);
  assert.equal(deviceB.canApply, true);
  assert.deepEqual(deviceA.migrated, deviceB.migrated);
  assert.equal(deviceA.migrated[0].syncId, 'cloud-baseline-1');
});

test('numeric ID collision with different content is not mistaken for shared identity', () => {
  const manifest = manifestFor();
  const deviceRecords = [
    baseline[0],
    { id: 2, name: 'Offline-only zikr', target: 50, counts: {} }
  ];
  const result = planLegacySyncIdMigration(deviceRecords, manifest);
  assert.equal(result.migrated.length, 1);
  assert.equal(result.unresolved.length, 1);
  assert.equal(result.unresolved[0].reason, 'no_baseline_match');
  assert.equal(result.canApply, false);
});

test('edited legacy record is unresolved rather than assigned a guessed identity', () => {
  const edited = [{ ...baseline[0], name: 'Edited before migration' }];
  const result = planLegacySyncIdMigration(edited, manifestFor());
  assert.equal(result.unresolved[0].reason, 'no_baseline_match');
  assert.equal(result.migrated.length, 0);
});

test('duplicate identical records in the authoritative baseline are ambiguous', () => {
  const duplicateBaseline = [baseline[0], { ...baseline[0] }];
  const manifest = manifestFor(duplicateBaseline);
  const result = planLegacySyncIdMigration([baseline[0]], manifest);
  assert.equal(result.unresolved[0].reason, 'ambiguous_baseline_identity');
  assert.equal(result.canApply, false);
});

test('duplicate identical records on one device are not silently collapsed', () => {
  const manifest = manifestFor();
  const result = planLegacySyncIdMigration([baseline[0], { ...baseline[0] }], manifest);
  assert.equal(result.migrated.length, 0);
  assert.equal(result.unresolved.length, 2);
  assert.ok(result.unresolved.every(item => item.reason === 'duplicate_local_identity'));
});

test('migration is idempotent for records that already have syncId', () => {
  const manifest = manifestFor();
  const first = planLegacySyncIdMigration(baseline, manifest);
  const second = planLegacySyncIdMigration(first.migrated, manifest);
  assert.equal(second.canApply, true);
  assert.deepEqual(second.migrated, first.migrated);
  assert.equal(second.unresolved.length, 0);
});

test('manifest creation requires caller-provided unique IDs', () => {
  assert.throws(() => createLegacySyncManifest(baseline), /callback is required/);
  assert.throws(() => createLegacySyncManifest(baseline, () => 'same'), /duplicate syncId/);
});

test('invalid or missing legacy IDs remain unresolved', () => {
  const result = planLegacySyncIdMigration([{ name: 'No numeric identity' }], manifestFor());
  assert.equal(result.unresolved[0].reason, 'missing_legacy_id');
});

test('fingerprinting is independent of object property order', () => {
  assert.equal(
    legacyRecordFingerprint({ id: 1, name: 'A', target: 33 }),
    legacyRecordFingerprint({ target: 33, name: 'A', id: 1 })
  );
});

test('planner does not mutate device records or the manifest', () => {
  const device = structuredClone(baseline);
  const manifest = manifestFor();
  const beforeDevice = JSON.stringify(device);
  const beforeManifest = JSON.stringify(manifest);
  planLegacySyncIdMigration(device, manifest);
  assert.equal(JSON.stringify(device), beforeDevice);
  assert.equal(JSON.stringify(manifest), beforeManifest);
});


test('interrupted migration can be retried without changing source data', () => {
  const source = structuredClone(baseline);
  const original = JSON.stringify(source);
  const manifest = manifestFor();

  // Simulate a process interruption after planning but before the caller commits.
  const interruptedPlan = planLegacySyncIdMigration(source, manifest);
  assert.equal(interruptedPlan.canApply, true);
  assert.equal(JSON.stringify(source), original);

  // A retry from the unchanged source produces the same deterministic proposal.
  const retryPlan = planLegacySyncIdMigration(source, manifest);
  assert.deepEqual(retryPlan, interruptedPlan);
  assert.equal(JSON.stringify(source), original);
});

test('a committed migration snapshot remains stable when retried after restart', () => {
  const manifest = manifestFor();
  const firstPlan = planLegacySyncIdMigration(baseline, manifest);
  assert.equal(firstPlan.canApply, true);

  // Simulate durable commit by reloading the exact committed snapshot.
  const restoredAfterRestart = structuredClone(firstPlan.migrated);
  const retryPlan = planLegacySyncIdMigration(restoredAfterRestart, manifest);
  assert.equal(retryPlan.canApply, true);
  assert.deepEqual(retryPlan.migrated, firstPlan.migrated);
});

test('fingerprinting rejects undefined, non-finite, exotic and circular data', () => {
  assert.throws(() => legacyRecordFingerprint({ id: 1, value: undefined }), /JSON-safe/);
  assert.throws(() => legacyRecordFingerprint({ id: 1, value: Number.NaN }), /JSON-safe/);
  assert.throws(() => legacyRecordFingerprint({ id: 1, value: new Date() }), /plain objects and arrays/);
  const cyclic = { id: 1 };
  cyclic.self = cyclic;
  assert.throws(() => legacyRecordFingerprint(cyclic), /circular references/);
});

test('manifest creation rejects records without stable legacy IDs', () => {
  assert.throws(
    () => createLegacySyncManifest([{ name: 'No ID' }], () => 'sync-1'),
    /valid legacyId/
  );
});

test('manifest and device records reject sparse or decorated arrays', () => {
  const sparse = [];
  sparse.length = 2;
  sparse[1] = baseline[0];
  assert.throws(() => createLegacySyncManifest(sparse, () => 'sync-1'), /sparse arrays/);

  const decorated = [baseline[0]];
  decorated.extra = 'not serializable as an array';
  assert.throws(() => planLegacySyncIdMigration(decorated, manifestFor()), /extra array properties/);
});

test('blank legacy IDs are unresolved and cannot enter an authoritative manifest', () => {
  const result = planLegacySyncIdMigration([{ id: '   ', name: 'Blank ID' }], manifestFor());
  assert.equal(result.unresolved[0].reason, 'missing_legacy_id');
  assert.throws(
    () => createLegacySyncManifest([{ id: '', name: 'Blank ID' }], () => 'sync-blank'),
    /valid legacyId/
  );
});
