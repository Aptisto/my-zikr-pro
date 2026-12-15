/**
 * Pure, opt-in three-way merge primitives for AZKAR sync.
 *
 * This module is deliberately not imported by the production app yet.
 * It never sums counters or resolves concurrent edits by timestamp.
 */

const MISSING = Symbol('missing');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function setOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true
  });
}

function clone(value) {
  if (value === MISSING) return MISSING;
  return JSON.parse(JSON.stringify(value));
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (isPlainObject(value)) {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function equal(a, b) {
  if (a === MISSING || b === MISSING) return a === b;
  return stable(a) === stable(b);
}

function valueAt(object, key) {
  return Object.hasOwn(object || {}, key) ? object[key] : MISSING;
}

function publicValue(value) {
  return value === MISSING ? null : clone(value);
}

function conflict(path, base, local, remote, reason = 'concurrent_change') {
  return { path, reason, base: publicValue(base), local: publicValue(local), remote: publicValue(remote) };
}

/**
 * Merge one JSON object field-by-field. Conflicting fields retain the base
 * value in the candidate; callers MUST NOT apply a candidate with conflicts.
 */
export function mergeObject(base = {}, local = {}, remote = {}, path = 'object') {
  if (![base, local, remote].every(isPlainObject)) {
    throw new TypeError('mergeObject expects plain JSON objects');
  }
  const merged = {};
  const conflicts = [];
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  for (const key of [...keys].sort()) {
    const b = valueAt(base, key), l = valueAt(local, key), r = valueAt(remote, key);
    if (equal(l, r)) {
      if (l !== MISSING) setOwn(merged, key, clone(l));
    } else if (equal(l, b)) {
      if (r !== MISSING) setOwn(merged, key, clone(r));
    } else if (equal(r, b)) {
      if (l !== MISSING) setOwn(merged, key, clone(l));
    } else {
      conflicts.push(conflict(path + '.' + key, b, l, r));
      if (b !== MISSING) setOwn(merged, key, clone(b));
    }
  }
  return { merged, conflicts };
}

/** Merge a scalar map, preserving explicit zero values and detecting resets. */
export function mergeScalarMap(base = {}, local = {}, remote = {}, path = 'map') {
  return mergeObject(base, local, remote, path);
}

/** Merge nested date -> itemId -> count maps without additive guesses. */
export function mergeNestedScalarMap(base = {}, local = {}, remote = {}, path = 'nested') {
  const merged = {};
  const conflicts = [];
  const dates = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  for (const date of [...dates].sort()) {
    const b = valueAt(base, date), l = valueAt(local, date), r = valueAt(remote, date);
    if ([b, l, r].some(value => value !== MISSING && !isPlainObject(value))) {
      conflicts.push(conflict(path + '.' + date, b, l, r, 'invalid_nested_map'));
      continue;
    }
    const result = mergeScalarMap(
      b === MISSING ? {} : b,
      l === MISSING ? {} : l,
      r === MISSING ? {} : r,
      path + '.' + date
    );
    if (Object.keys(result.merged).length || (l === MISSING && r === MISSING)) setOwn(merged, date, result.merged);
    conflicts.push(...result.conflicts);
    // Concurrent deletion of an entire date versus edits is not silently accepted.
    if (b !== MISSING && l === MISSING && r !== MISSING && !equal(r, b)) {
      conflicts.push(conflict(path + '.' + date, b, l, r, 'delete_vs_update'));
      delete merged[date];
    } else if (b !== MISSING && r === MISSING && l !== MISSING && !equal(l, b)) {
      conflicts.push(conflict(path + '.' + date, b, l, r, 'delete_vs_update'));
      delete merged[date];
    }
  }
  return { merged, conflicts };
}

function mergeRecord(base, local, remote, path, keyField) {
  if (![base, local, remote].every(isPlainObject)) {
    return { merged: clone(base), conflicts: [conflict(path, base, local, remote, 'invalid_record')] };
  }
  const hasCounts = ['counts'].some(key => Object.hasOwn(base, key) || Object.hasOwn(local, key) || Object.hasOwn(remote, key));
  const invalidCounts = [base, local, remote]
    .filter(record => Object.hasOwn(record, 'counts') && !isPlainObject(record.counts));
  const baseCounts = isPlainObject(base.counts) ? base.counts : {};
  const localCounts = isPlainObject(local.counts) ? local.counts : {};
  const remoteCounts = isPlainObject(remote.counts) ? remote.counts : {};
  const b = { ...base }, l = { ...local }, r = { ...remote };
  delete b.counts; delete l.counts; delete r.counts;
  const fields = mergeObject(b, l, r, path);
  const counts = !hasCounts
    ? { merged: null, conflicts: [] }
    : invalidCounts.length
      ? { merged: clone(baseCounts), conflicts: [] }
      : mergeScalarMap(baseCounts, localCounts, remoteCounts, path + '.counts');
  const invalidCountConflicts = invalidCounts.length
    ? [conflict(path + '.counts', valueAt(base, 'counts'), valueAt(local, 'counts'), valueAt(remote, 'counts'), 'invalid_counts_map')]
    : [];
  const merged = { ...fields.merged, [keyField]: local[keyField] ?? remote[keyField] ?? base[keyField] };
  if (hasCounts) merged.counts = counts.merged;
  return { merged, conflicts: [...fields.conflicts, ...counts.conflicts, ...invalidCountConflicts] };
}

/**
 * Merge arrays of records identified by stable syncId. Missing syncIds are
 * rejected: numeric array positions/legacy IDs are unsafe across devices.
 */
export function mergeEntityArray(base = [], local = [], remote = [], path = 'items', keyField = 'syncId') {
  for (const list of [base, local, remote]) {
    if (!Array.isArray(list) || list.some(item => !isPlainObject(item) || typeof item[keyField] !== 'string' || !item[keyField])) {
      throw new TypeError(path + ' requires records with stable ' + keyField);
    }
    const ids = list.map(item => item[keyField]);
    if (new Set(ids).size !== ids.length) throw new TypeError(path + ' contains duplicate ' + keyField + ' values');
  }
  const index = list => new Map(list.map(item => [item[keyField], item]));
  const bMap = index(base), lMap = index(local), rMap = index(remote);
  const merged = [], conflicts = [];
  const keys = new Set([...bMap.keys(), ...lMap.keys(), ...rMap.keys()]);
  for (const id of [...keys].sort()) {
    const b = bMap.has(id) ? bMap.get(id) : MISSING;
    const l = lMap.has(id) ? lMap.get(id) : MISSING;
    const r = rMap.has(id) ? rMap.get(id) : MISSING;
    const itemPath = path + '[' + id + ']';
    if (equal(l, r)) {
      if (l !== MISSING) merged.push(clone(l));
    } else if (equal(l, b)) {
      if (r !== MISSING) merged.push(clone(r));
    } else if (equal(r, b)) {
      if (l !== MISSING) merged.push(clone(l));
    } else if (b === MISSING) {
      conflicts.push(conflict(itemPath, b, l, r, 'identity_collision'));
    } else if (l === MISSING || r === MISSING) {
      conflicts.push(conflict(itemPath, b, l, r, 'delete_vs_update'));
    } else {
      const result = mergeRecord(b, l, r, itemPath, keyField);
      merged.push(result.merged);
      conflicts.push(...result.conflicts);
    }
  }
  return { merged, conflicts };
}

function collectionValue(db, key, expected, fallback) {
  if (!Object.hasOwn(db, key)) return fallback;
  const value = db[key];
  const valid = expected === 'array' ? Array.isArray(value) : isPlainObject(value);
  if (!valid) throw new TypeError('db.' + key + ' must be a ' + expected);
  return value;
}

/**
 * Merge only the database payload. No timestamps, revision writes, storage
 * access, network calls, or production side effects occur here.
 */
export function mergePersonalSnapshots(basePayload, localPayload, remotePayload) {
  for (const payload of [basePayload, localPayload, remotePayload]) {
    if (!isPlainObject(payload) || payload.schemaVersion !== 1 || !isPlainObject(payload.db)) {
      throw new TypeError('Expected schemaVersion 1 personal sync payload');
    }
  }
  const base = basePayload.db, local = localPayload.db, remote = remotePayload.db;
  const collections = new Set(['items', 'tasks', 'adhkarCounts', 'history']);
  const stripCollections = db => Object.fromEntries(Object.entries(db).filter(([key]) => !collections.has(key)));
  const fields = mergeObject(stripCollections(base), stripCollections(local), stripCollections(remote), 'db');
  const history = mergeScalarMap(
    collectionValue(base, 'history', 'object', {}), collectionValue(local, 'history', 'object', {}), collectionValue(remote, 'history', 'object', {}), 'db.history'
  );
  const items = mergeEntityArray(
    collectionValue(base, 'items', 'array', []), collectionValue(local, 'items', 'array', []), collectionValue(remote, 'items', 'array', []), 'db.items'
  );
  const tasks = mergeEntityArray(
    collectionValue(base, 'tasks', 'array', []), collectionValue(local, 'tasks', 'array', []), collectionValue(remote, 'tasks', 'array', []), 'db.tasks'
  );
  const adhkarCounts = mergeNestedScalarMap(
    collectionValue(base, 'adhkarCounts', 'object', {}), collectionValue(local, 'adhkarCounts', 'object', {}), collectionValue(remote, 'adhkarCounts', 'object', {}), 'db.adhkarCounts'
  );
  return {
    payload: {
      schemaVersion: 1,
      db: { ...fields.merged, history: history.merged, items: items.merged, tasks: tasks.merged, adhkarCounts: adhkarCounts.merged }
    },
    conflicts: [...fields.conflicts, ...history.conflicts, ...items.conflicts, ...tasks.conflicts, ...adhkarCounts.conflicts]
  };
}
