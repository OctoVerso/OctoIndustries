function normalizeAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object'
    || typeof adapter.gameId !== 'string'
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(adapter.gameId)
    || typeof adapter.slotId !== 'string'
    || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(adapter.slotId)
    || !Number.isInteger(adapter.saveVersion)
    || adapter.saveVersion < 1
    || typeof adapter.summarize !== 'function') {
    throw new TypeError('Customer game adapters require a valid game ID, slot, save version, and progress summarizer.');
  }
  return Object.freeze({
    gameId: adapter.gameId,
    slotId: adapter.slotId,
    saveVersion: adapter.saveVersion,
    summarize: adapter.summarize,
  });
}

export function createCustomerGameRegistry(initialAdapters = []) {
  const adapters = new Map();
  function register(adapter) {
    const normalized = normalizeAdapter(adapter);
    if (adapters.has(normalized.gameId)) {
      throw new Error(`A customer account adapter is already registered for ${normalized.gameId}.`);
    }
    adapters.set(normalized.gameId, normalized);
    return normalized;
  }

  for (const adapter of initialAdapters) register(adapter);

  return Object.freeze({
    register,
    get: (gameId) => adapters.get(gameId) || null,
    list: () => [...adapters.values()],
  });
}

export const customerGameRegistry = createCustomerGameRegistry([
  {
    gameId: 'b-cubed',
    slotId: 'default',
    saveVersion: 1,
    summarize(save) {
      const progress = save?.progress_summary;
      if (!Number.isInteger(progress?.completedLevels)
        || progress.completedLevels < 0
        || progress.completedLevels > 30
        || progress.totalLevels !== 30) return null;
      return { completedLevels: progress.completedLevels, totalLevels: 30 };
    },
  },
]);

export const registerCustomerGameAdapter = customerGameRegistry.register;
export const getCustomerGameAdapter = customerGameRegistry.get;
export const listCustomerGameAdapters = customerGameRegistry.list;
