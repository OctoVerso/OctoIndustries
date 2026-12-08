import { createCustomerAuth } from './customer-auth.mjs';
import { createCloudSaveService } from './cloud-saves.mjs';

const GAME_ID = 'b-cubed';
const SLOT_ID = 'default';
const SNAPSHOT_PREFIX = 'octo.bcubed.snapshot:';
const NATIVE_SAVE_PREFIX = 'octo.bcubed.save:';

function emptyPayload() {
  return { format: 'b-cubed-save', times: new Array(30).fill(-1) };
}

function makePayload() {
  const parsed = window.OctoBCubedSave?.capture();
  if (!Array.isArray(parsed)) throw new Error('B-Cubed native save integration is unavailable.');
  if (parsed.length !== 30
    || parsed.some((value) => !Number.isInteger(value) || value < -1 || value > 86_400)) {
    throw new Error('B-Cubed native progress is malformed and was not changed.');
  }
  const payload = {
    format: 'b-cubed-save',
    times: parsed,
  };
  for (const [field, key] of [['music', 'BCubed.music'], ['sound', 'BCubed.sound']]) {
    const preference = localStorage.getItem(key);
    if (preference === '0' || preference === '1') payload[field] = preference === '1';
  }
  return payload;
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function snapshotKey(ownerId) {
  return `${SNAPSHOT_PREFIX}${ownerId}`;
}

function validPayload(payload) {
  return payload && payload.format === 'b-cubed-save'
    && Array.isArray(payload.times) && payload.times.length === 30
    && payload.times.every((time) => Number.isInteger(time) && time >= -1 && time <= 86_400);
}

function applyPayload(payload) {
  if (!validPayload(payload)) throw new Error('Refusing to restore an invalid B-Cubed save.');
  window.__OCTO_BCUBED_RESTORING__ = true;
  try {
    if (!window.OctoBCubedSave?.restore(payload.times)) {
      throw new Error('B-Cubed runtime refused the cloud save restore.');
    }
    if (typeof payload.music === 'boolean') localStorage.setItem('BCubed.music', payload.music ? '1' : '0');
    if (typeof payload.sound === 'boolean') localStorage.setItem('BCubed.sound', payload.sound ? '1' : '0');
  } finally {
    window.__OCTO_BCUBED_RESTORING__ = false;
  }
}

function hasProgress(payload) {
  return payload.times.some((time) => time >= 0);
}

function mergePayload(localPayload, cloudPayload) {
  if (!localPayload) return cloudPayload;
  if (!cloudPayload) return localPayload;
  const times = localPayload.times.map((time, index) => {
    const cloudTime = cloudPayload.times[index];
    if (time < 0) return cloudTime;
    if (cloudTime < 0) return time;
    return Math.min(time, cloudTime);
  });
  return {
    format: 'b-cubed-save',
    times,
    ...(typeof localPayload.music === 'boolean' || typeof cloudPayload.music === 'boolean'
      ? { music: localPayload.music ?? cloudPayload.music }
      : {}),
    ...(typeof localPayload.sound === 'boolean' || typeof cloudPayload.sound === 'boolean'
      ? { sound: localPayload.sound ?? cloudPayload.sound }
      : {}),
  };
}

function showStatus(message, state = 'idle') {
  let node = document.querySelector('#octo-cloud-save-status');
  if (!node) {
    node = document.createElement('p');
    node.id = 'octo-cloud-save-status';
    node.setAttribute('role', 'status');
    node.style.cssText = 'position:fixed;z-index:10000;left:8px;bottom:8px;margin:0;padding:6px 9px;border-radius:6px;background:#071019;color:#fff;font:12px system-ui;max-width:90vw';
    document.body.append(node);
  }
  node.dataset.state = state;
  node.textContent = message;
  node.hidden = !message;
}

async function waitForNativeSaveBridge() {
  const ready = () => window.OctoBCubedSave?.capture()?.length === 30;
  if (ready()) return;
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearInterval(poll);
      clearTimeout(timeout);
      window.removeEventListener('octo:bcubed-save-ready', check);
    };
    const check = () => {
      if (!ready()) return;
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('B-Cubed native save integration did not become ready.'));
    }, 15_000);
    const poll = setInterval(check, 25);
    window.addEventListener('octo:bcubed-save-ready', check);
    check();
  });
}

async function start() {
  if (!window.__OCTO_BCUBED_STORAGE_ISOLATED__) {
    showStatus('Cloud saves are disabled: this browser cannot isolate B-Cubed account saves.', 'failed');
    return;
  }
  const config = window.OCTO_CONFIG;
  if (!config?.customerCloudSync) return;
  await waitForNativeSaveBridge();
  const auth = createCustomerAuth(config, {
    storage: window.localStorage,
    fetchImpl: fetch.bind(window),
    windowRef: window,
  });
  const cloud = createCloudSaveService(config, auth, {
    storage: window.localStorage,
    fetchImpl: fetch.bind(window),
    cryptoObject: crypto,
    indexedDBRef: window.indexedDB,
    windowRef: window,
  });

  let generation = 0;
  let timer = null;
  let lastSavedValue = '';
  let activeOwner = window.__OCTO_BCUBED_RUNTIME_OWNER__ || 'guest';
  let inFlight = Promise.resolve();

  function ownerFor(session) {
    return session?.user?.id ? `account:${session.user.id}` : 'guest';
  }

  function persistSnapshot(ownerId, payload) {
    localStorage.setItem(snapshotKey(ownerId), JSON.stringify(payload));
  }

  function readSnapshot(ownerId) {
    try {
      const raw = localStorage.getItem(snapshotKey(ownerId));
      if (raw === null) return null;
      const value = JSON.parse(raw);
      if (!validPayload(value)) throw new Error('Stored save does not match the supported B-Cubed format.');
      return value;
    } catch (error) {
      throw new Error(`Could not read the local B-Cubed save: ${error.message}`);
    }
  }

  function readNativeSave(ownerId) {
    const timesValue = localStorage.getItem(`${NATIVE_SAVE_PREFIX}${ownerId}:BCubed.times`);
    let times = new Array(30).fill(-1);
    if (timesValue !== null) {
      try { times = JSON.parse(timesValue); } catch (error) {
        throw new Error(`Could not read ${ownerId}'s B-Cubed progress: ${error.message}`);
      }
    }
    const payload = {
      format: 'b-cubed-save',
      times,
    };
    for (const [field, key] of [['music', 'BCubed.music'], ['sound', 'BCubed.sound']]) {
      const preference = localStorage.getItem(`${NATIVE_SAVE_PREFIX}${ownerId}:${key}`);
      if (preference === '0' || preference === '1') payload[field] = preference === '1';
    }
    if (!timesValue && payload.music === undefined && payload.sound === undefined) return null;
    if (!validPayload(payload)) throw new Error(`Stored ${ownerId} B-Cubed progress is invalid.`);
    return payload;
  }

  async function synchronize(capturedGeneration, ownerId, payload) {
    inFlight = inFlight.catch(() => {}).then(async () => {
      if (capturedGeneration !== generation || ownerId !== activeOwner) return;
      const session = await auth.getValidSession();
      if (!session?.user?.id || ownerId !== `account:${session.user.id}`) return;
      const result = await cloud.save(GAME_ID, SLOT_ID, payload, 1);
      if (capturedGeneration !== generation || ownerId !== activeOwner) return;
      if (result.status === 'synced') {
        const canonical = result.result?.payload;
        if (validPayload(canonical)) {
          if (stable(makePayload()) === stable(payload)) applyPayload(canonical);
          persistSnapshot(ownerId, canonical);
          lastSavedValue = stable(canonical);
        } else {
          persistSnapshot(ownerId, payload);
          lastSavedValue = stable(payload);
        }
        showStatus('Cloud save synced.', 'synced');
      } else if (result.status === 'queued') {
        persistSnapshot(ownerId, payload);
        showStatus('Cloud save pending; it will retry when online.', 'pending');
      } else if (result.status === 'failed') {
        showStatus(`Cloud save failed: ${result.error.message}`, 'failed');
      }
    }).catch((error) => {
      if (error.name !== 'AbortError') showStatus(`Cloud save failed: ${error.message}`, 'failed');
    });
    await inFlight;
  }

  function scheduleSave() {
    if (window.__OCTO_BCUBED_RESTORING__) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const session = auth.getSession();
      const ownerId = ownerFor(session);
      let payload;
      try { payload = makePayload(); } catch (error) {
        showStatus(error.message, 'failed');
        return;
      }
      const value = stable(payload);
      try {
        persistSnapshot(ownerId, payload);
      } catch (error) {
        showStatus(`Could not save local progress: ${error.message}`, 'failed');
        return;
      }
      if (!session?.user?.id || value === lastSavedValue) return;
      lastSavedValue = value;
      void synchronize(generation, ownerId, payload);
    }, 350);
  }

  async function activateOwner(session) {
    const ownerId = ownerFor(session);
    if (ownerId === activeOwner && lastSavedValue) return;
    if (ownerId !== activeOwner) {
      const previousPayload = readNativeSave(activeOwner) || makePayload();
      persistSnapshot(activeOwner, previousPayload);
    }
    generation += 1;
    const currentGeneration = generation;
    activeOwner = ownerId;
    lastSavedValue = '';

    let localPayload = readSnapshot(ownerId) || readNativeSave(ownerId);
    if (!session?.user?.id) {
      const guest = localPayload || emptyPayload();
      applyPayload(guest);
      persistSnapshot('guest', guest);
      lastSavedValue = stable(guest);
      showStatus('Guest save is stored on this device.', 'local');
      return;
    }

    let cloudSave = null;
    try {
      cloudSave = await cloud.loadSave(GAME_ID, SLOT_ID);
    } catch (error) {
      if (currentGeneration !== generation) return;
      const accountLocal = localPayload || emptyPayload();
      applyPayload(accountLocal);
      persistSnapshot(ownerId, accountLocal);
      lastSavedValue = stable(accountLocal);
      showStatus(`Offline account save loaded locally. Cloud sync pending: ${error.message}`, 'pending');
      return;
    }
    if (currentGeneration !== generation) return;

    if (!localPayload && !cloudSave) {
      const guestPayload = readSnapshot('guest') || readNativeSave('guest') || emptyPayload();
      if (hasProgress(guestPayload) && window.confirm('Import this browser’s guest B-Cubed progress into the signed-in account? Guest progress stays on this device.')) {
        localPayload = guestPayload;
        applyPayload(localPayload);
        persistSnapshot(ownerId, localPayload);
      } else {
        localPayload = emptyPayload();
        applyPayload(localPayload);
      }
    } else if (cloudSave?.payload) {
      localPayload = mergePayload(localPayload, readNativeSave(ownerId));
      applyPayload(mergePayload(localPayload, cloudSave.payload));
    } else if (localPayload) {
      localPayload = mergePayload(localPayload, readNativeSave(ownerId));
      applyPayload(localPayload);
    } else {
      localPayload = emptyPayload();
      applyPayload(localPayload);
    }

    let candidate;
    try { candidate = makePayload(); } catch (error) {
      showStatus(error.message, 'failed');
      return;
    }
    persistSnapshot(ownerId, candidate);
    const cloudPayload = cloudSave?.payload;
    lastSavedValue = stable(cloudPayload || candidate);
    const differsFromCloud = cloudPayload && stable(candidate) !== stable(cloudPayload);
    if (differsFromCloud || (!cloudSave && localPayload && hasProgress(localPayload))) {
      await synchronize(currentGeneration, ownerId, candidate);
    } else {
      showStatus('Account save is isolated on this device.', 'local');
    }
  }

  window.addEventListener('bcubed:local-save-change', (event) => {
    if (event.detail?.owner === activeOwner) scheduleSave();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'octo-industries.customer-session') {
      void auth.restore().then((session) => activateOwner(session)).catch((error) => {
        showStatus(`Could not refresh account state: ${error.message}`, 'failed');
      });
    }
  });
  window.addEventListener('octo:cloud-save-status', (event) => {
    if (event.detail?.status === 'failed') showStatus(event.detail.message, 'failed');
    if (event.detail?.status === 'pending') showStatus('Cloud save pending; it will retry when online.', 'pending');
  });
  auth.onSessionChange((session) => {
    void activateOwner(session).catch((error) => showStatus(error.message, 'failed'));
  });

  const session = await auth.restore();
  await activateOwner(session);
}

void start().catch((error) => showStatus(`Cloud-save pilot could not start: ${error.message}`, 'failed'));
