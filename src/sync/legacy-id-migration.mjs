/**
 * Conservative legacy-ID migration planner for AZKAR sync.
 *
 * A legacy record is matched only against a shared, authoritative manifest
 * using both its old ID and its complete canonical content fingerprint.
 * Unmatched or ambiguous records are deliberately left unresolved.
 * This module has no storage, network, randomness, or production side effects.
 */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (isRecord(value)) {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + stableJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

function legacyKey(id) {
  if (id === null || id === undefined || !['string', 'number'].includes(typeof id)) return null;
  if (typeof id === 'number' && !Number.isFinite(id)) return null;
  return typeof id + ':' + String(id);
}

/** Fingerprint the full legacy record; no mutable field is silently ignored. */
export function legacyRecordFingerprint(record) {
  if (!isRecord(record)) throw new TypeError('Legacy record must be an object');
  return stableJson(record);
}

/**
 * Build the one-time manifest from the authoritative cloud baseline.
 * allocateSyncId must be supplied by the caller; this function never creates IDs.
 */
export function createLegacySyncManifest(records, allocateSyncId) {
  if (!Array.isArray(records)) throw new TypeError('Baseline records must be an array');
  if (typeof allocateSyncId !== 'function') throw new TypeError('allocateSyncId callback is required');
  const entries = records.map((record, index) => {
    if (!isRecord(record)) throw new TypeError('Baseline record at index ' + index + ' is invalid');
    const syncId = allocateSyncId(record, index);
    if (typeof syncId !== 'string' || !syncId.trim()) {
      throw new TypeError('allocateSyncId must return a non-empty string');
    }
    return {
      legacyId: record.id ?? null,
      fingerprint: legacyRecordFingerprint(record),
      syncId
    };
  });
  const ids = entries.map(entry => entry.syncId);
  if (new Set(ids).size !== ids.length) throw new TypeError('Manifest contains duplicate syncId values');
  return { schemaVersion: 1, entries };
}

/**
 * Match a device's legacy records to the shared baseline manifest.
 * Only unique exact matches receive syncId. All other records are returned
 * unchanged in unresolved with a reason for explicit reconciliation.
 */
export function planLegacySyncIdMigration(records, manifest) {
  if (!Array.isArray(records)) throw new TypeError('Device records must be an array');
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.entries)) {
    throw new TypeError('Expected schemaVersion 1 legacy sync manifest');
  }

  const manifestIds = new Set();
  const byIdentity = new Map();
  for (const entry of manifest.entries) {
    if (!isRecord(entry) || typeof entry.syncId !== 'string' || !entry.syncId.trim() ||
        typeof entry.fingerprint !== 'string') {
      throw new TypeError('Manifest entry is invalid');
    }
    if (manifestIds.has(entry.syncId)) throw new TypeError('Manifest contains duplicate syncId values');
    manifestIds.add(entry.syncId);
    const key = legacyKey(entry.legacyId);
    if (key === null) throw new TypeError('Manifest entry has no valid legacyId');
    const identity = key + '|' + entry.fingerprint;
    const matches = byIdentity.get(identity) || [];
    matches.push(entry);
    byIdentity.set(identity, matches);
  }

  const localCounts = new Map();
  for (const record of records) {
    if (!isRecord(record)) throw new TypeError('Device record is invalid');
    if (typeof record.syncId === 'string' && record.syncId.trim()) continue;
    const key = legacyKey(record.id);
    if (key === null) continue;
    const identity = key + '|' + legacyRecordFingerprint(record);
    localCounts.set(identity, (localCounts.get(identity) || 0) + 1);
  }

  const seenSyncIds = new Set();
  const migrated = [];
  const unresolved = [];
  for (const record of records) {
    if (typeof record.syncId === 'string' && record.syncId.trim()) {
      if (seenSyncIds.has(record.syncId)) throw new TypeError('Device records contain duplicate syncId values');
      seenSyncIds.add(record.syncId);
      migrated.push({ ...record });
      continue;
    }

    const key = legacyKey(record.id);
    if (key === null) {
      unresolved.push({ record: { ...record }, reason: 'missing_legacy_id' });
      continue;
    }
    const identity = key + '|' + legacyRecordFingerprint(record);
    const candidates = byIdentity.get(identity) || [];
    let reason = null;
    if (localCounts.get(identity) > 1) reason = 'duplicate_local_identity';
    else if (candidates.length > 1) reason = 'ambiguous_baseline_identity';
    else if (candidates.length === 0) reason = 'no_baseline_match';
    else if (seenSyncIds.has(candidates[0].syncId)) reason = 'duplicate_sync_id_match';

    if (reason) {
      unresolved.push({ record: { ...record }, reason });
      continue;
    }
    const migratedRecord = { ...record, syncId: candidates[0].syncId };
    seenSyncIds.add(candidates[0].syncId);
    migrated.push(migratedRecord);
  }

  return { schemaVersion: 1, migrated, unresolved, canApply: unresolved.length === 0 };
}
