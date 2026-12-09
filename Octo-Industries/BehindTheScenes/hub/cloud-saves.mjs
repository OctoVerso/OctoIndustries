const QUEUE_KEY = 'octo-industries.cloud-save-queue';
const QUEUE_DB = 'octo-industries-cloud-queue';
const QUEUE_STORE = 'operations';
const MAX_SLOT_LENGTH = 64;
const MAX_PAYLOAD_BYTES = 65_536;

function stableValue(value) {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableValue(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validPayload(gameId, payload, saveVersion) {
  if (gameId !== 'b-cubed' || saveVersion !== 1 || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Unsupported or invalid cloud save.');
  }
  const allowed = new Set(['format', 'times', 'music', 'sound']);
  if (Object.keys(payload).some((key) => !allowed.has(key))
    || payload.format !== 'b-cubed-save'
    || !Array.isArray(payload.times)
    || payload.times.length !== 30
    || payload.times.some((value) => !Number.isInteger(value) || value < -1 || value > 86_400)
    || ('music' in payload && typeof payload.music !== 'boolean')
    || ('sound' in payload && typeof payload.sound !== 'boolean')) {
    throw new Error('B-Cubed saves require 30 integer times in range, the -1 sentinel, and valid preferences.');
  }
  if (new TextEncoder().encode(stableValue(payload)).byteLength > MAX_PAYLOAD_BYTES) {
    throw new Error('Cloud save exceeds the maximum payload size.');
  }
  return payload;
}

function mergeProgress(previous, next) {
  if (!previous) return next;
  const times = next.times.map((time, index) => {
    const oldTime = previous.times[index];
    if (time < 0) return oldTime;
    if (oldTime < 0) return time;
    return Math.min(time, oldTime);
  });
  return { ...previous, ...next, times };
}

function createQueueStore(storage, indexedDBRef) {
  let databasePromise;
  function openDatabase() {
    if (!indexedDBRef) return Promise.resolve(null);
    if (!databasePromise) {
      databasePromise = new Promise((resolve, reject) => {
        const request = indexedDBRef.open(QUEUE_DB, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(QUEUE_STORE)) {
            request.result.createObjectStore(QUEUE_STORE, { keyPath: 'operationId' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('Could not open offline save queue.'));
      });
    }
    return databasePromise;
  }

  async function idbRequest(mode, operation) {
    const db = await openDatabase();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(QUEUE_STORE, mode);
      const store = transaction.objectStore(QUEUE_STORE);
      const request = operation(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Offline save queue operation failed.'));
      transaction.onabort = () => reject(transaction.error || new Error('Offline save queue transaction was aborted.'));
    });
  }

  function readFallback() {
    try {
      const parsed = JSON.parse(storage?.getItem(QUEUE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      throw new Error(`Could not read the offline save queue: ${error.message}`);
    }
  }

  function writeFallback(queue) {
    try {
      if (!storage) throw new Error('Browser storage is unavailable.');
      storage.setItem(QUEUE_KEY, JSON.stringify(queue));
    } catch (error) {
      throw new Error(`Could not persist the offline save queue: ${error.message}`);
    }
  }

  return {
    async list() {
      let indexedEntries = [];
      try {
        const entries = await idbRequest('readonly', (store) => store.getAll());
        if (entries) indexedEntries = entries;
      } catch {
        // The fallback queue remains readable when IndexedDB is unavailable.
      }
      const byId = new Map(indexedEntries.map((entry) => [entry.operationId, entry]));
      for (const entry of readFallback()) {
        if (!byId.has(entry.operationId)) byId.set(entry.operationId, entry);
      }
      return [...byId.values()];
    },
    async put(item) {
      try {
        if (await openDatabase()) {
          await idbRequest('readwrite', (store) => store.put(item));
          return;
        }
      } catch {
        // Fall through and report a failure if the fallback cannot persist the operation.
      }
      const queue = readFallback();
      writeFallback([...queue.filter((entry) => entry.operationId !== item.operationId), item]);
    },
    async remove(operationId) {
      try {
        if (await openDatabase()) {
          await idbRequest('readwrite', (store) => store.delete(operationId));
        }
      } catch {
        // Fall through to the localStorage fallback.
      }
      const fallback = readFallback().filter((entry) => entry.operationId !== operationId);
      if (storage) writeFallback(fallback);
    },
  };
}

function validateSlot(slotId) {
  if (typeof slotId !== 'string' || slotId.length > MAX_SLOT_LENGTH || !/^[a-z0-9][a-z0-9_-]*$/.test(slotId)) {
    throw new Error('Save slot must be 1-64 lowercase letters, numbers, underscores, or hyphens.');
  }
}

export function createCloudSaveService(config, auth, options = {}) {
  const storage = options.storage || globalThis.localStorage;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const cryptoObject = options.cryptoObject || globalThis.crypto;
  const queueStore = createQueueStore(storage, options.indexedDBRef ?? globalThis.indexedDB);
  const windowRef = options.windowRef || globalThis.window;
  let flushPromise = null;
  const saveChains = new Map();
  const lastPayloads = new Map();

  async function currentSession() {
    return auth.getValidSession ? auth.getValidSession() : auth.getSession();
  }

  function headers(accessToken) {
    return {
      apikey: config.anonKey || '',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  function operationId() {
    if (!cryptoObject?.randomUUID) throw new Error('Secure operation IDs are unavailable in this browser.');
    return cryptoObject.randomUUID();
  }

  async function digest(value) {
    if (!cryptoObject?.subtle?.digest || typeof TextEncoder !== 'function') {
      throw new Error('Secure SHA-256 support is required for cloud saves.');
    }
    const bytes = await cryptoObject.subtle.digest('SHA-256', new TextEncoder().encode(stableValue(value)));
    return `sha256-${[...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }

  function storedUserId() {
    try {
      return JSON.parse(storage?.getItem('octo-industries.customer-session') || 'null')?.user?.id || null;
    } catch {
      return null;
    }
  }

  function ensureCurrentAccount(userId, hadStoredSession) {
    if (auth.getSession()?.user?.id !== userId
      || (hadStoredSession && storedUserId() !== userId)
      || (!hadStoredSession && storedUserId() && storedUserId() !== userId)) {
      const error = new Error('Customer account changed while the save request was in progress.');
      error.name = 'AbortError';
      throw error;
    }
  }

  async function mergeSave(gameId, slotId, payload, saveVersion = 1, saveOperationId = operationId(), expectedRevision = null) {
    validateSlot(slotId);
    validPayload(gameId, payload, saveVersion);
    const active = await currentSession();
    if (!active?.accessToken || !active.user?.id) throw new Error('Sign in required.');
    const hadStoredSession = Boolean(storedUserId());
    ensureCurrentAccount(active.user.id, hadStoredSession);
    const payloadHash = await digest(payload);
    const response = await fetchImpl(`${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/merge_player_save`, {
      method: 'POST',
      headers: headers(active.accessToken),
      body: JSON.stringify({
        p_game_id: gameId,
        p_slot_id: slotId,
        p_save_version: saveVersion,
        p_payload: payload,
        p_payload_hash: payloadHash,
        p_operation_id: saveOperationId,
        p_expected_revision: expectedRevision,
      }),
    });
    const body = typeof response.text === 'function'
      ? await response.text()
      : JSON.stringify(await response.json().catch(() => ({})));
    let data;
    try { data = body ? JSON.parse(body) : {}; } catch { data = {}; }
    if (!response.ok) {
      const error = new Error(data.message || data.details || body.slice(0, 300) || `Cloud save failed (${response.status}).`);
      error.status = response.status;
      error.code = data.code || '';
      throw error;
    }
    ensureCurrentAccount(active.user.id, hadStoredSession);
    return data;
  }

  async function loadSave(gameId, slotId = 'default') {
    validateSlot(slotId);
    const active = await currentSession();
    if (!active?.accessToken || !active.user?.id) return null;
    const hadStoredSession = Boolean(storedUserId());
    const params = new URLSearchParams({ game_id: `eq.${gameId}`, slot_id: `eq.${slotId}`, select: '*' });
    const response = await fetchImpl(`${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1/player_game_saves?${params}`, {
      headers: headers(active.accessToken),
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Cloud load failed (${response.status}): ${body.slice(0, 300)}`);
    }
    const rows = await response.json();
    ensureCurrentAccount(active.user.id, hadStoredSession);
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function listBackups(gameId, slotId = 'default') {
    validateSlot(slotId);
    const active = await currentSession();
    if (!active?.accessToken || !active.user?.id) return [];
    const hadStoredSession = Boolean(storedUserId());
    const params = new URLSearchParams({
      game_id: `eq.${gameId}`,
      slot_id: `eq.${slotId}`,
      select: 'revision,save_version,payload,payload_hash,progress_summary,created_at',
      order: 'revision.desc',
      limit: '10',
    });
    const response = await fetchImpl(`${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1/player_save_revisions?${params}`, {
      headers: headers(active.accessToken),
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Cloud backup load failed (${response.status}): ${body.slice(0, 300)}`);
    }
    const rows = await response.json();
    ensureCurrentAccount(active.user.id, hadStoredSession);
    return Array.isArray(rows) ? rows : [];
  }

  async function enqueue(userId, gameId, slotId, payload, saveVersion = 1, saveOperationId = operationId()) {
    const valid = validPayload(gameId, payload, saveVersion);
    const queue = await queueStore.list();
    const previous = queue
      .filter((entry) => entry.userId === userId && entry.gameId === gameId && entry.slotId === slotId)
      .sort((left, right) => left.createdAt - right.createdAt)
      .at(-1);
    const monotonicPayload = mergeProgress(previous?.payload, valid);
    const item = {
      operationId: saveOperationId,
      userId,
      gameId,
      slotId,
      payload: monotonicPayload,
      saveVersion,
      createdAt: Date.now(),
      attempts: 0,
      retryAt: 0,
    };
    await queueStore.put(item);
    windowRef?.dispatchEvent?.(new CustomEvent('octo:cloud-save-status', {
      detail: { status: 'pending', userId, count: queue.length + 1 },
    }));
    return saveOperationId;
  }

  async function flush() {
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      const active = await currentSession();
      const items = (await queueStore.list())
        .filter((entry) => entry.userId === active?.user?.id)
        .sort((left, right) => left.createdAt - right.createdAt);
      if (!active?.accessToken || !active.user?.id) return { flushed: 0, pending: items.length };
      let flushed = 0;
      for (const item of items) {
        if (item.retryAt > Date.now()) continue;
        if (auth.getSession()?.user?.id !== active.user.id) break;
        try {
          const result = await mergeSave(item.gameId, item.slotId, item.payload, item.saveVersion, item.operationId);
          await queueStore.remove(item.operationId);
          flushed += 1;
          lastPayloads.set(`${item.userId}:${item.gameId}:${item.slotId}`, stableValue(result.payload || item.payload));
        } catch (error) {
          if (error.name === 'AbortError') break;
          const attempts = item.attempts + 1;
          await queueStore.put({
            ...item,
            attempts,
            retryAt: Date.now() + Math.min(300_000, 1000 * (2 ** Math.min(attempts, 8))),
          });
          windowRef?.dispatchEvent?.(new CustomEvent('octo:cloud-save-status', {
            detail: { status: 'failed', userId: item.userId, message: error.message },
          }));
          if (!globalThis.navigator?.onLine || error.status >= 500) break;
          return { flushed, pending: items.length - flushed, error };
        }
      }
      const remaining = (await queueStore.list()).filter((entry) => entry.userId === active.user.id).length;
      windowRef?.dispatchEvent?.(new CustomEvent('octo:cloud-save-status', {
        detail: { status: remaining ? 'pending' : 'synced', userId: active.user.id, count: remaining },
      }));
      return { flushed, pending: remaining };
    })().finally(() => { flushPromise = null; });
    return flushPromise;
  }

  async function save(gameId, slotId, payload, saveVersion = 1) {
    validateSlot(slotId);
    validPayload(gameId, payload, saveVersion);
    const active = await currentSession();
    if (!active?.accessToken || !active.user?.id) return { status: 'local-only' };
    const key = `${active.user.id}:${gameId}:${slotId}`;
    const value = stableValue(payload);
    if (lastPayloads.get(key) === value) return { status: 'unchanged' };
    const previous = saveChains.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      ensureCurrentAccount(active.user.id);
      const saveOperationId = operationId();
      try {
        const result = await mergeSave(gameId, slotId, payload, saveVersion, saveOperationId);
        lastPayloads.set(key, stableValue(result.payload || payload));
        return { status: 'synced', result };
      } catch (error) {
        if (error.name === 'AbortError') return { status: 'cancelled', error };
        try {
          await enqueue(active.user.id, gameId, slotId, payload, saveVersion, saveOperationId);
          return { status: 'queued', error };
        } catch (queueError) {
          windowRef?.dispatchEvent?.(new CustomEvent('octo:cloud-save-status', {
            detail: { status: 'failed', userId: active.user.id, message: queueError.message },
          }));
          return { status: 'failed', error: queueError, cause: error };
        }
      }
    }).finally(() => {
      if (saveChains.get(key) === current) saveChains.delete(key);
    });
    saveChains.set(key, current);
    return current;
  }

  async function pendingCount() {
    const active = await currentSession();
    if (!active?.user?.id) return 0;
    return (await queueStore.list()).filter((entry) => entry.userId === active.user.id).length;
  }

  windowRef?.addEventListener?.('online', () => { void flush(); });
  auth.onSessionChange?.((next) => {
    if (next?.user?.id) void flush();
  });

  return { mergeSave, loadSave, listBackups, save, flush, enqueue, pendingCount };
}
