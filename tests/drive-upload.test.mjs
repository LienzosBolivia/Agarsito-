import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

function loadDriveModule() {
  const ctx = vm.createContext({
    Object,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map,
    Date,
    JSON,
    Promise,
    Error,
    Uint8Array,
    URL,
    URLSearchParams,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    crypto: crypto.webcrypto,
    globalThis: null,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('drive-upload.js', 'utf8'), ctx);
  return ctx;
}

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: k => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: k => { data.delete(k); },
    dump: () => Object.fromEntries(data.entries()),
  };
}

function makeEmitter() {
  const map = new Map();
  return {
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      map.set(type, (map.get(type) || []).filter(item => item !== fn));
    },
    emit(type, ev = {}) {
      for (const fn of [...(map.get(type) || [])]) fn(ev);
    },
  };
}

function makeBlob(bytes, type = 'image/png') {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    size: buf.byteLength,
    type,
    async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
  };
}

function makeJsonResponse(status, body, headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => map.get(String(name).toLowerCase()) || null },
    async json() { return body; },
  };
}

test('resolveDriveBranch maps 1, 2, 3 and rejects invalid values', () => {
  const { resolveDriveBranch } = loadDriveModule();
  assert.deepEqual({ ...resolveDriveBranch('1') }, { number: '1', name: 'Santa Cruz', short: 'SCZ' });
  assert.deepEqual({ ...resolveDriveBranch(' 2 ') }, { number: '2', name: 'La Paz', short: 'LPZ' });
  assert.deepEqual({ ...resolveDriveBranch(3) }, { number: '3', name: 'Cochabamba', short: 'CBBA' });
  assert.equal(resolveDriveBranch('4'), null);
  assert.equal(resolveDriveBranch(''), null);
  assert.equal(resolveDriveBranch(null), null);
});

test('buildDriveFileName produces sortable sanitized names with branch prefix and format', () => {
  const { buildDriveFileName } = loadDriveModule();
  const dt = new Date(2027, 0, 1, 14, 30, 5);
  assert.equal(
    buildDriveFileName({ branch: '1', originalName: 'Foto Niño!.jpeg', formatLabel: '50 × 60 cm', mimeType: 'image/png', now: dt }),
    'SCZ_2027-01-01_14-30-05_50x60cm_Foto-Nino.png',
  );
  assert.equal(
    buildDriveFileName({ branch: '2', originalName: 'retrato.webp', formatLabel: 'original', mimeType: 'image/jpeg', now: dt }),
    'LPZ_2027-01-01_14-30-05_retrato.jpg',
  );
  assert.equal(
    buildDriveFileName({ branch: '3', originalName: '///', mimeType: 'image/webp', now: dt }),
    'CBBA_2027-01-01_14-30-05_diseno.webp',
  );
});

test('blobSignature hashes bytes with SHA-256 and varies by branch number', async () => {
  const { blobSignature } = loadDriveModule();
  const a1 = await blobSignature(makeBlob([1, 2, 3, 4]), '1');
  const a2 = await blobSignature(makeBlob([1, 2, 3, 4]), '1');
  const b1 = await blobSignature(makeBlob([1, 2, 3, 5]), '1');
  const a2Branch = await blobSignature(makeBlob([1, 2, 3, 4]), '2');

  assert.equal(a1, a2);
  assert.notEqual(a1, b1);
  assert.notEqual(a1, a2Branch);
  assert.match(a1, /^[0-9a-f]{64}:1$/);
});

test('signIn validates OAuth state via BroadcastChannel/localStorage bridge and cleans up bridge key', async () => {
  const { createDriveController } = loadDriveModule();
  const storage = makeMemoryStorage();
  const sessionStore = makeMemoryStorage();
  const win = makeEmitter();
  const doc = { ...makeEmitter(), hidden: false };
  const channels = [];
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      channels.push(this);
    }
    postMessage(data) {
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name) ch.onmessage?.({ data });
      }
    }
    close() {}
  }

  let openedUrl = '';
  const ctrl = createDriveController({
    storage,
    sessionStore,
    win,
    doc,
    BroadcastChannelCtor: FakeBroadcastChannel,
    authBridgeUrl: 'https://lienzosbolivia.github.io/Agarsito-/drive-auth.html',
    openWindow: url => { openedUrl = url; return { closed: false }; },
    now: () => 1000000,
  });

  ctrl.updateConfig({ clientId: 'test-client.apps.googleusercontent.com' });

  // First test mismatched state rejection
  const pBad = ctrl.signIn();
  const badState = new URL(openedUrl).searchParams.get('state');
  storage.setItem('agarsito.drive.authBridge', JSON.stringify({
    type: 'agarsito-drive-auth', ok: true, state: 'wrong-state', accessToken: 'bad', expiresAt: 2000000,
  }));
  win.emit('storage', { key: 'agarsito.drive.authBridge', newValue: storage.getItem('agarsito.drive.authBridge') });
  await assert.rejects(pBad, /no coincide/);
  assert.equal(storage.getItem('agarsito.drive.authBridge'), null);
  assert.ok(badState);

  // Valid login via BroadcastChannel
  const pOk = ctrl.signIn();
  const goodState = new URL(openedUrl).searchParams.get('state');
  const sender = new FakeBroadcastChannel('agarsito-drive-auth');
  sender.postMessage({
    type: 'agarsito-drive-auth',
    ok: true,
    state: goodState,
    accessToken: 'tok_5tb_123',
    expiresAt: 1000000 + 3600000,
    email: 'cuenta5tb@gmail.com',
  });
  const sess = await pOk;
  assert.equal(sess.email, 'cuenta5tb@gmail.com');
  assert.equal(ctrl.isSignedIn(), true);
  assert.equal(ctrl.getSession().accessToken, 'tok_5tb_123');
});

test('ensureBranchFolders creates root and 3 subfolders, uploadBlob handles resumable upload, progress, duplicates, 404 retry, and 401 expiry', async () => {
  const { createDriveController } = loadDriveModule();
  const storage = makeMemoryStorage();
  const sessionStore = makeMemoryStorage();
  sessionStore.setItem('agarsito.drive.session.v1', JSON.stringify({
    accessToken: 'tok_abc',
    expiresAt: 9999999999999,
    email: '5tb@gmail.com',
    scope: 'https://www.googleapis.com/auth/drive.file',
  }));

  const calls = [];
  const createdFolders = [];
  let force404Once = false;
  let force401 = false;
  let uploadCounter = 0;

  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body, headers: opts.headers || {} });
    if (force401) return makeJsonResponse(401, { error: { message: 'Invalid Credentials' } });

    if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
      if ((opts.method || 'GET') === 'GET') {
        return makeJsonResponse(200, { files: [] });
      }
      const parsed = JSON.parse(opts.body);
      const id = 'folder_' + (createdFolders.length + 1);
      createdFolders.push({ id, ...parsed });
      return makeJsonResponse(200, { id, name: parsed.name });
    }

    if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable')) {
      if (force404Once) {
        force404Once = false;
        return makeJsonResponse(404, { error: { message: 'Folder not found' } });
      }
      uploadCounter++;
      return makeJsonResponse(200, {}, { Location: `https://upload.example/session/${uploadCounter}` });
    }

    throw Error('Unexpected fetch URL: ' + url);
  };

  const progressSeen = [];
  const putCalls = [];
  const xhrFactory = () => ({
    upload: {},
    status: 200,
    responseText: '',
    open(method, url) { this.method = method; this.url = url; },
    setRequestHeader(k, v) { this.hdr = { ...this.hdr, [k]: v }; },
    send(blob) {
      putCalls.push({ method: this.method, url: this.url, size: blob.size, type: blob.type });
      this.upload.onprogress?.({ lengthComputable: true, loaded: Math.ceil(blob.size / 2), total: blob.size });
      this.upload.onprogress?.({ lengthComputable: true, loaded: blob.size, total: blob.size });
      this.responseText = JSON.stringify({ id: `file_${putCalls.length}`, name: 'uploaded.png' });
      this.onload?.();
    },
  });

  const ctrl = createDriveController({
    storage,
    sessionStore,
    fetchImpl,
    xhrFactory,
    now: () => 1700000000000,
  });

  const blob = makeBlob([10, 20, 30, 40], 'image/png');
  const first = await ctrl.uploadBlob({
    blob,
    meshNumber: '1',
    originalName: 'cliente.png',
    formatLabel: '50 × 60 cm',
    cleanOfMesh: true,
    skipIfDuplicate: true,
    onProgress: p => progressSeen.push(p),
  });

  assert.equal(first.skipped, false);
  assert.equal(first.branch.name, 'Santa Cruz');
  assert.deepEqual(progressSeen, [50, 100]);
  assert.equal(createdFolders.length, 4);
  assert.equal(createdFolders[0].name, 'Agarsito Diseños');
  assert.deepEqual(createdFolders.slice(1).map(f => f.name), ['Santa Cruz', 'La Paz', 'Cochabamba']);
  assert.equal(putCalls.length, 1);

  // Duplicate upload skipped when skipIfDuplicate is true
  const dup = await ctrl.uploadBlob({ blob, meshNumber: '1', skipIfDuplicate: true });
  assert.equal(dup.skipped, true);
  assert.equal(putCalls.length, 1);

  // 404 on cached folder clears cache, recreates folders, and retries upload automatically
  force404Once = true;
  const retried = await ctrl.uploadBlob({ blob: makeBlob([99, 88, 77]), meshNumber: '2', skipIfDuplicate: true });
  assert.equal(retried.skipped, false);
  assert.equal(retried.branch.name, 'La Paz');
  assert.equal(putCalls.length, 2);
  assert.equal(createdFolders.length, 8);

  // 401 clears expired session cleanly
  force401 = true;
  await assert.rejects(
    ctrl.uploadBlob({ blob: makeBlob([5, 6, 7]), meshNumber: '3' }),
    /expiró/,
  );
  assert.equal(ctrl.isSignedIn(), false);
});
