# Cross-deployment game progress

The `user_progress` row is shared by every deployment connected to this Supabase project. Apply `supabase/migrations/20261203000000_user_progress.sql` before using the client helper.

## Client setup

The public hub and supported games use the shared Octo customer identity,
provided by `getOctoAccount` in
`Octo-Industries/BehindTheScenes/hub/customer-account.mjs`. B-Cubed reuses this
account client; it does not create a game-specific account. See
[`octo-accounts.md`](./octo-accounts.md) for the account UI, session, and future
game-adapter contract.

The workspace-wide helper below is retained as a compatibility API for callers
that already have an authenticated `@supabase/supabase-js` client. The client
must be initialized with the same project URL and public/publishable key in both deployments:

```ts
import { createGameProgressService } from "../shared/game-progress";

const { saveLevelProgress, loadGameProgress } =
  createGameProgressService(existingSupabaseClient);
```

The workspace-wide helper is a compatibility API only. Game saves use the additive
`merge_player_save` RPC, which derives the owner from `auth.uid()`, isolates saves
by game and slot, deduplicates operations, merges B-Cubed completion times, and
retains bounded revisions. Supabase customer sessions are separate from administrator
authentication. Production cloud sync is disabled unless the build explicitly sets
`OCTO_CUSTOMER_CLOUD_SYNC=true`; offline writes remain in the local save queue until
authentication and network connectivity return.

`saveLevelProgress(levelCompleted)` returns the final stored level, or `null` when nobody is signed in. `loadGameProgress()` returns level 1 when no user is signed in or no cloud row exists; it throws if the cloud request fails, so a network or authorization error cannot be mistaken for a new level-1 save. Connect the following handlers to the game's real level setter, completion callback, and sign-in success callback:

```ts
type SetGameLevel = (level: number) => void;

async function onGameStarted(setGameLevel: SetGameLevel): Promise<void> {
  setGameLevel(await loadGameProgress());
}

async function onLevelCompleted(
  completedLevel: number,
  setGameLevel: SetGameLevel,
): Promise<void> {
  const storedLevel = await saveLevelProgress(completedLevel);
  if (storedLevel !== null) setGameLevel(storedLevel);
}

async function onUserSignedIn(setGameLevel: SetGameLevel): Promise<void> {
  setGameLevel(await loadGameProgress());
}
```

Call `onGameStarted` before the game's first level is selected, `onLevelCompleted` only after a level is actually completed, and `onUserSignedIn` from the application's successful sign-in callback. Users must sign in to the same Supabase account on each deployment; authentication sessions are scoped to each site's origin.

## Why lower progress cannot win

The client never reads or compares the current level before saving. Every save invokes `update_highest_level`, which atomically upserts with PostgreSQL `GREATEST(existing, incoming)` and returns the resulting level. The RPC validates that the caller is authenticated as the requested user. Direct table writes are not granted to authenticated clients, so updates cannot bypass the monotonic RPC. Concurrent calls from tabs, devices, and deployments serialize on the primary-key conflict and cannot reduce `highest_level`.
