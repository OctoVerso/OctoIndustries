const SESSION_KEY = 'octo-industries.customer-session';
const AUTH_CHANNEL = 'octo-industries.customer-auth';
const AUTH_LOCK_KEY = `${AUTH_CHANNEL}.lock`;
const REFRESH_SKEW_MS = 60_000;
const AUTH_LOCK_LEASE_MS = 30_000;

function parseJson(value, fallback) {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function loadSession(storage) {
  try { return parseJson(storage?.getItem(SESSION_KEY), null); } catch { return null; }
}

function persistSession(session, storage) {
  try {
    if (session) storage?.setItem(SESSION_KEY, JSON.stringify(session));
    else storage?.removeItem(SESSION_KEY);
  } catch (error) {
    throw new Error(`Could not persist customer session: ${error.message}`);
  }
}

function validateDisplayName(value) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized.length > 64 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error('Display name must be 1-64 characters without control characters.');
  }
  return normalized;
}

export function loadCustomerSession(storage = globalThis.localStorage) {
  return loadSession(storage);
}

export function saveCustomerSession(session, storage = globalThis.localStorage) {
  persistSession(session, storage);
}

export function createCustomerAuth(config, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const storage = options.storage || globalThis.localStorage;
  const navigatorRef = options.navigatorRef || globalThis.navigator;
  const windowRef = options.windowRef || globalThis.window;
  let session = loadSession(storage);
  let refreshPromise = null;
  let refreshTimer = null;
  const listeners = new Set();
  const Channel = windowRef?.BroadcastChannel;
  const channel = typeof Channel === 'function'
    ? new Channel(AUTH_CHANNEL)
    : null;

  function baseUrl() {
    return typeof config.supabaseUrl === 'string' ? config.supabaseUrl.trim().replace(/\/+$/, '') : '';
  }

  function emit() {
    for (const listener of listeners) listener(session ? { ...session } : null);
    channel?.postMessage({ type: 'session-changed' });
  }

  function setSession(next, { broadcast = true } = {}) {
    session = next;
    persistSession(session, storage);
    if (refreshTimer) clearTimeout(refreshTimer);
    if (session?.refreshToken && session.expiresAt) {
      const delay = Math.max(1000, session.expiresAt - Date.now() - REFRESH_SKEW_MS);
      refreshTimer = setTimeout(() => { void getValidSession().catch(() => {}); }, delay);
      refreshTimer.unref?.();
    }
    if (broadcast) emit();
  }

  function readSession() {
    return storage ? loadSession(storage) : session;
  }

  function sameSessionCredentials(left, right) {
    return left?.accessToken === right?.accessToken
      && left?.refreshToken === right?.refreshToken
      && left?.user?.id === right?.user?.id;
  }

  function headers(accessToken = '') {
    const result = { apikey: config.anonKey || '', 'Content-Type': 'application/json' };
    if (accessToken) result.Authorization = `Bearer ${accessToken}`;
    return result;
  }

  async function request(path, { method = 'POST', body, accessToken = '' } = {}) {
    const base = baseUrl();
    if (!base || !config.anonKey) throw new Error('Customer authentication is not configured.');
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: headers(accessToken),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      const error = new Error('Customer authentication is temporarily unavailable.', { cause });
      error.networkError = true;
      throw error;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        typeof data.msg === 'string' ? data.msg
          : typeof data.message === 'string' ? data.message
            : `Authentication failed (${response.status}).`,
      );
      error.status = response.status;
      error.code = data.error || data.code || '';
      throw error;
    }
    return data;
  }

  function normalizeTokenResponse(data, fallbackUser = null) {
    if (!data.access_token || !data.refresh_token) throw new Error('Authentication response did not contain a complete session.');
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Number(data.expires_at) > 0
        ? Number(data.expires_at) * 1000
        : Date.now() + Math.max(1, Number(data.expires_in) || 3600) * 1000,
      tokenType: data.token_type || 'bearer',
      user: data.user || fallbackUser,
    };
  }

  async function withRefreshLock(callback) {
    if (navigatorRef?.locks?.request) {
      return navigatorRef.locks.request(AUTH_CHANNEL, { mode: 'exclusive' }, callback);
    }
    if (!storage) return callback();

    const owner = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const deadline = Date.now() + AUTH_LOCK_LEASE_MS * 2;
    const readLock = () => {
      try {
        return parseJson(storage.getItem(AUTH_LOCK_KEY), null);
      } catch (error) {
        throw new Error(`Could not read customer authentication lock: ${error.message}`);
      }
    };
    const writeLock = (value) => {
      try {
        storage.setItem(AUTH_LOCK_KEY, JSON.stringify(value));
      } catch (error) {
        throw new Error(`Could not persist customer authentication lock: ${error.message}`);
      }
    };
    const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
    while (Date.now() < deadline) {
      const existing = readLock();
      if (!existing || existing.expiresAt <= Date.now()) {
        writeLock({
          owner,
          expiresAt: Date.now() + AUTH_LOCK_LEASE_MS,
        });
        await pause();
        if (readLock()?.owner === owner) {
          try {
            return await callback();
          } finally {
            if (readLock()?.owner === owner) {
              try {
                storage.removeItem(AUTH_LOCK_KEY);
              } catch (error) {
                throw new Error(`Could not release customer authentication lock: ${error.message}`);
              }
            }
          }
        }
      }
      await pause();
    }
    throw new Error('Timed out waiting for customer authentication in another tab.');
  }

  async function refreshSession({ force = false, rejectedAccessToken = '' } = {}) {
    if (refreshPromise) return refreshPromise;
    refreshPromise = withRefreshLock(async () => {
      const latest = readSession();
      session = latest;
      if (!latest?.refreshToken) return null;
      if (rejectedAccessToken && latest.accessToken !== rejectedAccessToken) {
        setSession(latest, { broadcast: false });
        return { ...latest };
      }
      if (!force && latest.expiresAt > Date.now() + REFRESH_SKEW_MS) {
        setSession(latest, { broadcast: false });
        return { ...latest };
      }
      try {
        const data = await request('/auth/v1/token?grant_type=refresh_token', {
          body: { refresh_token: latest.refreshToken },
        });
        const current = readSession();
        if (!sameSessionCredentials(current, latest)) {
          session = current;
          return current ? { ...current } : null;
        }
        const refreshed = {
          ...normalizeTokenResponse(data, latest.user),
          ...(latest.recovery ? { recovery: true } : {}),
        };
        setSession(refreshed);
        return { ...refreshed };
      } catch (error) {
        const current = readSession();
        if (!sameSessionCredentials(current, latest)) {
          session = current;
          return current ? { ...current } : null;
        }
        if (error.status === 400 && /invalid.?refresh|refresh token/i.test(`${error.code} ${error.message}`)) {
          setSession(null);
          return null;
        }
        throw error;
      }
    }).finally(() => { refreshPromise = null; });
    return refreshPromise;
  }

  async function getValidSession() {
    const latest = readSession();
    session = latest;
    if (!latest?.accessToken) return null;
    if (latest.expiresAt && latest.expiresAt <= Date.now() + REFRESH_SKEW_MS) {
      try {
        return await refreshSession();
      } catch (error) {
        if (error.networkError || error.status >= 500) {
          const current = readSession();
          session = current;
          return current ? { ...current, offline: true } : null;
        }
        throw error;
      }
    }
    return { ...latest };
  }

  async function restore() {
    const requestedSession = readSession();
    session = requestedSession;
    if (!requestedSession?.accessToken) return null;
    if (requestedSession.expiresAt && requestedSession.expiresAt <= Date.now() + REFRESH_SKEW_MS) {
      try {
        return await refreshSession();
      } catch (error) {
        if (error.networkError || error.status >= 500) {
          const current = readSession();
          session = current;
          return current ? { ...current, offline: true } : null;
        }
        throw error;
      }
    }
    try {
      const user = await request('/auth/v1/user', {
        method: 'GET',
        accessToken: requestedSession.accessToken,
      });
      return await withRefreshLock(() => {
        const current = readSession();
        if (!sameSessionCredentials(current, requestedSession)) {
          session = current;
          return current ? { ...current } : null;
        }
        const restored = { ...current, user };
        setSession(restored, { broadcast: false });
        return { ...restored };
      });
    } catch (error) {
      const current = readSession();
      if (!sameSessionCredentials(current, requestedSession)) {
        session = current;
        return current ? { ...current } : null;
      }
      if (error.status === 401 || error.status === 403) {
        try {
          return await refreshSession({ force: true, rejectedAccessToken: requestedSession.accessToken });
        } catch (refreshError) {
          if (refreshError.networkError || refreshError.status >= 500) {
            const latest = readSession();
            session = latest;
            return latest ? { ...latest, offline: true } : null;
          }
          throw refreshError;
        }
      }
      if (error.networkError || error.status >= 500) {
        session = current;
        return { ...current, offline: true };
      }
      throw error;
    }
  }

  async function signUp(email, password, { displayName } = {}) {
    const metadata = displayName === undefined ? {} : { data: { display_name: validateDisplayName(displayName) } };
    const data = await request('/auth/v1/signup', { body: { email, password, ...metadata } });
    if (data.access_token) {
      const signedUp = await withRefreshLock(() => {
        const next = normalizeTokenResponse(data);
        setSession(next);
        return next;
      });
      return { ...signedUp, confirmationRequired: false };
    }
    return { confirmationRequired: true, user: data.user || null };
  }

  async function signIn(email, password) {
    const data = await request('/auth/v1/token?grant_type=password', { body: { email, password } });
    const signedIn = await withRefreshLock(() => {
      const next = normalizeTokenResponse(data);
      setSession(next);
      return next;
    });
    return { ...signedIn };
  }

  async function sendPasswordRecovery(email, redirectTo = windowRef?.location?.href) {
    await request('/auth/v1/recover', { body: { email, redirect_to: redirectTo } });
  }

  async function updatePassword(password, accessToken) {
    let requestedSession = readSession();
    session = requestedSession;
    if (!accessToken) {
      const active = await getValidSession();
      requestedSession = readSession();
      session = requestedSession;
      accessToken = active?.accessToken;
    }
    if (!accessToken) throw new Error('Open the password recovery link before changing your password.');
    const data = await request('/auth/v1/user', { method: 'PUT', accessToken, body: { password } });
    if (data.id) {
      await withRefreshLock(() => {
        const current = readSession();
        if (current && sameSessionCredentials(current, requestedSession)) setSession({ ...current, user: data });
        else session = current;
      });
    }
    return data;
  }

  async function updateProfile({ displayName } = {}) {
    const normalizedName = validateDisplayName(displayName);
    const active = await getValidSession();
    if (!active?.accessToken || !active.user?.id) throw new Error('Sign in before updating your profile.');
    const requestedSession = readSession();
    if (!sameSessionCredentials(requestedSession, active)) throw new Error('Customer account changed before the profile could be updated.');
    const data = await request('/auth/v1/user', {
      method: 'PUT',
      accessToken: active.accessToken,
      body: { data: { display_name: normalizedName } },
    });
    await withRefreshLock(() => {
      const current = readSession();
      if (!sameSessionCredentials(current, requestedSession)) {
        session = current;
        throw new Error('Customer account changed while the profile was being updated.');
      }
      setSession({ ...current, user: data });
    });
    return data;
  }

  async function verifyEmail(tokenHash, type = 'signup') {
    const data = await request('/auth/v1/verify', { body: { token_hash: tokenHash, type } });
    if (data.access_token) await withRefreshLock(() => setSession(normalizeTokenResponse(data)));
    return data;
  }

  async function recoverFromUrl() {
    const location = windowRef?.location;
    if (!location) return null;
    const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
    const accessToken = fragment.get('access_token');
    const refreshToken = fragment.get('refresh_token');
    if (accessToken && refreshToken) {
      const recovered = {
        accessToken,
        refreshToken,
        expiresAt: Date.now() + Math.max(1, Number(fragment.get('expires_in')) || 3600) * 1000,
        user: null,
        recovery: fragment.get('type') === 'recovery',
      };
      await withRefreshLock(() => setSession(recovered));
      location.hash = '';
      return restore();
    }
    const query = new URLSearchParams(location.search);
    const tokenHash = query.get('token_hash');
    const type = query.get('type');
    if (tokenHash && type) {
      const result = await verifyEmail(tokenHash, type);
      location.search = '';
      return result;
    }
    return null;
  }

  async function signOut() {
    const current = session;
    const didSignOut = await withRefreshLock(() => {
      const latest = readSession();
      if (!sameSessionCredentials(latest, current)) {
        session = latest;
        return false;
      }
      setSession(null);
      return true;
    });
    if (didSignOut && current?.accessToken) {
      try { await request('/auth/v1/logout', { accessToken: current.accessToken }); } catch { /* Local sign-out must survive network errors. */ }
    }
  }

  function handleStorage(event) {
    if (event.key !== SESSION_KEY) return;
    session = readSession();
    if (refreshTimer) clearTimeout(refreshTimer);
    if (session?.refreshToken) setSession(session, { broadcast: false });
    for (const listener of listeners) listener(session ? { ...session } : null);
  }

  windowRef?.addEventListener?.('storage', handleStorage);
  channel?.addEventListener('message', () => {
    session = readSession();
    for (const listener of listeners) listener(session ? { ...session } : null);
  });
  if (session?.refreshToken) setSession(session, { broadcast: false });

  return {
    getSession: () => session ? { ...session } : null,
    getValidSession,
    restore,
    signUp,
    signIn,
    signOut,
    sendPasswordRecovery,
    updatePassword,
    updateProfile,
    verifyEmail,
    recoverFromUrl,
    onSessionChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
