const QUEUE_KEY = 'octo-industries.cloud-save-queue';
const ACCOUNT_KEY = 'octo-industries.customer-session';

function readJson(storage, key, fallback) {
  try {
    const value = storage?.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch { return fallback; }
}

function writeJson(storage, key, value) {
  try { storage?.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

function fallbackDigest(value) {
  let hash = 2166136261;
  const text = JSON.stringify(value);
  for (const character of text) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `sha256-${(hash >>> 0).toString(16).padStart(8, '0').repeat(8)}`;
}

async function digest(value, cryptoObject) {
  const text = JSON.stringify(value);
  if (cryptoObject?.subtle?.digest && typeof TextEncoder === 'function') {
    const bytes = await cryptoObject.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return `sha256-${[...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }
  return fallbackDigest(value);
}

export function createCloudSaveService(config, auth, options = {}) {
  const storage = options.storage || globalThis.localStorage;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const cryptoObject = options.cryptoObject || globalThis.crypto;
  let queue = readJson(storage, QUEUE_KEY, []);
  if (!Array.isArray(queue)) queue = [];

  function session() {
    return auth.getSession();
  }

  function headers(accessToken) {
    return {
      apikey: config.anonKey || '',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  function persistQueue() {
    writeJson(storage, QUEUE_KEY, queue);
  }

  function randomOperationId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
      const value = Math.floor(Math.random() * 16);
      return character === 'x' ? value.toString(16) : ((value & 3) | 8).toString(16);
    });
  }

  async function mergeSave(gameId, slotId, payload, saveVersion = 1, operationId = randomOperationId(), expectedRevision = null) {
    const active = session();
    if (!active?.accessToken) throw new Error('Sign in required.');
    if (gameId !== 'b-cubed') throw new Error('Cloud saves are not enabled for this game.');
    if (typeof payload !== 'object' || payload === null) throw new Error('Invalid save payload.');
    const payloadHash = await digest(payload, cryptoObject);
    const response = await fetchImpl(`${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/merge_player_save`, {
      method: 'POST',
      headers: headers(active.accessToken),
      body: JSON.stringify({
        p_game_id: gameId,
        p_slot_id: slotId,
        p_save_version: saveVersion,
        p_payload: payload,
        p_payload_hash: payloadHash,
        p_operation_id: operationId,
        p_expected_revision: expectedRevision,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || `Cloud save failed (${response.status}).`);
    return data;
  }

  async function loadSave(gameId, slotId = 'default') {
    const active = session();
    if (!active?.accessToken) return null;
    const params = new URLSearchParams({ game_id: `eq.${gameId}`, slot_id: `eq.${slotId}`, select: '*' });
    const response = await fetchImpl(`${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1/player_game_saves?${params}`, {
      headers: headers(active.accessToken),
    });
    if (!response.ok) throw new Error(`Cloud load failed (${response.status}).`);
    const rows = await response.json();
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function listBackups(gameId, slotId = 'default') {
    const active = session();
    if (!active?.accessToken) return [];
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
    if (!response.ok) throw new Error(`Cloud backup load failed (${response.status}).`);
    const rows = await response.json();
    return Array.isArray(rows) ? rows : [];
  }

  function enqueue(gameId, slotId, payload, saveVersion = 1) {
    const active = session();
    const operationId = randomOperationId();
    queue = [...queue.filter((item) => item.userId !== active?.user?.id || item.gameId !== gameId || item.slotId !== slotId),
      { operationId, userId: active?.user?.id || '', gameId, slotId, payload, saveVersion, createdAt: Date.now() }];
    persistQueue();
    return operationId;
  }

  async function flush() {
    const active = session();
    if (!active?.accessToken) return { flushed: 0, pending: queue.length };
    let flushed = 0;
    for (const item of [...queue]) {
      if (item.userId !== active.user?.id) continue;
      try {
        await mergeSave(item.gameId, item.slotId, item.payload, item.saveVersion, item.operationId);
        queue = queue.filter((entry) => entry.operationId !== item.operationId);
        flushed += 1;
        persistQueue();
      } catch (error) {
        if (!navigator.onLine) break;
        return { flushed, pending: queue.length, error };
      }
    }
    return { flushed, pending: queue.length };
  }

  async function save(gameId, slotId, payload, saveVersion = 1) {
    if (!session()?.accessToken) return { status: 'local-only' };
    try {
      const result = await mergeSave(gameId, slotId, payload, saveVersion);
      return { status: 'synced', result };
    } catch (error) {
      enqueue(gameId, slotId, payload, saveVersion);
      return { status: 'queued', error };
    }
  }

  function pendingCount() {
    const active = session();
    return queue.filter((item) => item.userId === active?.user?.id).length;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => { void flush(); });
  }

  return { mergeSave, loadSave, listBackups, save, flush, enqueue, pendingCount };
}
