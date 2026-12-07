const SESSION_KEY = 'octo-industries.customer-session';

function parseJson(value, fallback) {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function loadCustomerSession(storage = globalThis.localStorage) {
  try { return parseJson(storage?.getItem(SESSION_KEY), null); } catch { return null; }
}

export function saveCustomerSession(session, storage = globalThis.localStorage) {
  try {
    if (session) storage?.setItem(SESSION_KEY, JSON.stringify(session));
    else storage?.removeItem(SESSION_KEY);
  } catch { /* Session storage can be blocked; account remains in memory only. */ }
}

export function createCustomerAuth(config, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const storage = options.storage;
  let session = loadCustomerSession(storage);

  function baseUrl() {
    const url = typeof config.supabaseUrl === 'string' ? config.supabaseUrl.trim().replace(/\/+$/, '') : '';
    return url;
  }

  function headers(accessToken = '') {
    const result = { apikey: config.anonKey || '', 'Content-Type': 'application/json' };
    if (accessToken) result.Authorization = `Bearer ${accessToken}`;
    return result;
  }

  async function request(path, { method = 'POST', body, accessToken = '' } = {}) {
    const base = baseUrl();
    if (!base || !config.anonKey) throw new Error('Customer authentication is not configured.');
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: headers(accessToken),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = typeof data.msg === 'string' ? data.msg
        : typeof data.message === 'string' ? data.message
        : `Authentication failed (${response.status}).`;
      throw new Error(message);
    }
    return data;
  }

  async function restore() {
    if (!session?.accessToken) return null;
    try {
      const user = await request('/auth/v1/user', { method: 'GET', accessToken: session.accessToken });
      session = { ...session, user };
      saveCustomerSession(session, storage);
      return session;
    } catch {
      session = null;
      saveCustomerSession(null, storage);
      return null;
    }
  }

  async function signUp(email, password) {
    const data = await request('/auth/v1/signup', { body: { email, password } });
    if (data.access_token) {
      session = { accessToken: data.access_token, refreshToken: data.refresh_token || '', user: data.user };
      saveCustomerSession(session, storage);
    }
    return session;
  }

  async function signIn(email, password) {
    const data = await request('/auth/v1/token?grant_type=password', { body: { email, password } });
    session = { accessToken: data.access_token, refreshToken: data.refresh_token || '', user: data.user };
    saveCustomerSession(session, storage);
    return session;
  }

  async function signOut() {
    if (session?.accessToken) {
      try { await request('/auth/v1/logout', { accessToken: session.accessToken }); } catch { /* Local sign-out still succeeds. */ }
    }
    session = null;
    saveCustomerSession(null, storage);
  }

  return {
    getSession: () => session ? { ...session } : null,
    restore,
    signUp,
    signIn,
    signOut,
  };
}
