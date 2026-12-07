import { createCustomerAuth } from './customer-auth.mjs';
import { createCloudSaveService } from './cloud-saves.mjs';
import { createPersistence, createGameAdapter, SAVE_LEVELS } from './persistence.mjs';

const GAME_ID = 'b-cubed';
const SLOT_ID = 'default';

function readTimes() {
  try {
    const parsed = JSON.parse(localStorage.getItem('BCubed.times') || '[]');
    if (!Array.isArray(parsed) || parsed.length !== 30) return new Array(30).fill(-1);
    return parsed.map((value) => Number.isInteger(value) && value >= -1 ? value : -1);
  } catch { return new Array(30).fill(-1); }
}

function makePayload() {
  let music = null;
  let sound = null;
  const musicValue = parseInt(localStorage.getItem('BCubed.music'), 10);
  const soundValue = parseInt(localStorage.getItem('BCubed.sound'), 10);
  if (musicValue === 0 || musicValue === 1) music = musicValue === 1;
  if (soundValue === 0 || soundValue === 1) sound = soundValue === 1;
  return {
    format: 'b-cubed-save',
    times: readTimes(),
    ...(music === null ? {} : { music }),
    ...(sound === null ? {} : { sound }),
  };
}

function applyPayload(payload) {
  if (!payload || payload.format !== 'b-cubed-save' || !Array.isArray(payload.times) || payload.times.length !== 30) return false;
  localStorage.setItem('BCubed.times', JSON.stringify(payload.times));
  if (payload.music === true || payload.music === false) localStorage.setItem('BCubed.music', payload.music ? '1' : '0');
  if (payload.sound === true || payload.sound === false) localStorage.setItem('BCubed.sound', payload.sound ? '1' : '0');
  window.dispatchEvent(new CustomEvent('octo:cloud-save-restored', { detail: { gameId: GAME_ID, slotId: SLOT_ID } }));
  return true;
}

async function start() {
  const config = window.OCTO_CONFIG;
  if (!config?.customerCloudSync) return;
  const auth = createCustomerAuth(config, { storage: localStorage, fetchImpl: fetch.bind(window) });
  const cloud = createCloudSaveService(config, auth, {
    storage: localStorage,
    fetchImpl: fetch.bind(window),
    cryptoObject: crypto,
  });
  const persistence = createPersistence({ windowRef: window });
  await persistence.ready;
  persistence.registerAdapter(GAME_ID, createGameAdapter({
    version: 1,
    saveLevel: SAVE_LEVELS.progression,
    capture: makePayload,
    restore: applyPayload,
  }));
  await persistence.saveGame(GAME_ID, SLOT_ID, makePayload(), { version: 1, metadata: { source: 'native-b-cubed' } });

  const originalSetItem = Storage.prototype.setItem;
  let timer = null;
  Storage.prototype.setItem = function setItem(key, value) {
    const result = originalSetItem.call(this, key, value);
    if (this === localStorage && ['BCubed.times', 'BCubed.music', 'BCubed.sound'].includes(key)) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void persistence.saveGame(GAME_ID, SLOT_ID, makePayload(), {
          version: 1,
          metadata: { source: 'native-b-cubed', capturedAt: new Date().toISOString() },
        }).then(() => {
          if (auth.getSession()) {
            void cloud.save(GAME_ID, SLOT_ID, makePayload(), 1).then((result) => {
              if (result.status === 'synced' && result.result?.payload) applyPayload(result.result.payload);
            });
          }
        });
      }, 250);
    }
    return result;
  };

  const session = await auth.restore();
  if (!session) return;
  const localPayload = makePayload();
  const mergeResult = await cloud.save(GAME_ID, SLOT_ID, localPayload, 1);
  if (mergeResult.status === 'synced' && mergeResult.result?.payload) {
    applyPayload(mergeResult.result.payload);
  } else if (mergeResult.status === 'queued') {
    const canonical = await cloud.loadSave(GAME_ID, SLOT_ID).catch(() => null);
    if (canonical?.payload) applyPayload(canonical.payload);
  }

  window.addEventListener('storage', (event) => {
    if (event.key === 'octo-industries.customer-session') {
      void auth.restore().then((nextSession) => {
        if (!nextSession) void cloud.flush();
      });
    }
  });
}

void start();
