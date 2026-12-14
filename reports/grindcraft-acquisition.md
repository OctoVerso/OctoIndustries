# GrindCraft Acquisition and Integration Report

Date: 2026-12-13

## Completion classification

- **Acquisition:** Partially Verified - the official original mobile build was acquired and self-hosted
- **Playability:** Partially Verified - local launch, runtime initialization, canvas rendering, language selection, and game UI were tested
- **Save:** Partially Verified - the original save format and storage key were identified, but browser-close/reopen and Continue restoration were not completed
- **Overall:** Not Fully Complete - no substitute was created; save, full gameplay, physical iPad Safari, Edge, and 60 FPS measurements remain outstanding

## Repository Audit

Verified - The repository uses static game folders below `Octo-Industries/`, authoritative `game.json` manifests, generated `BehindTheScenes/hub/catalog.js`, shared branding, and `scripts/build-pages-site.mjs`.

The existing catalog sync was reused. No shared hub, persistence, routing, or save architecture was changed.

## Artifact Verification

Verified - The requested target is GrindCraft, but the supplied antarttycoon page is not an authentic GrindCraft delivery:

- The supplied detail page labels itself GrindCraft.
- Its splash page launches `/game/index.html`.
- That `/game/index.html` is Ant Art Tycoon, not GrindCraft.
- The supplied page's "How to play" text describes a tile-matching memory game.

The wrong Ant Art Tycoon payload was not imported or registered.

The legitimate original source was identified at `https://grindcraft.com`. Its official game shell selects `/game_mobile/index.html` for mobile devices. That route contains the actual GrindCraft OpenFL runtime and is the acquired artifact.

Evidence:

- `Octo-Industries/GrindCraft/index.html`
- `Octo-Industries/GrindCraft/original/index.html`
- `Octo-Industries/GrindCraft/GrindCraft.js`
- `Octo-Industries/GrindCraft/game.json`

The official desktop route `/game/index.html` currently serves Ant Art Tycoon. This is a source-site identity mismatch, not a valid GrindCraft desktop artifact. The mobile build is therefore the verified original GrindCraft source used for localization.

## Engine, Runtime, and Payload

- Engine: OpenFL/Haxe compiled JavaScript
- Entry: `index.html` calls `lime.embed("GrindCraft", "openfl-content", 0, 0, ...)`
- Runtime: `GrindCraft.js`
- Rendering: HTML canvas
- Input: Mouse and touch
- Audio: Local MP3 and OGG files
- Fonts: Local Arial and Minecraftia font formats
- Data: Local XML maps, localization files, settings, and images
- Asset count: 783 repository files in the game directory
- Local payload size: approximately 19 MB

The runtime made no external-host requests in the official mobile browser probe. All observed requests were to `grindcraft.com/game_mobile/...`.

## Extraction and Preservation

Verified - The original mobile entry page, runtime, images, audio, fonts, XML maps, localization data, and settings were acquired from the official source and stored in the repository.

The exact original entry page is preserved at:

- `Octo-Industries/GrindCraft/original/index.html`

The launch compatibility page at `Octo-Industries/GrindCraft/index.html` changes only the missing favicon reference and receives the existing Octo branding references. The original runtime remains at `Octo-Industries/GrindCraft/GrindCraft.js`.

No reconstruction, clone, imitation, or substitute was created.

## Dependency and Offline Capability

Verified - The localized game runtime and gameplay assets are repository-hosted.

- Required runtime files: local
- Required images: local
- Required audio: local
- Required fonts: local
- Required XML/localization/settings: local
- Required original-host dependency: none observed
- External analytics, ads, and tracking: none in the localized runtime

Offline startup is expected to work from a local static server, but a browser restart with the server unavailable was not performed.

## Save and Persistence

Partially Verified - The original runtime source identifies a native OpenFL `SharedObject` save manager:

- Save object name: `GrindCratfData` (the runtime's spelling)
- Storage key: `<window.location.pathname>:GrindCratfData`
- Save payload: progression/inventory/achievement/grind-menu data
- Save behavior: `SAVE_MANAGER.saveData(...)` is called by progression actions

This supports a save-level 3 progression classification. It does not establish exact mid-level state restoration. A full save, close, reopen, and Continue test remains Not Tested.

The catalog declares `saveStatus: "game-managed"` and `saveLevel: 3`. It does not claim hub-adapter capture or exact full-state restoration.

## Playability and Browser Compatibility

Verified:

- Local launch returns HTTP success
- `GrindCraft.js` initializes
- A canvas is created at the tested viewport
- `lime` is initialized
- No request failures occurred
- No page errors occurred
- The language selection screen appears
- Selecting English opens the GrindCraft game UI

Tested viewport:

- Chromium emulation: 390x844

Not Tested:

- Physical iPadOS Safari
- Microsoft Edge
- Desktop browser interaction beyond the launch/UI check
- Full campaign progression
- Touch gesture sequence
- Audio playback
- Fullscreen
- 60 FPS frame-time measurement
- Browser-close/reopen persistence

## Hub Integration

Verified - Catalog synchronization discovered 38 games and generated a GrindCraft entry:

- ID: `grindcraft`
- Title: GrindCraft
- Category: Idle
- Launch: `/Octo-Industries/GrindCraft/index.html`
- Source manifest: `Octo-Industries/GrindCraft/game.json`
- Banner: `Octo-Industries/GrindCraft/hub-banner.svg`
- Catalog: `Octo-Industries/BehindTheScenes/hub/catalog.js`

The catalog sync regression test passed.

The local hub loaded the generated catalog with 38 entries and exposed the GrindCraft registry entry. A rendered game-card/search interaction was not browser-tested.

## Collection Integrity

Verified - Catalog synchronization discovered 38 manifest-backed games. The generated catalog contains the new GrindCraft ID and no duplicate ID was reported by the sync test.

## Multiplayer and Update Status

- Multiplayer: Not Applicable - GrindCraft is a single-player game.
- Update detection: Not Applicable - no update workflow was run.
- Source version: cachebuster `741017` from the official mobile runtime

## Remaining required work

1. Complete save/close/reopen/Continue testing with a real progression action.
2. Test save isolation against a second game.
3. Test physical iPad Safari and Edge.
4. Measure sustained frame rate and frame-time stability.
5. Test full campaign controls, audio, fullscreen, and touch.
6. Render and verify the hub game card, search, category, detail route, and Play link.
