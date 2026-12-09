import { createCustomerAuth } from './customer-auth.mjs';

const CUSTOMER_AUTH_KEY = Symbol.for('octo-industries.customer-auth');

export function getOctoAccount(config, options = {}) {
  const host = options.windowRef || globalThis.window || globalThis;
  if (host[CUSTOMER_AUTH_KEY]) return host[CUSTOMER_AUTH_KEY];

  const account = createCustomerAuth(config, options);
  Object.defineProperty(host, CUSTOMER_AUTH_KEY, {
    configurable: false,
    enumerable: false,
    value: account,
  });
  if (!host.OctoAccount) {
    Object.defineProperty(host, 'OctoAccount', {
      configurable: false,
      enumerable: false,
      value: account,
    });
  }
  return account;
}
