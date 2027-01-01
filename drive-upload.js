// Google Drive OAuth 2.0 + 3-branch auto-folder resumable upload controller.
// Excluded from COOP/COEP issues by delegating OAuth to standalone drive-auth.html.
const DRIVE_BRANCHES = Object.freeze({
  '1': Object.freeze({ number: '1', name: 'Santa Cruz', short: 'SCZ' }),
  '2': Object.freeze({ number: '2', name: 'La Paz', short: 'LPZ' }),
  '3': Object.freeze({ number: '3', name: 'Cochabamba', short: 'CBBA' }),
});

const DRIVE_ROOT_FOLDER_NAME = 'Agarsito Diseños';
const DRIVE_CONFIG_KEY = 'agarsito.drive.config.v1';
const DRIVE_SESSION_KEY = 'agarsito.drive.session.v1';
const DRIVE_UPLOADED_KEY = 'agarsito.drive.uploaded.v1';
const DRIVE_CHANNEL_NAME = 'agarsito-drive-auth';
const DRIVE_BRIDGE_KEY = 'agarsito.drive.authBridge';

function resolveDriveBranch(meshNumber) {
  const key = String(meshNumber ?? '').trim();
  return DRIVE_BRANCHES[key] || null;
}

function buildDriveFileName({
  branch,
  originalName = 'diseno',
  formatLabel = '',
  cleanOfMesh = false,
  mimeType = 'image/png',
  now = new Date(),
} = {}) {
  const b = typeof branch === 'string' ? resolveDriveBranch(branch) : branch;
  const prefix = b?.short || 'DRV';
  const pad = n => String(n).padStart(2, '0');
  const d = now instanceof Date ? now : new Date(now);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

  const rawName = String(originalName || 'diseno').replace(/\.[^.\/\\]+$/, '');
  const safeBase = rawName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36) || 'diseno';

  const rawFmt = String(formatLabel || '').trim();
  const safeFmt = rawFmt && rawFmt.toLowerCase() !== 'original'
    ? rawFmt
        .toLowerCase()
        .replace(/×/g, 'x')
        .replace(/\s+/g, '')
        .replace(/[^a-z0-9x.-]+/g, '')
    : '';

  const extMap = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/avif': 'avif',
  };
  const ext = extMap[String(mimeType || '').toLowerCase()] || 'png';
  const parts = [prefix, stamp];
  if (safeFmt) parts.push(safeFmt);
  parts.push(safeBase);
  return `${parts.join('_')}.${ext}`;
}

async function blobSignature(blob, branchNumber) {
  const branchKey = String(branchNumber ?? '').trim();
  if (!blob) return '';
  try {
    const subtle = typeof crypto !== 'undefined' ? crypto.subtle : null;
    if (subtle?.digest && typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      const digest = await subtle.digest('SHA-256', buf);
      const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      return `${hex}:${branchKey}`;
    }
  } catch {}
  return `${blob.size || 0}:${blob.type || ''}:${branchKey}`;
}

function escapeDriveQueryValue(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function createDriveController({
  fetchImpl = typeof fetch === 'function' ? (...args) => fetch(...args) : null,
  xhrFactory = typeof XMLHttpRequest === 'function' ? () => new XMLHttpRequest() : null,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  sessionStore = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  openWindow = typeof window !== 'undefined' ? (...args) => window.open(...args) : null,
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
  BroadcastChannelCtor = typeof BroadcastChannel === 'function' ? BroadcastChannel : null,
  authBridgeUrl = '',
  onChange = () => {},
  now = () => Date.now(),
  maxUploadedHistory = 40,
} = {}) {
  const defaultConfig = () => ({
    clientId: '',
    rootFolderId: '',
    folders: { '1': '', '2': '', '3': '' },
    manualScope: false,
    autoUploadOnMeshDownload: true,
  });

  function loadJson(store, key, fallback) {
    try {
      const raw = store?.getItem?.(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(store, key, value) {
    try {
      store?.setItem?.(key, JSON.stringify(value));
    } catch {}
  }

  let config = (() => {
    const saved = loadJson(storage, DRIVE_CONFIG_KEY, null);
    const base = defaultConfig();
    if (!saved || typeof saved !== 'object') return base;
    return {
      clientId: String(saved.clientId || '').trim(),
      rootFolderId: String(saved.rootFolderId || '').trim(),
      folders: {
        '1': String(saved.folders?.['1'] || '').trim(),
        '2': String(saved.folders?.['2'] || '').trim(),
        '3': String(saved.folders?.['3'] || '').trim(),
      },
      manualScope: Boolean(saved.manualScope),
      autoUploadOnMeshDownload: saved.autoUploadOnMeshDownload !== false,
    };
  })();

  let session = (() => {
    const saved = loadJson(sessionStore, DRIVE_SESSION_KEY, null);
    if (!saved || typeof saved !== 'object') {
      return { accessToken: '', expiresAt: 0, email: '', scope: '' };
    }
    return {
      accessToken: String(saved.accessToken || ''),
      expiresAt: Number(saved.expiresAt) || 0,
      email: String(saved.email || ''),
      scope: String(saved.scope || ''),
    };
  })();

  const uploadedList = (() => {
    const saved = loadJson(sessionStore, DRIVE_UPLOADED_KEY, []);
    return Array.isArray(saved) ? saved.filter(v => typeof v === 'string').slice(-maxUploadedHistory) : [];
  })();
  const uploadedSet = new Set(uploadedList);

  function persistConfig() {
    saveJson(storage, DRIVE_CONFIG_KEY, config);
  }

  function persistSession() {
    if (session.accessToken) saveJson(sessionStore, DRIVE_SESSION_KEY, session);
    else {
      try { sessionStore?.removeItem?.(DRIVE_SESSION_KEY); } catch {}
    }
  }

  function persistUploaded() {
    saveJson(sessionStore, DRIVE_UPLOADED_KEY, uploadedList);
  }

  function getConfig() {
    return {
      ...config,
      folders: { ...config.folders },
    };
  }

  function updateConfig(patch = {}) {
    const nextFolders = {
      '1': patch.folders && '1' in patch.folders ? String(patch.folders['1'] || '').trim() : config.folders['1'],
      '2': patch.folders && '2' in patch.folders ? String(patch.folders['2'] || '').trim() : config.folders['2'],
      '3': patch.folders && '3' in patch.folders ? String(patch.folders['3'] || '').trim() : config.folders['3'],
    };
    config = {
      clientId: 'clientId' in patch ? String(patch.clientId || '').trim() : config.clientId,
      rootFolderId: 'rootFolderId' in patch ? String(patch.rootFolderId || '').trim() : config.rootFolderId,
      folders: nextFolders,
      manualScope: 'manualScope' in patch ? Boolean(patch.manualScope) : config.manualScope,
      autoUploadOnMeshDownload: 'autoUploadOnMeshDownload' in patch ? Boolean(patch.autoUploadOnMeshDownload) : config.autoUploadOnMeshDownload,
    };
    persistConfig();
    onChange(getState());
    return getConfig();
  }

  function getRedirectUri() {
    if (authBridgeUrl) return authBridgeUrl;
    if (typeof location !== 'undefined' && location.href) {
      return new URL('./drive-auth.html', location.href).href;
    }
    return './drive-auth.html';
  }

  function getScope() {
    return (config.manualScope ? 'https://www.googleapis.com/auth/drive' : 'https://www.googleapis.com/auth/drive.file')
      + ' https://www.googleapis.com/auth/userinfo.email';
  }

  function isSignedIn() {
    return Boolean(session.accessToken && session.expiresAt > now() + 30000);
  }

  function getSession() {
    return isSignedIn() ? { ...session } : { accessToken: '', expiresAt: 0, email: '', scope: '' };
  }

  function getState() {
    return {
      signedIn: isSignedIn(),
      email: isSignedIn() ? session.email : '',
      expiresAt: isSignedIn() ? session.expiresAt : 0,
      config: getConfig(),
      redirectUri: getRedirectUri(),
      scope: getScope(),
    };
  }

  function hasUploadedSignature(sig) {
    return Boolean(sig && uploadedSet.has(sig));
  }

  function markUploadedSignature(sig) {
    if (!sig) return;
    if (uploadedSet.has(sig)) return;
    uploadedSet.add(sig);
    uploadedList.push(sig);
    while (uploadedList.length > maxUploadedHistory) {
      const removed = uploadedList.shift();
      uploadedSet.delete(removed);
    }
    persistUploaded();
    onChange(getState());
  }

  function clearCachedFolders() {
    config = {
      ...config,
      rootFolderId: '',
      folders: { '1': '', '2': '', '3': '' },
    };
    persistConfig();
    onChange(getState());
  }

  function clearSession() {
    session = { accessToken: '', expiresAt: 0, email: '', scope: '' };
    persistSession();
    onChange(getState());
  }

  async function signOut() {
    const token = session.accessToken;
    clearSession();
    if (token && fetchImpl) {
      try {
        await fetchImpl('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), {
          method: 'POST',
        });
      } catch {}
    }
  }

  function randomState() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    return String(now()) + '-' + Math.random().toString(36).slice(2);
  }

  function signIn(loginHint = '') {
    if (!config.clientId) {
      return Promise.reject(Error('Pegá tu Client ID de Google Cloud para conectar Google Drive.'));
    }
    if (!openWindow) {
      return Promise.reject(Error('Este navegador no permite abrir la ventana de inicio de sesión.'));
    }
    const state = randomState();
    const params = new URLSearchParams({
      client_id: config.clientId,
      scope: getScope(),
      state,
    });
    if (loginHint) params.set('login_hint', loginHint);
    const bridgeHref = getRedirectUri() + '?' + params.toString();

    return new Promise((resolve, reject) => {
      let settled = false;
      let channel = null;
      let timer = null;

      function cleanup() {
        if (timer != null && typeof clearTimeout === 'function') clearTimeout(timer);
        try { channel?.close?.(); } catch {}
        win?.removeEventListener?.('storage', onStorage);
        win?.removeEventListener?.('focus', checkBridge);
        doc?.removeEventListener?.('visibilitychange', onVisibility);
        try { storage?.removeItem?.(DRIVE_BRIDGE_KEY); } catch {}
      }

      function handlePayload(raw) {
        if (settled) return;
        let payload = raw;
        if (typeof payload === 'string') {
          try { payload = JSON.parse(payload); } catch { return; }
        }
        if (!payload || payload.type !== DRIVE_CHANNEL_NAME) return;
        // Clear bridge immediately once seen.
        try { storage?.removeItem?.(DRIVE_BRIDGE_KEY); } catch {}
        if (payload.state !== state) {
          settled = true;
          cleanup();
          reject(Error('La respuesta de inicio de sesión no coincide con la solicitud.'));
          return;
        }
        settled = true;
        cleanup();
        if (!payload.ok || !payload.accessToken) {
          reject(Error(payload.error || 'No se pudo iniciar sesión en Google Drive.'));
          return;
        }
        session = {
          accessToken: String(payload.accessToken),
          expiresAt: Number(payload.expiresAt) || (now() + 3600000),
          email: String(payload.email || ''),
          scope: String(payload.scope || getScope()),
        };
        persistSession();
        onChange(getState());
        resolve({ ...session });
      }

      function onStorage(event) {
        if (event?.key === DRIVE_BRIDGE_KEY && event.newValue) {
          handlePayload(event.newValue);
        }
      }

      function checkBridge() {
        if (settled) return;
        try {
          const val = storage?.getItem?.(DRIVE_BRIDGE_KEY);
          if (val) handlePayload(val);
        } catch {}
      }

      function onVisibility() {
        if (!doc?.hidden) checkBridge();
      }

      if (BroadcastChannelCtor) {
        try {
          channel = new BroadcastChannelCtor(DRIVE_CHANNEL_NAME);
          channel.onmessage = event => handlePayload(event?.data);
        } catch {}
      }
      win?.addEventListener?.('storage', onStorage);
      win?.addEventListener?.('focus', checkBridge);
      doc?.addEventListener?.('visibilitychange', onVisibility);

      try { storage?.removeItem?.(DRIVE_BRIDGE_KEY); } catch {}
      const popup = openWindow(bridgeHref, 'agarsito_drive_auth', 'width=500,height=680');
      if (!popup) {
        settled = true;
        cleanup();
        reject(Error('El navegador bloqueó la ventana de inicio de sesión. Permití ventanas emergentes e intentá de nuevo.'));
        return;
      }

      if (typeof setTimeout === 'function') {
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(Error('El inicio de sesión de Google Drive superó el tiempo de espera.'));
        }, 180000);
      }
    });
  }

  async function apiJson(url, options = {}) {
    if (!isSignedIn()) {
      throw Error('Iniciá sesión en Google Drive primero.');
    }
    const headers = {
      Authorization: 'Bearer ' + session.accessToken,
      ...(options.headers || {}),
    };
    const res = await fetchImpl(url, { ...options, headers });
    if (res.status === 401) {
      clearSession();
      throw Error('La sesión de Google Drive expiró. Volvé a iniciar sesión.');
    }
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json();
        detail = body?.error?.message || '';
      } catch {}
      const err = Error(detail || `Error de Google Drive (HTTP ${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function findOrCreateFolder(name, parentId = '') {
    const clauses = [
      `mimeType='application/vnd.google-apps.folder'`,
      `name='${escapeDriveQueryValue(name)}'`,
      `trashed=false`,
    ];
    if (parentId) clauses.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
    const q = clauses.join(' and ');
    const listUrl = 'https://www.googleapis.com/drive/v3/files?' + new URLSearchParams({
      q,
      fields: 'files(id,name)',
      pageSize: '5',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    }).toString();
    const listed = await apiJson(listUrl);
    if (listed?.files?.length && listed.files[0].id) {
      return listed.files[0].id;
    }
    const body = {
      name,
      mimeType: 'application/vnd.google-apps.folder',
    };
    if (parentId) body.parents = [parentId];
    const created = await apiJson('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body),
    });
    if (!created?.id) throw Error(`No se pudo crear la carpeta "${name}" en Drive.`);
    return created.id;
  }

  async function ensureBranchFolders(branchNumber) {
    if (!isSignedIn()) throw Error('Iniciá sesión en Google Drive primero.');
    const targetKey = branchNumber != null && String(branchNumber).trim() ? String(branchNumber).trim() : '';
    if (targetKey && config.folders[targetKey]) {
      return {
        rootFolderId: config.rootFolderId,
        folderId: config.folders[targetKey],
        folders: { ...config.folders },
      };
    }

    let rootFolderId = config.rootFolderId;
    if (!rootFolderId) {
      rootFolderId = await findOrCreateFolder(DRIVE_ROOT_FOLDER_NAME);
    }

    const nextFolders = { ...config.folders };
    for (const key of ['1', '2', '3']) {
      if (!nextFolders[key]) {
        nextFolders[key] = await findOrCreateFolder(DRIVE_BRANCHES[key].name, rootFolderId);
      }
    }

    config = { ...config, rootFolderId, folders: nextFolders };
    persistConfig();
    onChange(getState());

    return {
      rootFolderId,
      folderId: targetKey ? nextFolders[targetKey] : rootFolderId,
      folders: { ...nextFolders },
    };
  }

  async function startResumableSession(folderId, fileName, blob) {
    const res = await fetchImpl('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + session.accessToken,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': blob.type || 'image/png',
        'X-Upload-Content-Length': String(blob.size || 0),
      },
      body: JSON.stringify({ name: fileName, parents: [folderId] }),
    });
    if (res.status === 401) {
      clearSession();
      throw Error('La sesión de Google Drive expiró. Volvé a iniciar sesión.');
    }
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json();
        detail = body?.error?.message || '';
      } catch {}
      const err = Error(detail || `No se pudo iniciar la subida a Drive (HTTP ${res.status}).`);
      err.status = res.status;
      throw err;
    }
    const location = res.headers?.get?.('Location') || res.headers?.get?.('location') || '';
    if (!location) throw Error('Google Drive no devolvió la URL de subida resumable.');
    return location;
  }

  function putResumableBinary(uploadUrl, blob, onProgress) {
    if (xhrFactory) {
      return new Promise((resolve, reject) => {
        const xhr = xhrFactory();
        xhr.open('PUT', uploadUrl, true);
        xhr.setRequestHeader('Content-Type', blob.type || 'image/png');
        if (xhr.upload && typeof onProgress === 'function') {
          xhr.upload.onprogress = event => {
            if (event?.lengthComputable && event.total > 0) {
              onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
            }
          };
        }
        xhr.onload = () => {
          if (xhr.status === 401) {
            clearSession();
            reject(Error('La sesión de Google Drive expiró. Volvé a iniciar sesión.'));
            return;
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              resolve(xhr.responseText ? JSON.parse(xhr.responseText) : {});
            } catch {
              resolve({});
            }
            return;
          }
          const err = Error(`Falló la subida a Drive (HTTP ${xhr.status}).`);
          err.status = xhr.status;
          reject(err);
        };
        xhr.onerror = () => reject(Error('Error de red al subir el diseño a Google Drive.'));
        xhr.onabort = () => reject(Error('Subida cancelada.'));
        xhr.send(blob);
      });
    }
    return fetchImpl(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': blob.type || 'image/png' },
      body: blob,
    }).then(async res => {
      if (res.status === 401) {
        clearSession();
        throw Error('La sesión de Google Drive expiró. Volvé a iniciar sesión.');
      }
      if (!res.ok) {
        const err = Error(`Falló la subida a Drive (HTTP ${res.status}).`);
        err.status = res.status;
        throw err;
      }
      if (typeof onProgress === 'function') onProgress(100);
      return res.json().catch(() => ({}));
    });
  }

  async function uploadBlob({
    blob,
    meshNumber,
    originalName = 'diseno',
    formatLabel = '',
    cleanOfMesh = false,
    onProgress,
    skipIfDuplicate = false,
  } = {}) {
    const branch = resolveDriveBranch(meshNumber);
    if (!branch) {
      throw Error('Elegí 1 (Santa Cruz), 2 (La Paz) o 3 (Cochabamba) en la casilla de Malla.');
    }
    if (!blob) throw Error('No hay imagen para subir a Drive.');
    if (!isSignedIn()) {
      throw Error('Iniciá sesión en Google Drive para subir el diseño.');
    }

    const signature = await blobSignature(blob, branch.number);
    if (skipIfDuplicate && hasUploadedSignature(signature)) {
      return { skipped: true, branch, signature };
    }

    const fileName = buildDriveFileName({
      branch,
      originalName,
      formatLabel,
      cleanOfMesh,
      mimeType: blob.type || 'image/png',
      now: new Date(now()),
    });

    const runAttempt = async allowRetry404 => {
      const { folderId } = await ensureBranchFolders(branch.number);
      let uploadUrl;
      try {
        uploadUrl = await startResumableSession(folderId, fileName, blob);
      } catch (err) {
        if (err?.status === 404 && allowRetry404 && !config.manualScope) {
          clearCachedFolders();
          return runAttempt(false);
        }
        throw err;
      }
      const created = await putResumableBinary(uploadUrl, blob, onProgress);
      return created;
    };

    const created = await runAttempt(true);
    markUploadedSignature(signature);
    const id = created?.id || '';
    return {
      skipped: false,
      id,
      name: created?.name || fileName,
      webViewLink: id ? `https://drive.google.com/file/d/${id}/view` : '',
      branch,
      signature,
    };
  }

  return {
    getConfig,
    updateConfig,
    getRedirectUri,
    getScope,
    getSession,
    getState,
    isSignedIn,
    signIn,
    signOut,
    ensureBranchFolders,
    clearCachedFolders,
    hasUploadedSignature,
    markUploadedSignature,
    uploadBlob,
  };
}

globalThis.DRIVE_BRANCHES = DRIVE_BRANCHES;
globalThis.resolveDriveBranch = resolveDriveBranch;
globalThis.buildDriveFileName = buildDriveFileName;
globalThis.blobSignature = blobSignature;
globalThis.createDriveController = createDriveController;
