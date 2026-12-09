# Game acquisition and runtime status

**Date:** 2026-12-07
**Registry source:** `Octo-Industries/BehindTheScenes/hub/catalog.js` after the 37-entry catalog sync
**Evidence rule:** Unknown, untested, or partially inspected behavior remains `unverified`; this report does not turn source URLs or manifest metadata into proof of a local acquisition.

## Explicit classifications

| Game | Acquisition | Runtime/network | Save | Test status | Evidence |
| --- | --- | --- | --- | --- | --- |
| Plants vs. Zombies 2: Gardendless | `local-payload` | `local` / `not-required` | Level 3, `game-managed` | `partial` | `PvZ2/docs/save-store.js`, `PvZ2/docs/INSTALL.md` |
| B-Cubed | `local-payload` | `local` / `not-required` | Level 3, `hub-adapter` | `partial` | Native 30-level LocalStorage times plus Supabase merge pilot |
| BitLife - Life Simulator | `local-payload` | `local` / `not-required` | Level 4, `game-managed` | `partial` | Unity 2019.4.21f1 build and manifest stored under `Octo-Industries/BitLife/`; browser launch testing still in progress |
| Brawl Stars | `external-only` | `external-required` / `required` | Level 0, `unsupported` | `not-run` | Official Supercell distribution is mobile-only; the supplied mirror is an iframe chain to a third-party Unity CDN build with no redistribution permission documented |
| Eaglercraft 26.2 | `local-wrapper` | `local` / `optional` | Level 3, `game-managed` | `partial` | `Eaglercraft-1-8-8/ARTIFACT-VERIFICATION.md`; Chromium/WebKit launch probe |
| Tiny Fishing | `external-only` | `external-required` / `required` | Level 0, `unsupported` | `not-run` | No redistribution permission is documented; launch unavailable and gameplay files excluded from public output |
| Krillion | `external-only` | `external-required` / `required` | Level 0, `unsupported` | `not-run` | `Krillion/game.json`; local launch page explicitly unavailable without redirect |
| Turball | `external-only` | `external-required` / `required` | Level 0, `unsupported` | `not-run` | Redistribution permission for the local web-build capture is not documented; launch unavailable and payload excluded from public output |

The following manifest entries carry a save-level classification, but do not yet carry hub adapter or test evidence: B-Cubed (3), Dr. Driving (3), Grand Theft Auto III (1), Grand Theft Auto: Vice City (1), and Hill Climb Racing (3). Their save status remains `unverified`.

All other registered games currently emit `unverified` for acquisition, runtime dependency, save, and test fields. They remain visible in the hub because registry presence is not the same as a completed acquisition audit.

## Current runtime reconciliation

- B-Cubed is the first cloud-save pilot. Native completion times are captured/restored through the hub adapter; server merge keeps the fastest time per level and preserves a 10-revision backup window.
- BitLife - Life Simulator is a locally hosted Unity 2019.4.21f1 WebGL build. Chromium initialized WebGL 2.0, loaded the data, framework, and WebAssembly files without external gameplay requests, and rendered the in-game BitLife menu. IndexedDB and Unity cache storage are available. The initial test remains partial: the source build requests `/main.min.js` once and produces a same-origin 404, audio requires a user gesture, and exact progression/save restoration has not yet been validated. Save classification is Level 4 (`game-managed`) until native save behavior is tested; no central hub adapter is claimed.
- Brawl Stars could not be acquired as an authorized local payload. Supercell's official Brawl Stars page links to its iOS and Android releases and provides no official browser build. The supplied UBGHyper page is a catalog/player wrapper, the direct UBGHyper game folder is only an iframe to `gamelist7.github.io`, and that nested folder loads Unity assets from a third-party jsDelivr mirror. The nested repository has no license or redistribution permission documented. No game folder, registry entry, or unavailable launch placeholder was added.
- Brotato's 163 MB local payload assembled successfully in Chromium and iPad WebKit probes. Chromium observed its local announcement API request and WebKit produced a load assertion; engine startup is partial rather than fully device-qualified. Save support remains `unsupported` until native save semantics are captured.
- Eaglercraft returned a local 200 launch and the nested runtime in Chromium and iPad WebKit probes; no required external asset was observed. Optional relay/multiplayer and enhanced network features remain unverified, and save support is browser-world state managed by the original runtime.
- Tiny Fishing's locally stored capture rendered in an earlier guarded Chromium probe, but that proves neither redistribution permission nor save support. No permission is documented, so the current manifest is `external-only`, the local page is unavailable without redirecting, and the publication policy blocks its gameplay files.
- Krillion remains unplayable because its authorized game package is unavailable. Its local page explains that limitation and does not redirect; a guarded Chromium probe returned HTTP 200 with no external requests.
- Turball's repository capture includes telemetry integrations and has no documented redistribution permission. Its current launch is unavailable without redirecting, and the publication policy blocks its gameplay assets and telemetry files.
- B-Cubed's local launch page rendered its menu without external requests. The browser reported an autoplay rejection before user interaction; this does not establish full gameplay or save behavior.

Tiny Fishing, Krillion, and Turball remain Level 0, `unsupported`; local files do not establish authorized acquisition or save support. The historical 2026-11-23 repository audit and 2026-11-27 handover should be read with this reconciliation.

## Queue and approval workflow

Acquisition and update requests are represented by the `game_acquisition_queue` table and the admin jobs endpoints:

- `POST /api/admin/jobs/acquisitions` creates a `proposed` request.
- `PATCH /api/admin/jobs/acquisitions/:id` advances it through source review, acquisition, evidence, approval, import, and update states.
- Approval requires at least one evidence record and rejects `external-only` items.
- Queue records do not create, replace, or publish a game payload by themselves.

The queue model and database migration are in `supabase/functions/_shared/acquisition-queue.js` and `supabase/migrations/20261123000000_game_acquisition_queue.sql`. Server catalog sync preserves the classification fields through `supabase/migrations/20261123010000_game_registry_classifications.sql`.

## Still unverified

No claim is made here that every game passes browser, Safari/iPad, Edge, audio, offline, 60 FPS, restart persistence, or cross-game save-isolation testing. Those results require the browser/device test pass and per-game evidence to be attached to the queue or a game-specific report.
