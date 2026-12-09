# Octo Industries: Hosting Migration and Cloud Progress Sync Audit

**Audit date:** 2026-12-06

**Scope:** Read-only repository audit; no deployment, production database, game payload, or application code was changed.
**Evidence labels:** **Verified** means directly visible in checked-in or current workspace source. **Unverified** means the repository cannot establish the live production setting or runtime behavior.

## 1. Executive Summary

- **Verified:** GitHub Pages is already the documented primary host. `.github/workflows/pages.yml` builds and deploys a static `dist/` site from `main`; the hub maps its data APIs to the existing Supabase Edge Functions.
- **Verified:** No Vercel deployment manifest, Vercel package, `VERCEL_*` setting, or Vercel API route was found. The remaining explicit Vercel reference is a CORS allowlist origin and tests for it in `supabase/functions/_shared/http.js` and `supabase/functions/_shared/handlers.test.mjs`.
- **Verified:** Existing admin and catalog workflows are Supabase-backed. Customer authentication is not implemented in the public hub. A workspace-only progress helper/migration stores one account-wide `highest_level`; it is not a general game-save system and no game calls it.
- **Verified:** The hub has local IndexedDB/localStorage persistence and a game-adapter API, but no game registers an adapter in production. Its generic save/import APIs are not connected to game engines or Supabase.
- **Verified:** PvZ2 has its own localStorage-to-IndexedDB durability layer and optional Firebase anonymous-auth/Firestore sync. Firebase chooses a timestamp winner for a whole save rather than merging domains; different devices can receive different anonymous UIDs.
- **Conclusion:** Removing Vercel infrastructure appears small in source, but progress synchronization is a separate, significant feature. Do not remove legacy CORS or any old deployment until live callers, old-origin data, and customer export paths are verified.
- **Critical limitation:** A browser on GitHub Pages cannot read localStorage, IndexedDB, or cookies from the old Vercel origin. Migration requires code running on the old origin, or an explicit export/import from that origin.

## 2. Existing Infrastructure and Architecture

| Area | Verified repository behavior | Evidence |
|---|---|---|
| Public site | Static hub and local game directories, intended for GitHub Pages | `README.md`; root `index.html` canonical and Open Graph URLs |
| Pages build | Copies root `index.html` and public `Octo-Industries/` files into `dist/`; the build does not download games | `scripts/build-pages-site.mjs`, `scripts/publication-policy.mjs` |
| Hub APIs | Logical `/api/...` routes map to Supabase function paths through `OCTO_CONFIG.apiUrl()` | `Octo-Industries/BehindTheScenes/hub/config.js` |
| Admin/data backend | Supabase Edge Functions for admin, catalog, feedback, jobs, proposals, and roadmap | `supabase/functions/`, `supabase/config.toml` |
| Admin authentication | Custom PBKDF2 challenge/proof plus HMAC bearer session, stored server-side and rate limited | `supabase/functions/_shared/auth.js`, `supabase/migrations/20260101000000_edge_function_support.sql`, `README.md` |
| Customer progress | No customer sign-in UI or connected game adapters; one account-level highest-level helper/migration exists in the current workspace | `Octo-Industries/shared/game-progress.ts`, `supabase/migrations/20261203000000_user_progress.sql`, `docs/game-progress-sync.md` |
| Game registry | 36 registered games, launched as ordinary static paths; many entries have unverified save/runtime metadata | `Octo-Industries/BehindTheScenes/hub/catalog.js`, per-game `game.json` files |

**Working-tree caveat:** At audit start the worktree already contained user changes: modified `supabase/preview/base-schema.sql`, plus untracked `Octo-Industries/shared/`, `docs/`, and `supabase/migrations/20261203000000_user_progress.sql`. These were preserved. The new audit report is separate from those changes.

## 3. Vercel Dependency Inventory

| Finding | Evidence and current behavior | Assessment / proposed action |
|---|---|---|
| Vercel configuration | No `vercel.json`, `.vercel/` configuration, Vercel workflow, or Vercel-named file was found. No Vercel package appears in root `package.json`. | **Verified absent in this workspace.** Do not remove any config based on assumption; first check the GitHub repository and Vercel project dashboards for external configuration and deployment status. |
| Environment variables | No `VERCEL_*` references were found. GitHub Actions uses `SUPABASE_FUNCTIONS_URL`, `SUPABASE_PROJECT_REF`, and Supabase credentials for their respective workflows. | **Verified absent in source.** Verify Vercel project variables in its dashboard before project decommissioning; the repository cannot see them. |
| Vercel runtime origin | `corsHeaders()` in `supabase/functions/_shared/http.js` permits `https://octo-industries.vercel.app`; handler tests explicitly assert it. | **Verified residual allowlist.** It is not proof of an active runtime dependency. Remove only after checking deployment traffic and updating the CORS test/configured-origin list. Keep the GitHub Pages origin `https://octoverso.github.io` and configured preview origins. |
| Vercel APIs/functions | No Vercel API routes were identified. Public/admin clients route through `OCTO_CONFIG.apiUrl()` to Supabase. | **Verified for current hub source.** `functions/api/roadmap.js` uses a Cloudflare Pages `onRequest` shape and is not included by the Pages build; assess its external deployment separately before retiring it. |
| Other hosting remnants | `Octo-Industries/BehindTheScenes/admin/legacy-domain-redirect.mjs` redirects to `https://octo-industries-hub-web.onrender.com`; its tests assert redirects for `/admin/` and `/api/feedback`. Root `functions/api/roadmap.js` is another non-Pages handler. README says `.cloudflare-dist/` is tracked and retained. | These are **not Vercel dependencies**, but they are possible platform/URL dependencies. Establish what still runs on Render/Cloudflare and which bookmarks use those domains. Pages does not automatically preserve external-domain redirects. `.cloudflare-dist/` is not copied by the Pages builder. |
| Customer links | The canonical/public URL in `index.html` is `https://octoverso.github.io/OctoIndustries/`. No other Vercel URL use was found beyond the CORS references. | **Verified in repository only.** Check external emails, bookmarks, DNS, OAuth callback settings, and Vercel custom domains for links not represented in source. |

**Verified finding:** No source change is currently necessary to make the hub's primary static runtime independent of Vercel. **Unverified:** whether a Vercel deployment is still live, whether customers use it, and whether it contains origin-bound saves.

## 4. Existing GitHub Pages Deployment Assessment

- `.github/workflows/pages.yml` runs on pushes to `main` and manual dispatch, uses GitHub's Pages artifact/deploy actions, and publishes `dist/`. It is the existing deployment and should be retained, not duplicated.
- It runs `npm ci`, `npm run check`, `npm run security:scan`, `npm run test:all`, installs Playwright browsers, builds with `SUPABASE_FUNCTIONS_URL`, scans the artifact, and runs E2E tests before deployment.
- `paths-ignore: supabase/**` is appropriate for static-only Pages output, but Supabase changes do not trigger this workflow. The Supabase function workflow is manual (`workflow_dispatch`); migration application is opt-in and defaults to false.
- `scripts/build-pages-site.mjs` generates project-relative game URLs using `config.js`, copies local game payloads, sets the Functions URL, creates `/admin/`, `404.html`, `.nojekyll`, `robots.txt`, and `sitemap.xml`, and rejects files over Pages' 100 MB per-file limit. It begins with `rm(output, { recursive: true, force: true })`; consequently the build was deliberately not run during this audit because it would replace the existing `dist/` artifact.
- `config.js` computes the project subdirectory root from its own script URL and `assetUrl()` resolves leading-slash catalog paths against that root. The root index uses relative paths and the hub uses hash routes. These are sound project-pages patterns; verify actual deployed launch routes after any future build change.
- Build-time Functions URL accepts `SUPABASE_FUNCTIONS_URL` (or `SUPABASE_URL`), normalizes it to `/functions/v1`, and otherwise retains the URL default in `config.js`. The Actions variable's current production value and deployed artifact are **unverified** from this workspace.
- Required Pages runtime assets are copied from repository game directories; no alternate Vercel asset host is part of the build. `scripts/publication-policy.mjs` blocks hidden files, test files, secrets, and legacy redirect files.
- GitHub Pages cannot provide arbitrary response headers or server-side redirects. Keep `404.html` route handling and confirm any required redirect/domain behavior separately.

**Assessment:** Keep this workflow as the single static deploy path. Confirm Actions/Pages settings and production URLs in GitHub before declaring cutover complete. Do not run deployment or modify Pages settings as part of this audit.

## 5. Existing Supabase Infrastructure Assessment

- `supabase/config.toml` has existing admin/catalog/feedback/jobs/proposals/roadmap functions set to `verify_jwt = false`. These functions implement existing admin auth or public routes; do not globally replace that model.
- `.github/workflows/supabase-functions.yml` runs shared handler tests and deploys functions using a manual workflow. It passes `--no-verify-jwt`; any new customer endpoint must be designed and deployed without weakening the existing admin boundary or accidentally inheriting this setting.
- Existing migrations cover admin rate limits/sessions, ticketing, game/catalog metadata, feedback device information, and now the current workspace's `user_progress` draft. The live project's applied migration state was not queried.
- The progress migration creates `public.user_progress(user_id, highest_level, updated_at)`, RLS select-own policy, and `update_highest_level(uuid, integer)`. The RPC checks `auth.uid() = user_id_param`, validates a positive integer, and atomically upserts with `GREATEST`. Direct table access is select-only for authenticated users.
- `user_progress` is **one row per user, not per game or save slot**. The RPC has no game ID, per-game upper bound, content validation, idempotency key, save version, or merge policy. A signed-in client can submit any positive integer, so `GREATEST` prevents regression but does not prove a level was legitimately achieved. It must not be used as the central multi-game save schema.
- `createGameProgressService()` expects a pre-existing Supabase client, but repository search found no caller and no public customer-auth flow that creates that client. On unauthenticated save it returns `null`; on load errors it catches and returns level 1, which would be unsafe if treated as authoritative by an adapter.
- `@supabase/supabase-js` is present in root dependencies and used by local function tooling; its presence alone is not evidence that the public hub has Supabase customer auth.

**Dashboard checks still required:** Confirm project ref/URL, deployed functions and JWT settings, Auth providers and redirect URLs, applied migrations, actual RLS policies/grants, backup/PITR retention, project quotas/billing, and whether the current progress migration has ever been applied. Do not share service-role credentials for this review.

## 6. Game-by-Game Persistence Inventory

The generated catalog has 36 entries. `registry-metadata.mjs` defaults missing save classifications to `unverified`; a `saveLevel` value is metadata, not proof of an engine adapter. The repository scan below distinguishes declared status from storage-code markers. A marker or compiled runtime does **not** establish the save format, validation rules, or that a save works on another deployment. No production game adapter registration was found.

| Catalog game | Declared save status / level | Repository evidence and audit conclusion |
|---|---|---|
| 8 Ball Pool (`8-ball-pool-online`) | unverified / none | `Octo-Industries/8-Ball-Pool-Online/js/gameapi.js`, `js/all.js`, and `js/start.js` contain storage/save markers. Exact keys, save schema, and currency semantics are not validated; no adapter. |
| Age of War (`age-of-war`) | unverified / none | `Octo-Industries/Age-of-War/` is Ruffle/Flash runtime content. Ruffle may provide browser-local shared storage, but game save semantics/export were not verified. |
| Angry Birds Epic (`angry-birds-epic`) | unverified / none | `Octo-Industries/Angry-Birds-Epic/game.json`; no game-save adapter or confirmed persistence integration found. |
| B-Cubed (`b-cubed`) | unverified / 3 | `Octo-Industries/B-Cubed/scripts/bcubed.js` has storage markers; manifest describes 30 levels. Could be a simple progression pilot only after exact completed-level representation and restore behavior are verified. No adapter currently. |
| Baggio Magical Kicks (`baggio-magical-kicks`) | unverified / none | `Octo-Industries/Baggio-Magical-Kicks/game.json`; no persistence marker or adapter confirmed. |
| Ballistic (`ballistic`) | unverified / none | `Octo-Industries/Ballistic/main.js` and bundled `pixi.js` have storage/save markers. The bundle/library hit is not proof of player progression persistence. |
| Block Blast (`block-blast`) | unverified / none | Unity WebGL payload under `Octo-Industries/Block-Blast/`; no readable structured save adapter identified. Unity PlayerPrefs/IDBFS behavior and export path need runtime inspection. |
| Bloons Tower Defense 5 (`bloons-td-5`) | unverified / none | `Octo-Industries/Bloons-TD-5/` uses Ruffle runtime. Flash save objects may be browser-local; game-specific state and migration are unverified. |
| Brotato (`brotato`) | unsupported / 0 | Manifest in `Octo-Industries/Brotato/game.json` explicitly says unsupported. Local Godot payload has storage markers (`payload/index.js`); no supported capture/restore interface. Keep unsupported until inspected and tested. |
| Cookie Clicker (`cookie-clicker`) | unverified / none | `Octo-Industries/Cookie-Clicker/main.js` has save/storage markers. Incremental currency, upgrades, and time-based state require domain-specific rules; no adapter. |
| Dr. Driving (`dr-driving`) | unverified / 3 | `Octo-Industries/Dr-Driving/app.html` includes runtime storage markers; WebAssembly save representation is not validated. No adapter. |
| Drive Mad (`drive-mad`) | unverified / none | `Octo-Industries/Drive-Mad/webapp/index.js` and `source_min.js` contain storage markers. Exact progress representation and mergeability are unverified. |
| Eaglercraft (`eaglercraft-26-2`) | unverified / none | `Octo-Industries/Eaglercraft-1-8-8/eaglercraft-original.html` contains storage markers. Worlds/settings may be browser-local and large; requires separate world export/import analysis. |
| Endless Siege (`endless-siege`) | unverified / none | `Octo-Industries/Endless-Siege/dist/bundle.js` and nested game bundle contain storage markers. Bundle internals and player state are unverified. |
| Grand Theft Auto III (`gta-3`) | unverified / 1 | `Octo-Industries/GTA-3/index.js` and `game.js` have storage markers; port save format and game-world state must be inspected. Level-only merging is not sufficient. |
| Grand Theft Auto: Vice City (`gta-vice-city`) | unverified / 1 | `Octo-Industries/GTA-Vice-City/game.json`; no readable storage marker found in the scan. Native/Wasm save behavior and data format remain unverified. |
| Head Soccer (`head-soccer`) | unverified / none | `Octo-Industries/Head-Soccer/scripts/c3runtime.js` has storage markers; Construct runtime internals and save fields are unverified. |
| Hill Climb Racing (`hill-climb-racing`) | unverified / 3 | `Octo-Industries/Hill-Climb-Racing/app.html`, `game.html`, and `hcr.js` have storage markers. Currency, upgrades, and vehicle progression cannot be merged as simple maxima. |
| Idle Mining Empire (`idle-mining-empire`) | unverified / none | `Octo-Industries/Idle-Mining-Empire/game.js` has storage markers. Currency/income/offline accrual need explicit rules; no adapter. |
| Iron Snout (`iron-snout`) | unsupported / 0 | Manifest in `Octo-Industries/Iron-Snout/game.json` explicitly says unsupported. `html5game/IronSnout.js` has storage markers, but no verified persistent progression contract. |
| Krillion (`krillion`) | unsupported / 0 | `Octo-Industries/Krillion/game.json` says external-only/external-required and intentionally unavailable without redirecting. No local game save to sync. |
| Miragine War (`miragine-war`) | unverified / none | `Octo-Industries/Miragine-War/` is Ruffle/Flash content. Possible Ruffle-local save state is not confirmed or exportable through a game adapter. |
| Monkey Mart (`monkey-mart`) | unverified / none | `Octo-Industries/Monkey-Mart/` includes Unity loader/runtime and bundled game assets; generic runtime markers do not identify a safe save schema. |
| PvZ2 Gardendless (`pvz2-gardendless`) | game-managed / 3 | Strongest evidence: `Octo-Industries/PvZ2/docs/save-store.js` mirrors `PvZ2_*` localStorage keys to IndexedDB and offers JSON export/import; `docs/sync/cloud-sync.js` has separate Firebase sync. See Section 13. |
| Ragdoll Archers (`ragdoll-archers`) | unverified / none | Unity WebGL payload in `Octo-Industries/Ragdoll-Archers/`; no game adapter or verified save format. |
| Ragdoll Drop (`ragdoll-drop`) | unverified / none | `Octo-Industries/Ragdoll-Drop/README.md` and Unity payload; no repository-level structured save adapter identified. |
| Ragdoll Hit (`ragdoll-hit`) | unverified / none | Unity WebGL payload in `Octo-Industries/Ragdoll-Hit/`; save format and browser persistence need runtime inspection. |
| Red Ball 4 (`red-ball-4`) | unverified / none | Unity WebGL payload in `Octo-Industries/Red-Ball-4/`; no readable save adapter identified. Offline caching is not proof of save portability. |
| Shadow Fight 2 (`shadow-fight-2`) | unverified / none | `Octo-Industries/Shadow-Fight-2/game-interface.js` and generated game files have storage markers. RPG inventory/currency/progression need game-specific parsing and validation. |
| Stickman Hook (`stickman-hook`) | unverified / none | `Octo-Industries/Stickman-Hook/bundle.js` has storage markers. Bundle-level hit does not establish save keys or merge rules. |
| Subway Surfers: New York (`subway-surfers-new-york`) | unverified / none | `Octo-Industries/Subway-Surfers/js/main.js` and `vendor.js` contain storage markers. Score, missions, currency, and consumables require specific rules. |
| Tap Tap Shots (`tap-tap-shots`) | unverified / none | `Octo-Industries/Tap-Tap-Shots/scripts/c3runtime.js` has storage markers; Construct-managed state is not exposed through an adapter. |
| Tiny Fishing (`tiny-fishing`) | unsupported / 0 | Manifest in `Octo-Industries/Tiny-Fishing/game.json` explicitly says unsupported. `html5game/uph_cookieManager.js` and `TinyFishing.js` expose storage-related code, but no supported save contract. |
| Toss the Turtle (`toss-the-turtle`) | unverified / none | `Octo-Industries/Toss-The-Turtle/` uses Ruffle; game-specific Flash save semantics and export remain unverified. |
| Turball (`turball`) | unsupported / 0 | Manifest in `Octo-Industries/Turball/game.json` explicitly says unsupported; no storage marker or adapter identified. |
| Web Dashers (`web-dashers`) | unverified / none | `Octo-Industries/Web-Dashers/game.json`; no storage marker/adapter identified. Treat as non-syncable until game behavior is directly validated. |

**Inventory conclusions:**

- PvZ2 is the only title explicitly classified `game-managed`; five titles explicitly declare `unsupported` (Brotato, Iron Snout, Krillion, Tiny Fishing, Turball). The remaining catalog entries are unverified, not confirmed non-persistent.
- The hub save framework is game-agnostic and local. Its `registerAdapter()` is referenced only by `persistence.mjs` and its test; no game registers one. `app.js` reads save/status data but cannot restore an unregistered game.
- The repository scan cannot reliably distinguish game state from analytics, cache, settings, or engine-internal storage in minified/compiled payloads. Runtime export/restore tests are required before enabling cloud sync for each title.
- Multiple profiles/save slots are not currently declared in game manifests. The hub's local API supports `gameId:slotId`, but no game's actual profile model has been connected.

## 7. Existing Local and Cloud Save Mechanisms

| Mechanism | Scope and evidence | Limitation |
|---|---|---|
| Hub preferences/statistics | `persistence.mjs` stores favorites, recent IDs, play counts, tickets, stats, saves, and backups; IndexedDB state is mirrored to localStorage and old keys remain live for compatibility. | Origin/device-local; no Supabase upload/download. Hub play stats are not game-engine save data. |
| Hub generic save record | Per `gameId`/`slotId` JSON payload, version, metadata, timestamp, checksum, up to 10 backups; import/export and adapter contract exist. | No production adapters or game calls. Checksums detect accidental corruption but are not anti-cheat/authenticity. |
| PvZ2 local | `docs/save-store.js` wraps localStorage writes for `PvZ2_*`, mirrors into IndexedDB, restores missing local keys, and offers `PVZSave.exportFile()`/`importFile()`. | Browser-origin-local; IndexedDB is not shared with a different origin/device. Import replaces tracked keys, so preserve pre-import snapshots. |
| PvZ2 Firebase | `docs/sync/cloud-sync.js` uses anonymous Firebase Auth and Firestore. | Timestamp last-writer-wins for the whole save; no structured domain merge. See Section 13. |
| Cookies / internal databases | Storage markers occur in some game wrappers and compiled runtimes; Unity, Godot, Ruffle, and Construct may own state internally. | No catalog-wide verified map of key names, expiry, slot model, or export function. Do not scrape/merge opaque engine storage. |

No evidence was found for a shared customer cloud-save service across games. A cross-domain import can only execute on the old domain or use an explicit customer-provided export.

## 8. Existing Authentication Assessment

- The current admin login is a custom password challenge/proof and HMAC session implementation in `supabase/functions/_shared/auth.js`, not Supabase Auth. Admin token/session semantics are documented in `README.md` and covered by tests.
- The public hub has no customer registration, sign-in, sign-out, password recovery, or Supabase Auth client initialization. The helper's `auth.getUser()` assumes a client that is not currently created by the public site.
- Do not replace admin auth with customer auth or share customer tokens with admin endpoints. Add a clearly separate player auth flow using Supabase Auth and the same Supabase project.
- Supabase user IDs are suitable cross-domain identities when a customer signs into the same account. Browser sessions themselves are origin-scoped; each browser/device will need its own authenticated session.
- Supabase dashboard configuration for email confirmation, password reset, OAuth provider enablement, site URL, and allowed redirects is **unverified**.

## 9. Database and RLS Requirements

Current progress RLS scopes reads to `auth.uid() = user_id`; the RPC checks the same identity and executes with `SECURITY DEFINER`. The migration grants authenticated users select, not direct writes. This is a useful identity boundary for its narrow level counter, but it does not supply game-level isolation, revisions, field validation, offline reconciliation, or anti-cheat.

For a general service, require:

- Every save, backup, operation receipt, and object path is keyed to `auth.uid()`; no caller-supplied user ID can select another user's row.
- Enable RLS on every customer table. Deny `anon`; authenticated reads are owner-only. Prefer authenticated RPC writes for validated atomic merge instead of direct payload updates.
- Validate game ID against a server-side allowlist, schema/save version, slot ID, JSON shape, field bounds, and body/row size. Reject unknown versions safely and retain the prior valid revision.
- `revision`/ETag compare-and-set, row locking, and unique operation IDs must make simultaneous saves and retries idempotent.
- Rate-limit per authenticated user and operation class; do not reuse admin rate-limit identities or expose service-role keys to the browser.
- Index by `(user_id, game_id)` and `(user_id, game_id, slot_id)`; use cascade deletion or an explicit deletion workflow for all player rows, revisions, and private storage objects.
- Configure backup/restore and retention before migration. Test export/delete with a non-production account before enabling customer data collection.

## 10. Proposed Synchronization Architecture

1. Supabase Auth creates a customer identity. The public hub initializes a browser-safe client using the project's publishable/anon key; never embed the service-role key.
2. A shared `GameSaveAdapter` registered per game exposes `capture`, `validate`, `migrate`, `restore`, `summarize`, and optionally `merge`. It declares schema version, slot/profile identity, limits, and merge capabilities. Existing `createGameAdapter()` is a potential local contract, but should be extended only after checking compatibility and game behavior.
3. A central `GameSaveSyncService` coordinates local capture, authenticated cloud fetch, server merge, local restore, pending offline operations, conflict UI, and verified-success state. It is separate from admin API modules.
4. Supabase Postgres is authoritative after login/sync. Browser storage remains a cache and a durable offline queue, not a second authority. A local change is not marked synced until the server confirms the operation and returned canonical revision.
5. Use an authenticated database RPC or a dedicated authenticated Edge Function for writes. RPC/handler derives the user from the JWT, validates version/size, merges under a transaction/row lock, records idempotency, and returns the canonical merged save/revision. Keep existing admin functions and auth unchanged.
6. On sign-in/new domain, load cloud state before applying local state. Merge local state using the game's rules, upload once atomically, then restore the returned canonical state. On network failure, retain both local and cloud candidate state and show pending status; never silently start from a lower default.
7. Reconcile offline queue entries on reconnect in deterministic order. Coalesce only replaceable state such as settings; retain distinct achievements/completion events and idempotency identifiers.

**Authority policy:** no local write or stale deployment may lower monotonic confirmed fields. Opaque full-save conflicts must preserve both snapshots and require a game-specific choice; they must not be resolved by comparing JSON size or raw timestamps.

## 11. Conflict Resolution Rules

Rules apply only after a game adapter proves the field's semantics. The server validates/merges; clients cannot be trusted to assert “legitimate” achievement.

| Field class | Safe default rule | Restrictions |
|---|---|---|
| Highest completed level/era | `max(validated cloud, local)` | Bound to known game level/era; distinguish reached from completed; reject impossible values. |
| Achievements | Set union by stable achievement ID | Preserve earned IDs; server can validate only if the game supplies trustworthy evidence. |
| Monotonic unlocks/completed missions | Set union of validated IDs | Do not accept client-provided unlocks outside the game's known registry. |
| Checkpoints | Furthest valid checkpoint in the same progression branch | Use game-defined ordering; branch/slot mismatch is a conflict, not a max. |
| Settings | Explicit latest-update policy with server revision tie-break | Per-key merge only; do not overwrite game progression because a setting changed later. |
| Currency and score-like balances | No max/sum by default; preserve verified event ledger or block auto-merge | Additive merges duplicate rewards; max can mint currency. Existing backend does not verify game events. |
| Purchases/items | Unique immutable purchase/reward IDs, idempotent ledger; otherwise preserve both and require resolution | Never merge quantities from snapshots blindly; consumables must not duplicate. External store receipts remain authoritative. |
| Opaque whole-save document | Keep immutable local/cloud backups; select only by confirmed revision after no semantic merge is possible; request user choice when divergent | Timestamp-only last-writer-wins is unsafe. Never delete losing source before explicit successful recovery. |

**Per-title decision at audit time:** all titles except PvZ2 lack a verified adapter/schema. Their current automatic merge policy must be **disabled**. B-Cubed is a plausible first candidate for max completed-level plus completion-set union after inspecting its exact level state. Economy/RPG/vehicle games require field-level rules. Ruffle, Unity, Wasm, and opaque bundle saves remain backup/import-only until their internal format is understood.

**Legitimacy limitation:** browser-delivered game code and client save files are user-modifiable. Shape checks and known-range validation reject corruption and obvious manipulation but cannot prove a level was earned. Strong anti-cheat requires server-authoritative game simulation or signed game events; do not promise authoritative legitimacy for client-only titles.

## 12. Existing Customer Progress Migration Strategy

1. Identify whether the Vercel origin is still online and which games actually stored saves there. The repository cannot inspect an old browser profile or Vercel deployment.
2. While the old origin remains accessible, run an explicit migration/export page on that origin. It may read only that origin's storage and should export per-game IDs, source build/schema version, slot, payload, timestamps, and a checksum. The checksum is corruption detection, not proof of authenticity.
3. Preferred path: customer signs into the old app (if available) and requests a short-lived, single-use transfer token bound to the destination Supabase account. Avoid sending raw saves through logs, email, URL query strings, or an untrusted third party.
4. Alternative: export a file from the old origin and import it after authenticating on GitHub Pages. Validate game/schema/size, preview conflicts, retain original local file and current cloud state, merge with game rules, and report successful canonical upload before declaring migration complete.
5. If Vercel has been shut down, direct users to visit the old Vercel URL on the browser/device that owns the save or use a previously exported backup. If neither is accessible, recovery is not possible from GitHub Pages alone; communicate that limitation rather than claiming automatic migration.
6. Keep imports idempotent with operation IDs; store a backup of pre-import cloud/local state. Never clear browser saves or mark an old source retired until a verified upload and restore test succeeds.
7. For game data currently on Firebase, offer a separate PvZ2 export/transfer path; do not assume Firebase anonymous UID equals Supabase user ID.

## 13. PvZ2 Firebase Migration Considerations

**Verified behavior:**

- `Octo-Industries/PvZ2/docs/save-store.js` captures `PvZ2_*` localStorage keys, mirrors writes to IndexedDB, restores absent local keys on boot, and supports `pvzge-save` JSON export/import.
- `Octo-Industries/PvZ2/docs/sync/cloud-sync.js` uses Firebase SDK 10.14.1 dynamically loaded from `https://www.gstatic.com/firebasejs/...`, signs in anonymously, and stores `{data, updatedAt, deviceId, saveVersion}` at `users/{uid}/saves/main`.
- It synchronizes on startup, online/visibility events, and while dirty; uploads are limited to 900 KiB and up to three losing snapshots are retained in Firestore.
- `Octo-Industries/PvZ2/firestore.rules` restricts documents to `request.auth.uid == uid`. The Firebase config example uses placeholders; whether a production config is currently present/active must be checked without publishing its values.
- On conflict, the newer timestamp wins as a whole document. A later local write can replace remote data; a newer remote save may be offered to the player. There is no field-level merge or transaction/compare-and-set protecting two simultaneous writers.
- Anonymous Firebase identity is browser persistence. Different browser/device/origin may create a different UID, so it does not provide the requested cross-device customer identity.

**Migration requirements:**

- Export a pre-migration snapshot, import into the authenticated Supabase account through PvZ2's own adapter, preserve the Firebase copy read-only during a rollback window, and verify in-game restore before considering it migrated.
- Do not merge the PvZ2 JSON object generically. Inspect each `PvZ2_*` key and distinguish levels, inventory, currency, settings, downloaded community-level cache, and consumables. Keep the existing exclusion of `PvZ2_GitHubLevels` only if product owners confirm it remains re-downloadable and non-player-authored.
- Keep Firebase and Supabase writes from racing during transition. A controlled one-way import/dual-read period is safer than two independent writable authorities. Set an announced freeze/maintenance window only if required and approved.
- Decide whether to bundle the Firebase SDK locally or retain a narrowly justified backend SDK delivery. The current runtime dynamically loads JavaScript from `gstatic`; review it against the repository's local-asset policy.
- Review Firestore anonymous-auth/provider settings, allowed domains, billing, and data retention in Firebase Console. None are visible from the repository.

## 14. Security, Privacy, and Reliability Risks

| Risk | Evidence / impact | Mitigation required before launch |
|---|---|---|
| Cross-account access | Current narrow RPC verifies `auth.uid`; no general customer save table exists. | Per-row owner RLS plus RPC identity derivation; test two users against read/write/delete paths. |
| Client-forged progress | `update_highest_level` accepts any positive integer and has no game bound or proof. | Per-game schemas/ranges, server-side merge, abuse limits; state anti-cheat limits plainly. |
| Stale-load fallback | `loadGameProgress()` catches errors and returns level 1. | Treat network/auth errors as unavailable; preserve local state and show retry/pending, never apply fallback as cloud truth. |
| Concurrent updates | PvZ2 reads and writes a document using timestamps; general helper uses GREATEST only for one field. | Transactional merge with revision and idempotency. Test concurrent browser/device writes and retry duplication. |
| Offline loss | Hub local persistence exists but no customer cloud queue. PvZ2 has dirty flags but timestamp winner behavior. | Durable IndexedDB queue; no delete-before-ack; backoff and resume after interrupted uploads. |
| Privileged key exposure | `.env.example` explicitly says service-role key belongs only in Edge Functions; scan found no potential credentials. | Keep browser limited to publishable key; never inject secrets in Pages build variables/artifacts. |
| Admin/customer auth mix-up | Admin uses custom HMAC sessions; customer system would use Supabase Auth. | Separate routes, roles, claims, rate limits, UI state, and tests; preserve current admin login. |
| Import abuse/corruption | Hub checksums exist; they are client-computable and do not authenticate payloads. | Size/schema/version limits, JSON depth/field constraints, backups, safe rollback, user confirmation. |
| Privacy/account deletion | Current progress FK cascades from `auth.users`; broader save tables/storage are not defined. | Define self-service deletion/export policy and verify cascade/Storage cleanup and retention. Minimize metadata. |
| Runtime dependency | PvZ2 loads its Firebase SDK from `gstatic`; legacy hosting artifacts may run elsewhere. | Verify runtime network policy, third-party scripts, and external deploy inventory before decommissioning. |

## 15. Files and Components to Modify in an Approved Implementation

This is a future scope list, not authorization to edit them now.

| Component | Likely future work |
|---|---|
| `supabase/migrations/` | Additive customer save, operation/idempotency, revision/backup, indexes, RLS, and merge RPC migration after staged schema review. Audit the existing workspace-only `20261203000000_user_progress.sql` before deciding whether to retain or supersede it. |
| `Octo-Industries/shared/` | Evolve the current `game-progress.ts` into a typed sync client only if it fits the build; implement auth-aware load/error semantics, offline queue, merge protocol, and status reporting. |
| `Octo-Industries/BehindTheScenes/hub/persistence.mjs` | Integrate local snapshots with cloud state without breaking compatibility keys, checksums, backups, or existing save export/import. |
| `Octo-Industries/BehindTheScenes/hub/app.js` and auth UI modules | Add separate customer sign-in/account/session controls and recovery state; keep admin navigation and auth untouched. |
| Per-game source and `game.json` | Add adapters and precise `saveStatus`, `saveLevel`, version, slot, network, and test metadata only after game-specific validation. Do not bulk-register every title. |
| `Octo-Industries/PvZ2/docs/sync/` and `docs/save-store.js` | Add a PvZ2-specific Supabase adapter/import process; retain backups and Firebase rollback path until validated. |
| `supabase/config.toml`, `supabase/functions/`, `.github/workflows/supabase-functions.yml` | Add a narrowly authenticated function only if RPC is insufficient; preserve the current admin no-JWT behavior and deployment semantics. |
| `.github/workflows/pages.yml`, `scripts/build-pages-site.mjs`, `scripts/publication-policy.mjs` | Only if customer auth/build-time public config, safe source inclusion, or tests require changes. Keep the existing Pages workflow as the sole deploy workflow. |
| `supabase/functions/_shared/http.js` and tests | Remove the legacy Vercel CORS origin only after external usage review and update test coverage. |
| `functions/api/roadmap.js`, `functions/_lib/`, `.cloudflare-dist/`, Render redirect code/tests | Decide retention/removal only after confirming external deployment ownership and URL usage. These are not Vercel configuration and must not be deleted speculatively. |
| `e2e/`, Supabase function and game tests | Add multi-account, merge, offline, import, route, RLS, recovery, and adapter-specific test coverage. |

## 16. Proposed Additive Database Shape

Final types and payload sizes must follow per-game measurement. A starting design for review:

```text
player_game_saves
  user_id uuid references auth.users on delete cascade
  game_id text
  slot_id text
  save_version integer
  revision bigint
  payload jsonb                 -- bounded structured state; use private Storage for large blobs
  progress_summary jsonb        -- validated, non-authoritative display summary
  payload_hash text             -- corruption detection, not anti-cheat
  updated_at timestamptz
  primary key (user_id, game_id, slot_id)

player_save_operations
  user_id uuid
  operation_id uuid             -- unique per user, retry-safe
  game_id text
  slot_id text
  resulting_revision bigint
  created_at timestamptz
  unique (user_id, operation_id)

player_save_revisions            -- optional bounded recovery history
  user_id uuid
  game_id text
  slot_id text
  revision bigint
  save_version integer
  payload jsonb or private object pointer
  created_at timestamptz
  primary key (user_id, game_id, slot_id, revision)
```

An authenticated `merge_player_save` RPC should derive `user_id` from `auth.uid()`, validate the game/schema/size, lock the current row, deduplicate `operation_id`, apply registered server-side merge rules, write a new revision, retain a bounded prior revision, and return the canonical state. Deny anonymous access. Enable owner-only RLS for reads and backups; do not grant clients direct updates that bypass merge. For large opaque Unity/world saves, measure first and use a private Supabase Storage bucket with owner-folder policies and DB metadata/revisions rather than placing arbitrary blobs in rows. Migration remains additive and must be applied only after staging, backup, and approval.

## 17. Required Testing Strategy and Matrix

| # | Scenario | Expected result / gate |
|---:|---|---|
| 1 | Level 3 on one deployment, level 5 on another | Authenticated merge returns level 5; lower snapshot is retained in history if it contained distinct state. |
| 2 | Level 5 then stale level 3 | Level remains 5 after retry/reopen; no stale local restore can reduce it. |
| 3 | Achievements on separate devices | Stable-ID union preserves both, with duplicate imports idempotent. |
| 4 | Existing unlocked content | Confirmed unlock IDs are never removed by stale state; unknown IDs rejected/quarantined. |
| 5 | Two simultaneous saves | Transaction/revision logic yields a deterministic canonical merge, no lost confirmed fields. |
| 6 | Offline then reconnect | Queue survives restart, reconciles after auth/network return, shows pending until server acknowledgment. |
| 7 | Change browser | Same Supabase account loads canonical save after sign-in; browser-local cache is not mistaken for another account. |
| 8 | Change hosting domain | GitHub Pages and any retained legacy origin resolve to the same user save after authentication. |
| 9 | Import old Vercel save | Old-origin export/import is explicit, validated, backed up, and acknowledged before local deletion. |
| 10 | No existing account | Guest/local save remains intact; sign-up and later linking migrate it once without data loss. |
| 11 | Sign out/back in | No prior user's cached save leaks; next account loads only their own rows. |
| 12 | Two distinct customers | RLS/RPC tests prove neither can read, write, import into, nor delete the other's saves. |
| 13 | Invalid/corrupted save | Bad hash/schema/version/size/impossible fields rejected; prior good state remains recoverable. |
| 14 | Existing per-game saving | Adapter regression tests verify native save behavior/export/restore for each enabled title. Unsupported games remain untouched. |
| 15 | Admin auth/workflows | Existing admin login, catalog, feedback, jobs, roadmap, proposals, and RLS tests stay green. |
| 16 | GitHub Pages build/deploy | CI builds/subpath assets, artifact scan passes, launch routes and Supabase URL work in staging, then production Actions deployment is verified. |
| 17 | No Vercel runtime dependency | Static/runtime scan, network inspection, workflow inventory, and external dashboard check show no required Vercel API/asset/auth endpoint. |

**Executed in this audit:** `npm run test:all` passed (47 backend, 42 frontend, 2 tooling tests); `npm run check` passed (45 source files); `npm run security:scan` passed (0 potential credential findings across 4,971 scanned text blobs). `npm run test:e2e` was attempted but the local Playwright Chromium headless executable is absent, so browser tests could not run; this is an environment prerequisite failure, not a confirmed application test failure. The Pages build, deploy, live Supabase tests, and matrix scenarios were not run. The Pages build was skipped because it deletes/recreates the current `dist/` directory.

## 18. Performance and Cost Considerations

- Measure save payload bytes, update frequency, active users, and backup retention per game before selecting Postgres JSONB versus private Storage. PvZ2 already enforces a 900 KiB Firestore document cap; that does not establish suitable Supabase limits.
- Send deltas/events for high-frequency games only if merge semantics and queue compaction are reliable. Debounce/coalesce settings and snapshots, but never drop unique completion/reward events.
- Keep a bounded revision window and rate-limit writes. Avoid unbounded full snapshots, per-frame writes, and global scans. Add indexes to match owner/game/slot access patterns.
- Supabase Auth and Postgres usage share the existing project; check current plan quotas, database size, egress, Storage, backup/PITR, and Edge Function invocation cost in the dashboard. No project usage/billing data was available in this audit.
- For static games, Pages serving remains independent of save backend uptime; offline gameplay must continue locally while sync is visibly pending.

## 19. Deployment and Cutover Procedure

1. Confirm production Supabase project, migration history, Auth settings, backup/restore, deployed function configuration, Firebase project, Vercel project/domain status, and old-origin exportability. Record a rollback owner and support contact.
2. Build/test in an isolated staging copy/database; do not point staging at customer tables. Add additive migrations and verify RLS with separate users and anonymous access.
3. Pilot one reversible, well-understood game. Run local/cloud merge, import/export, concurrency, offline, account deletion, and Pages subpath checks. Preserve all old local/cloud copies.
4. Roll out customer auth and sync behind an opt-in/feature flag. Do not change admin auth or existing game payloads. Monitor errors, upload sizes, merge conflicts, queue age, rate limits, and per-user access denials.
5. Add adapters title by title, with an explicit unsupported/unverified state for opaque engines. Keep PvZ2 Firebase readable during its separate import/rollback phase.
6. Verify fresh Pages artifact, Actions deployment, public game launch URLs, `/admin/`, hash/deep links, Supabase calls, auth redirects, and old bookmarks using both staging and production smoke tests.
7. Only after confirmed no Vercel traffic/callers remain, remove the Vercel CORS origin and any Vercel project variables/config in the external dashboard. Keep a documented redirect/retirement period for customer bookmarks. Do not assume GitHub Pages can control the old Vercel domain.
8. Retire Firebase or other old save backends only after export and restore success rates meet an agreed threshold and recovery copies are retained for the agreed period.

## 20. Rollback and Recovery Strategy

- Keep each pre-merge cloud revision and the device/import source until the player has restored the canonical result successfully. Mark a queue item synced only after server acknowledgment.
- Provide per-game restore-from-history and export download. A failed parse, migration, or restore must leave the previous local snapshot untouched.
- Roll back app code independently from additive schema; avoid destructive migrations or dropping old columns/tables during rollout. Keep old schema readers available until all clients migrate.
- If server merge is unhealthy, disable new writes behind a flag while allowing local play and queue retention. Do not fall back silently to a competing Vercel authority.
- Retain the PvZ2 Firebase copy and current local backups until the Supabase copy has been verified in game. Document Firebase reversal steps and avoid dual-writer ambiguity.
- Test account deletion and recovery in staging. Establish database backups/PITR and Storage object cleanup before general availability.

## 21. Prioritized Implementation Roadmap

| Priority | Phase | Exit criteria |
|---:|---|---|
| P0 | Production discovery and preservation | Confirm Pages/Vercel/Render/Cloudflare status, Supabase project and migrations, Firebase config/data, authentication settings, backups, and exportable old-origin saves. Resolve the current untracked progress draft with its owner; no destructive actions. |
| P1 | Save format inventory | For each game, document native keys/files, profile slots, versioning, size, export/import, currencies/rewards, and launch restore order. Update classifications only from evidence. |
| P2 | Auth and schema design | Approve customer identity/UX, additive table/RPC design, RLS tests, retention, privacy/deletion, rate limits, and cost envelope in staging. Keep admin auth unchanged. |
| P3 | Central service foundation | Implement authenticated client, queue, idempotent atomic merge, recovery history, conflict telemetry, and two-account security tests. Do not enable every game. |
| P4 | Low-risk pilot | Integrate one game with a verified monotonic progression schema (candidate: B-Cubed after code/runtime validation); prove all 17 scenario families relevant to that game and provide opt-out/rollback. |
| P5 | PvZ2 and economy titles | Migrate PvZ2 through explicit export/account linking with Firebase backup; separately design ledgers and rules for currency, purchases, inventories, and consumables. |
| P6 | Incremental compatibility rollout | Add game adapters one by one, update manifest status/tests, and leave opaque or unsupported engines local-only until safe. |
| P7 | Hosting decommission | Verify no Vercel runtime traffic or unresolved old-origin migration, handle bookmarks, then remove only confirmed obsolete Vercel/CORS/config dependencies. Keep GitHub Pages as the sole primary host. |

## Unverified Items Requiring Repository Owner or Dashboard Access

- Is the Vercel project/domain still live, receiving traffic, or holding environment variables? Can the old origin still execute a player-controlled export?
- Are the Render redirect service and Cloudflare Pages artifacts still deployed or customer-facing? Which external DNS/domains point to them?
- Has `20261203000000_user_progress.sql` been applied to production or staging? What functions, RLS policies, Auth providers, and redirect URLs are live in Supabase?
- Does the PvZ2 deployment contain a real Firebase config, and what are Firestore/Auth usage, retention, security settings, and account-recovery options? Do not paste keys into this report.
- Which games have actual customer saves in the wild, what are their payload sizes and engine versions, and which import/export experiences are currently reachable?
- What Supabase plan/quotas, backup/PITR policy, retention requirement, and data-deletion/support policy are approved for customer progress?

**Audit disposition:** Repository findings and this implementation roadmap are complete. No implementation, migration, configuration change, or deployment was started. Proceed only after owner review and explicit approval.