# Octo Accounts

Octo Accounts is the shared customer identity for the public Octo Industries hub
and supported games. Games do not create or own customer accounts. One Supabase
Auth user is reused across hub routes and same-origin game pages, while private
game data stays isolated by authenticated user, game ID, and save slot.

## Shared account client

The hub and game integrations use `getOctoAccount` from
`Octo-Industries/BehindTheScenes/hub/customer-account.mjs`. It creates one
`customer-auth.mjs` client per browser document and exposes it as
`window.OctoAccount`. Hub routes use the account menu and `#/account` profile;
locally branded game pages load the same-origin account widget and link back to
that profile.

The customer session is stored under the origin-scoped
`octo-industries.customer-session` key. Same-origin pages and tabs share the
session; storage events and a BroadcastChannel notify other documents, which
reload the actual stored identity. Tokens are not put in URLs. Static hosting
does not provide an HttpOnly cookie boundary, so browser storage remains
accessible to same-origin JavaScript and depends on the site's XSS protections.
Do not represent this as equivalent to an HttpOnly server-side session.

Customer authentication is separate from administrator authentication. The
customer client handles token expiry and refresh rotation, recovery links,
email-confirmation responses, offline recovery, stale account responses, and
local sign-out. Authentication settings and provider behavior still require
verification against an authorized Supabase Auth staging project.

## Account experience

The global entry point supports registration, sign-in, email confirmation
messaging, password recovery and update, profile display-name updates, account
creation date, connected games, and sign-out. The avatar is generated from the
display name; profile-picture uploads and usernames are not currently
implemented. Account progress is rendered only by a registered adapter from
data returned for the signed-in user; unsupported game statistics are not
invented.

## Game integrations and data boundaries

`customer-game-adapters.mjs` is the reusable registry for game-specific account
summaries. B-Cubed is currently the only registered and verified integration.
Its existing cloud save uses the same Octo Auth identity, with backend
ownership enforced by the player-save RPC and row-level security. Save rows
remain isolated by user, game, and slot; a shared account does not grant access
to another user's data or allow one game to overwrite another game's save.

Adding a game to the UI registry alone does not authorize cloud writes. A new
integration also needs server-side payload validation, an explicit game and
save-version contract, owner-only database policies, bounded operation/revision
retention, migration compatibility, and tests for account/game/slot isolation.
Games without a verified save adapter remain playable without account
requirements.

## Production and verification status

Production customer cloud synchronization remains disabled. The Pages build
does not enable it unless explicitly configured for an approved release. Do not
enable production synchronization, alter production Auth settings, apply
production migrations, deploy functions, or merge without separate approval.

Account UI browser tests use mocked Supabase Auth HTTP responses. They verify
hub registration/profile flows, route persistence, cross-tab logout, and the
same-origin game entry on mobile, tablet, iPad viewport, and desktop profiles.
These tests do not represent a genuine Supabase Auth session. Existing local
PostgreSQL save tests verify database behavior with synthetic identities, not
the production Auth provider.
