import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadHistoryStore() {
  const ctx = vm.createContext({
    Blob,
    WeakMap,
    Map,
    Set,
    Array,
    ArrayBuffer,
    Uint8Array,
    Object,
    Date,
    Promise,
    Error,
    Number,
    Math,
    JSON,
    globalThis: null,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('history-store.js', 'utf8'), ctx);
  return {
    createPersistentHistoryStore: ctx.createPersistentHistoryStore,
    packIdbValue: ctx.packIdbValue,
    unpackIdbValue: ctx.unpackIdbValue,
  };
}

function makeMockIdb({ quotaThreshold = Infinity } = {}) {
  const stores = {
    drafts: new Map(),
    historyBlobs: new Map(),
  };
  let putOps = 0;

  const db = {
    objectStoreNames: {
      contains: name => Object.prototype.hasOwnProperty.call(stores, name),
    },
    transaction(names, mode) {
      const nameList = Array.isArray(names) ? names : [names];
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
      };
      const pending = [];
      let aborted = false;
      const failQuota = () => {
        if (aborted) return;
        aborted = true;
        const err = new Error('Quota exceeded');
        err.name = 'QuotaExceededError';
        tx.error = err;
        queueMicrotask(() => {
          tx.onerror?.();
        });
      };
      const snapshot = {};
      for (const n of nameList) snapshot[n] = new Map(stores[n]);

      tx.objectStore = name => {
        const map = snapshot[name];
        return {
          put(value, key) {
            if (mode !== 'readwrite') throw new Error('readonly');
            putOps++;
            const req = { result: key, onsuccess: null };
            if (name === 'drafts' && Array.isArray(value?.past) && value.past.length > quotaThreshold) {
              failQuota();
              return req;
            }
            map.set(key, value);
            pending.push(() => req.onsuccess?.());
            return req;
          },
          get(key) {
            const req = { result: map.get(key), onsuccess: null };
            pending.push(() => req.onsuccess?.());
            return req;
          },
          delete(key) {
            const req = { result: undefined, onsuccess: null };
            map.delete(key);
            pending.push(() => req.onsuccess?.());
            return req;
          },
          getAllKeys() {
            const req = { result: [...map.keys()], onsuccess: null };
            pending.push(() => req.onsuccess?.());
            return req;
          },
        };
      };

      queueMicrotask(() => {
        if (aborted) return;
        for (const run of pending) run();
        if (mode === 'readwrite') {
          for (const n of nameList) stores[n] = snapshot[n];
        }
        tx.oncomplete?.();
      });

      return tx;
    },
  };

  return { db, stores, getPutOps: () => putOps };
}

test('30-step save/load round-trip deduplicates shared Blobs and cleans orphans', async () => {
  const { createPersistentHistoryStore } = loadHistoryStore();
  const { db, stores } = makeMockIdb();
  const store = createPersistentHistoryStore({ getDatabase: async () => db, maxEntries: 30 });

  const sharedPhoto = new Blob(['photo-bytes-original'], { type: 'image/png' });
  const past = Array.from({ length: 30 }, (_, i) => ({
    version: 2,
    initialPhoto: sharedPhoto,
    photo: sharedPhoto,
    colors: [String(i), '0', '0'],
  }));
  const current = {
    version: 2,
    initialPhoto: sharedPhoto,
    photo: sharedPhoto,
    colors: ['30', '0', '0'],
  };

  const result = await store.save({ current, past, future: [] });
  assert.equal(result.savedCount, 31);
  assert.equal(result.blobCount, 1);
  assert.equal(stores.historyBlobs.size, 1, 'Shared Blob across 31 snapshots must be stored once');
  const rawStored = [...stores.historyBlobs.values()][0];
  assert.equal(rawStored.__agarsitoBin, 1, 'Blobs must be stored as WebKit-safe Uint8Array envelopes');
  assert.ok(rawStored.bytes instanceof Uint8Array);

  // Fresh store instance simulating full page reload
  const reloadedStore = createPersistentHistoryStore({ getDatabase: async () => db, maxEntries: 30 });
  const loaded = await reloadedStore.load();
  assert.equal(loaded.past.length, 30);
  assert.equal(loaded.current.colors[0], '30');
  assert.equal(loaded.past[0].colors[0], '0');
  assert.equal(loaded.past[29].colors[0], '29');
  assert.equal(await loaded.past[0].photo.text(), 'photo-bytes-original');
  assert.equal(loaded.past[0].photo, loaded.current.photo, 'Rehydrated references should share the same Blob instance');

  // Replace with a new photo -> orphan GC removes old Blob
  const newPhoto = new Blob(['brand-new-photo'], { type: 'image/png' });
  await reloadedStore.save({
    current: { version: 2, initialPhoto: newPhoto, photo: newPhoto, colors: ['0', '0', '0'] },
    past: [],
    future: [],
  });
  assert.equal(stores.historyBlobs.size, 1, 'Old orphaned blob must be garbage collected');
  const loaded2 = await reloadedStore.load();
  assert.equal(await loaded2.current.photo.text(), 'brand-new-photo');
});

test('QuotaExceededError trims oldest past entries while keeping current and recent undo steps', async () => {
  const { createPersistentHistoryStore } = loadHistoryStore();
  const { db } = makeMockIdb({ quotaThreshold: 6 });
  const store = createPersistentHistoryStore({ getDatabase: async () => db, maxEntries: 30 });

  const photo = new Blob(['img']);
  const past = Array.from({ length: 12 }, (_, i) => ({ photo, colors: [String(i), '0', '0'] }));
  const current = { photo, colors: ['12', '0', '0'] };

  const res = await store.save({ current, past, future: [] });
  assert.ok(res.savedCount <= 7, `Expected trimmed count <= 7, got ${res.savedCount}`);
  const loaded = await store.load();
  assert.equal(loaded.current.colors[0], '12');
  assert.ok(loaded.past.length >= 5, 'Should retain recent undo steps');
  assert.equal(loaded.past.at(-1).colors[0], '11');
});

test('coalesced writes serialize cleanly and persist latest state', async () => {
  const { createPersistentHistoryStore } = loadHistoryStore();
  const { db } = makeMockIdb();
  const store = createPersistentHistoryStore({ getDatabase: async () => db, maxEntries: 30 });
  const photo = new Blob(['img']);

  await Promise.all([
    store.save({ current: { photo, colors: ['1', '0', '0'] }, past: [], future: [] }),
    store.save({ current: { photo, colors: ['2', '0', '0'] }, past: [{ photo, colors: ['1', '0', '0'] }], future: [] }),
    store.save({ current: { photo, colors: ['3', '0', '0'] }, past: [{ photo, colors: ['1', '0', '0'] }, { photo, colors: ['2', '0', '0'] }], future: [] }),
  ]);

  const loaded = await store.load();
  assert.equal(loaded.current.colors[0], '3');
  assert.equal(loaded.past.length, 2);
});

test('packIdbValue and unpackIdbValue preserve Blob/File name and strip non-cloneable fields', async () => {
  const { packIdbValue, unpackIdbValue } = loadHistoryStore();
  const named = new Blob(['hello-ios'], { type: 'image/jpeg' });
  Object.defineProperty(named, 'name', { value: 'retrato.jpg' });

  const packed = await packIdbValue({
    photo: named,
    samePhoto: named,
    fn: () => {},
    nested: [{ ok: true, count: 3 }],
  });
  assert.equal(packed.photo.__agarsitoBin, 1);
  assert.equal(packed.photo.name, 'retrato.jpg');
  assert.equal(packed.photo.type, 'image/jpeg');
  assert.equal(packed.photo, packed.samePhoto, 'Shared Blob should pack once');
  assert.equal(Object.prototype.hasOwnProperty.call(packed, 'fn'), false);

  const unpacked = unpackIdbValue(packed);
  assert.equal(unpacked.photo.type, 'image/jpeg');
  assert.equal(unpacked.photo.name, 'retrato.jpg');
  assert.equal(await unpacked.photo.text(), 'hello-ios');
  assert.equal(unpacked.photo, unpacked.samePhoto, 'Shared packed envelope should unpack to same Blob');
  assert.equal(unpacked.nested[0].count, 3);
});

test('legacy raw Blob entries still load cleanly and InvalidStateError retries via resetDatabase', async () => {
  const { createPersistentHistoryStore } = loadHistoryStore();
  const { db, stores } = makeMockIdb();

  // Seed a legacy raw Blob record directly
  const legacyBlob = new Blob(['legacy-raw'], { type: 'image/png' });
  stores.historyBlobs.set('b_legacy_1', legacyBlob);
  stores.drafts.set('history-v1', {
    version: 1,
    current: { photo: { __agarsitoBlobRef: 'b_legacy_1' }, colors: ['0', '0', '0'] },
    past: [],
    future: [],
  });

  let resets = 0;
  let failOnce = true;
  const flakyDb = {
    objectStoreNames: db.objectStoreNames,
    transaction(names, mode) {
      if (failOnce) {
        failOnce = false;
        const err = new Error('Connection closed');
        err.name = 'InvalidStateError';
        throw err;
      }
      return db.transaction(names, mode);
    },
  };

  const store = createPersistentHistoryStore({
    getDatabase: async () => (resets > 0 ? db : flakyDb),
    resetDatabase: () => { resets++; },
    maxEntries: 30,
  });

  const loaded = await store.load();
  assert.equal(resets, 1, 'Should reset DB and retry once on InvalidStateError');
  assert.equal(await loaded.current.photo.text(), 'legacy-raw');

  // Verify save also recovers from InvalidStateError
  failOnce = true;
  let saveResets = 0;
  const saveStore = createPersistentHistoryStore({
    getDatabase: async () => (saveResets > 0 ? db : flakyDb),
    resetDatabase: () => { saveResets++; },
    maxEntries: 30,
  });
  const photo = new Blob(['after-reset'], { type: 'image/png' });
  await saveStore.save({ current: { photo, colors: ['5', '0', '0'] }, past: [], future: [] });
  assert.equal(saveResets, 1);
  const reloaded = await saveStore.load();
  assert.equal(reloaded.current.colors[0], '5');
  assert.equal(await reloaded.current.photo.text(), 'after-reset');
});
