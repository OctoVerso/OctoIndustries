import { getOctoAccount } from './customer-account.mjs';

const button = document.querySelector('#octo-account-entry');
if (button && window.OCTO_CONFIG) {
  const avatar = button.querySelector('[data-account-avatar]');
  const label = button.querySelector('[data-account-label]');
  const account = getOctoAccount(window.OCTO_CONFIG, {
    storage: window.localStorage,
    fetchImpl: window.fetch.bind(window),
    windowRef: window,
  });

  function render(session) {
    const signedIn = Boolean(session?.accessToken && session?.user?.id);
    const metadata = session?.user?.user_metadata || {};
    const displayName = [metadata.display_name, metadata.full_name, metadata.name]
      .find((value) => typeof value === 'string' && value.trim()) || '';
    const initials = displayName.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
    avatar.hidden = !signedIn;
    avatar.textContent = signedIn ? (initials || 'O') : '';
    label.textContent = signedIn ? 'Account' : 'Sign in';
    button.setAttribute('aria-label', signedIn ? 'Open your Octo account' : 'Sign in to Octo Industries');
    button.dataset.signedIn = String(signedIn);
  }

  account.onSessionChange(render);
  render(account.getSession());
  void account.restore().then(render).catch(() => render(account.getSession()));
}
