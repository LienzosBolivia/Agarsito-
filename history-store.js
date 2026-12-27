// Persistent IndexedDB undo/redo history store with Blob deduplication,
// iOS WebKit-safe Uint8Array binary packing, coalesced serialized writes,
// orphan GC, InvalidStateError connection recovery, and QuotaExceededError trimming.

function isIdbBlobLike(value) {
  return (
    value != null &&
    typeof value === 'object' &&
    ((typeof Blob !== 'undefined' && value instanceof Blob) ||
      (typeof value.arrayBuffer === 'function' && typeof value.slice === 'function'))
  );
}

function isPackedIdbBinary(value) {
  if (value == null || typeof value !== 'object' || value.__agarsitoBin !== 1) return false;
  const bytes = value.bytes;
  return (
    bytes instanceof ArrayBuffer ||
    (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(bytes))
  );
}

function isNonCloneableHostObject(value) {
  if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) return true;
  if (typeof Node !== 'undefined' && value instanceof Node) return true;
  if (typeof Window !== 'undefined' && value instanceof Window) return true;
  if (typeof Event !== 'undefined' && value instanceof Event) return true;
  return false;
}

async function packBlobToIdbBinary(blob) {
  const buffer = await blob.arrayBuffer();
  return {
    __agarsitoBin: 1,
    bytes: new Uint8Array(buffer),
    type: typeof blob.type === 'string' ? blob.type : '',
    name: typeof blob.name === 'string' ? blob.name : '',
  };
}

function unpackIdbBinaryToBlob(packed) {
  const view = packed.bytes instanceof ArrayBuffer
    ? new Uint8Array(packed.bytes)
    : packed.bytes;
  const blob = new Blob([view], { type: packed.type || '' });
  if (packed.name) {
    try {
      Object.defineProperty(blob, 'name', {
        value: packed.name,
        configurable: true,
        enumerable: false,
      });
    } catch {}
  }
  return blob;
}

// Recursively converts Blob/File objects to Uint8Array envelopes BEFORE opening
// an IndexedDB transaction (works around iOS Safari WebKit Blob serialization bugs).
async function packIdbValue(value, blobCache = new WeakMap()) {
  if (value == null) return value;
  const t = typeof value;
  if (t === 'function' || t === 'symbol') return undefined;
  if (t !== 'object') return value;

  if (isIdbBlobLike(value)) {
    if (blobCache.has(value)) return blobCache.get(value);
    const packed = await packBlobToIdbBinary(value);
    blobCache.set(value, packed);
    return packed;
  }
  if (isPackedIdbBinary(value)) return value;
  if (value instanceof ArrayBuffer || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value))) {
    return value;
  }
  if (value instanceof Date) return value;
  if (isNonCloneableHostObject(value)) return undefined;

  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = await packIdbValue(value[i], blobCache);
    }
    return out;
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    const packed = await packIdbValue(v, blobCache);
    if (packed !== undefined) out[k] = packed;
  }
  return out;
}

function unpackIdbValue(value, binCache = new WeakMap()) {
  if (value == null || typeof value !== 'object') return value;
  if (isPackedIdbBinary(value)) {
    if (binCache.has(value)) return binCache.get(value);
    const blob = unpackIdbBinaryToBlob(value);
    binCache.set(value, blob);
    return blob;
  }
  if (isIdbBlobLike(value)) return value;
  if (value instanceof ArrayBuffer || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value))) {
    return value;
  }
  if (value instanceof Date) return value;

  if (Array.isArray(value)) {
    return value.map(item => unpackIdbValue(item, binCache));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = unpackIdbValue(v, binCache);
  }
  return out;
}

function createPersistentHistoryStore({
  getDatabase,
  resetDatabase,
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

  function isRefObject(value) {
    return (
      value != null &&
      typeof value === 'object' &&
      Object.prototype.hasOwnProperty.call(value, BLOB_REF_KEY) &&
      typeof value[BLOB_REF_KEY] === 'string'
    );
  }

  function isRetryableConnectionError(error) {
    const name = error?.name;
    return name === 'InvalidStateError' || name === 'AbortError';
  }

  function assignBlobId(blob) {
    if (!blobToId.has(blob)) {
      const id = `b_${Date.now().toString(36)}_${(nextBlobId++).toString(36)}`;
      blobToId.set(blob, id);
    }
    return blobToId.get(blob);
  }

  function dehydrate(value, collected) {
    if (value == null) return value;
    const t = typeof value;
    if (t === 'function' || t === 'symbol') return undefined;
    if (t !== 'object') return value;

    if (isIdbBlobLike(value)) {
      const id = assignBlobId(value);
      collected.set(id, value);
      return { [BLOB_REF_KEY]: id };
    }
    if (
      isPackedIdbBinary(value) ||
      value instanceof ArrayBuffer ||
      (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value)) ||
      value instanceof Date
    ) {
      return value;
    }
    if (isNonCloneableHostObject(value)) return undefined;

    if (Array.isArray(value)) {
      return value.map(item => dehydrate(item, collected));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      const dehydrated = dehydrate(v, collected);
      if (dehydrated !== undefined) out[k] = dehydrated;
    }
    return out;
  }

  function collectRefIds(value, ids) {
    if (value == null || typeof value !== 'object') return;
    if (isRefObject(value)) {
      ids.add(value[BLOB_REF_KEY]);
      return;
    }
    if (
      isPackedIdbBinary(value) ||
      value instanceof ArrayBuffer ||
      (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value)) ||
      value instanceof Date
    ) {
      return;
    }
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
    if (
      isPackedIdbBinary(value) ||
      value instanceof ArrayBuffer ||
      (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value)) ||
      value instanceof Date
    ) {
      return value;
    }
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

    // Pre-pack new Blobs into Uint8Array envelopes BEFORE opening the transaction.
    const packedNewEntries = [];
    for (const [id, blob] of collected) {
      if (!persistedIds.has(id)) {
        packedNewEntries.push([id, await packBlobToIdbBinary(blob)]);
      }
    }

    const tx = db.transaction([draftsStoreName, blobsStoreName], 'readwrite');
    const blobsStore = tx.objectStore(blobsStoreName);
    const draftsStore = tx.objectStore(draftsStoreName);

    const newIds = [];
    for (const [id, packed] of packedNewEntries) {
      blobsStore.put(packed, id);
      newIds.push(id);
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
    let db = await getDatabase();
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
    let retriedConnection = false;
    for (let i = 0; i < trimCandidates.length; i++) {
      const pastCap = trimCandidates[i];
      const trimmedPast = pastCap === 0 ? [] : basePast.slice(-pastCap);
      const trimmedFuture = pastCap === basePast.length ? baseFuture : baseFuture.slice(-pastCap);
      try {
        return await writeAttempt(db, baseCurrent, trimmedPast, trimmedFuture);
      } catch (error) {
        lastError = error;
        if (!retriedConnection && typeof resetDatabase === 'function' && isRetryableConnectionError(error)) {
          retriedConnection = true;
          persistedIds.clear();
          resetDatabase();
          db = await getDatabase();
          if (!db || !hasBlobStore(db)) return null;
          i--;
          continue;
        }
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

  async function loadOnce(db) {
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
              const blob = unpackIdbValue(req.result);
              blobMap.set(id, blob);
              blobToId.set(blob, id);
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

  async function load() {
    let db = await getDatabase();
    if (!db || !hasBlobStore(db)) return null;
    try {
      return await loadOnce(db);
    } catch (error) {
      if (typeof resetDatabase === 'function' && isRetryableConnectionError(error)) {
        persistedIds.clear();
        resetDatabase();
        db = await getDatabase();
        if (!db || !hasBlobStore(db)) return null;
        return loadOnce(db);
      }
      throw error;
    }
  }

  return { save, load };
}

globalThis.packIdbValue = packIdbValue;
globalThis.unpackIdbValue = unpackIdbValue;
globalThis.createPersistentHistoryStore = createPersistentHistoryStore;
