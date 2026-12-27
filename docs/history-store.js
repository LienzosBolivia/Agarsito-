// Persistent IndexedDB undo/redo history store with Blob deduplication,
// coalesced serialized writes, orphan GC, and QuotaExceededError trimming.
function createPersistentHistoryStore({
  getDatabase,
  draftsStoreName = 'drafts',
  blobsStoreName = 'historyBlobs',
  metaKey = 'history-v1',
  maxEntries = 30,
} = {}) {
  const BLOB_REF_KEY = '__agarsitoBlobRef';
  const blobToId = new WeakMap();
  const persistedIds = new Set();
  let nextBlobId = 1;
  let writing = false;
  let queuedPayload = null;
  let activeWritePromise = Promise.resolve();

  function isBlobLike(value) {
    return (
      value != null &&
      typeof value === 'object' &&
      ((typeof Blob !== 'undefined' && value instanceof Blob) ||
        (typeof value.arrayBuffer === 'function' && typeof value.slice === 'function'))
    );
  }

  function isRefObject(value) {
    return (
      value != null &&
      typeof value === 'object' &&
      Object.prototype.hasOwnProperty.call(value, BLOB_REF_KEY) &&
      typeof value[BLOB_REF_KEY] === 'string'
    );
  }

  function assignBlobId(blob) {
    if (!blobToId.has(blob)) {
      const id = `b_${Date.now().toString(36)}_${(nextBlobId++).toString(36)}`;
      blobToId.set(blob, id);
    }
    return blobToId.get(blob);
  }

  function dehydrate(value, collected) {
    if (value == null || typeof value !== 'object') return value;
    if (isBlobLike(value)) {
      const id = assignBlobId(value);
      collected.set(id, value);
      return { [BLOB_REF_KEY]: id };
    }
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map(item => dehydrate(item, collected));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function') continue;
      out[k] = dehydrate(v, collected);
    }
    return out;
  }

  function collectRefIds(value, ids) {
    if (value == null || typeof value !== 'object') return;
    if (isRefObject(value)) {
      ids.add(value[BLOB_REF_KEY]);
      return;
    }
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
    if (Array.isArray(value)) {
      for (const item of value) collectRefIds(item, ids);
      return;
    }
    for (const v of Object.values(value)) collectRefIds(v, ids);
  }

  function rehydrate(value, blobMap, missingFlag) {
    if (value == null || typeof value !== 'object') return value;
    if (isRefObject(value)) {
      const id = value[BLOB_REF_KEY];
      if (!blobMap.has(id)) {
        missingFlag.missing = true;
        return undefined;
      }
      return blobMap.get(id);
    }
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
    if (Array.isArray(value)) {
      return value.map(item => rehydrate(item, blobMap, missingFlag));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = rehydrate(v, blobMap, missingFlag);
    }
    return out;
  }

  function txPromise(tx, request) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error || Error('Error en la base de datos del historial.'));
      tx.onabort = () => reject(tx.error || Error('Operación abortada en la base de datos del historial.'));
    });
  }

  function hasBlobStore(db) {
    return Boolean(db?.objectStoreNames?.contains?.(blobsStoreName));
  }

  async function writeAttempt(db, current, past, future) {
    const collected = new Map();
    const dCurrent = current ? dehydrate(current, collected) : null;
    const dPast = past.map(entry => dehydrate(entry, collected));
    const dFuture = future.map(entry => dehydrate(entry, collected));
    const meta = { version: 1, current: dCurrent, past: dPast, future: dFuture };

    const tx = db.transaction([draftsStoreName, blobsStoreName], 'readwrite');
    const blobsStore = tx.objectStore(blobsStoreName);
    const draftsStore = tx.objectStore(draftsStoreName);

    const newIds = [];
    for (const [id, blob] of collected) {
      if (!persistedIds.has(id)) {
        blobsStore.put(blob, id);
        newIds.push(id);
      }
    }

    const keysReq = blobsStore.getAllKeys();
    keysReq.onsuccess = () => {
      const existingKeys = keysReq.result || [];
      for (const key of existingKeys) {
        if (!collected.has(key)) {
          blobsStore.delete(key);
          persistedIds.delete(key);
        }
      }
    };

    draftsStore.put(meta, metaKey);
    await txPromise(tx);
    for (const id of newIds) persistedIds.add(id);
    for (const id of [...persistedIds]) {
      if (!collected.has(id)) persistedIds.delete(id);
    }
    return { savedCount: 1 + past.length + future.length, blobCount: collected.size };
  }

  async function executeSave(payload) {
    const db = await getDatabase();
    if (!db || !hasBlobStore(db)) return null;

    const baseCurrent = payload?.current || null;
    const basePast = Array.isArray(payload?.past) ? payload.past.slice(-maxEntries) : [];
    const baseFuture = Array.isArray(payload?.future) ? payload.future.slice(-maxEntries) : [];

    const trimCandidates = [basePast.length];
    for (const candidate of [Math.floor(basePast.length / 2), 5, 2, 0]) {
      if (candidate < basePast.length && !trimCandidates.includes(candidate)) {
        trimCandidates.push(candidate);
      }
    }

    let lastError;
    for (const pastCap of trimCandidates) {
      const trimmedPast = pastCap === 0 ? [] : basePast.slice(-pastCap);
      const trimmedFuture = pastCap === basePast.length ? baseFuture : baseFuture.slice(-pastCap);
      try {
        return await writeAttempt(db, baseCurrent, trimmedPast, trimmedFuture);
      } catch (error) {
        lastError = error;
        const isQuota = error?.name === 'QuotaExceededError';
        if (!isQuota) throw error;
      }
    }
    throw lastError;
  }

  function save(payload) {
    queuedPayload = payload;
    if (writing) return activeWritePromise;
    writing = true;
    activeWritePromise = (async () => {
      let lastResult = null;
      while (queuedPayload) {
        const next = queuedPayload;
        queuedPayload = null;
        try {
          lastResult = await executeSave(next);
        } catch (error) {
          if (!queuedPayload) {
            writing = false;
            throw error;
          }
        }
      }
      writing = false;
      return lastResult;
    })();
    return activeWritePromise;
  }

  async function load() {
    const db = await getDatabase();
    if (!db || !hasBlobStore(db)) return null;

    const meta = await new Promise((resolve, reject) => {
      const tx = db.transaction(draftsStoreName, 'readonly');
      const req = tx.objectStore(draftsStoreName).get(metaKey);
      tx.oncomplete = () => resolve(req.result || null);
      tx.onerror = () => reject(tx.error || Error('No se pudo leer el historial.'));
      tx.onabort = () => reject(tx.error || Error('Lectura del historial abortada.'));
    });

    if (!meta || meta.version !== 1 || !meta.current) return null;

    const refIds = new Set();
    collectRefIds(meta.current, refIds);
    for (const entry of meta.past || []) collectRefIds(entry, refIds);
    for (const entry of meta.future || []) collectRefIds(entry, refIds);

    const blobMap = new Map();
    if (refIds.size > 0) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(blobsStoreName, 'readonly');
        const store = tx.objectStore(blobsStoreName);
        for (const id of refIds) {
          const req = store.get(id);
          req.onsuccess = () => {
            if (req.result !== undefined) {
              blobMap.set(id, req.result);
              blobToId.set(req.result, id);
              persistedIds.add(id);
            }
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || Error('No se pudieron leer los archivos del historial.'));
        tx.onabort = () => reject(tx.error || Error('Lectura de archivos del historial abortada.'));
      });
    }

    const currentFlag = { missing: false };
    const current = rehydrate(meta.current, blobMap, currentFlag);
    if (currentFlag.missing || !current) return null;

    const past = [];
    for (const entry of meta.past || []) {
      const flag = { missing: false };
      const hydrated = rehydrate(entry, blobMap, flag);
      if (!flag.missing && hydrated) past.push(hydrated);
    }

    const future = [];
    for (const entry of meta.future || []) {
      const flag = { missing: false };
      const hydrated = rehydrate(entry, blobMap, flag);
      if (!flag.missing && hydrated) future.push(hydrated);
    }

    return {
      current,
      past: past.slice(-maxEntries),
      future: future.slice(-maxEntries),
    };
  }

  return { save, load };
}

globalThis.createPersistentHistoryStore = createPersistentHistoryStore;
