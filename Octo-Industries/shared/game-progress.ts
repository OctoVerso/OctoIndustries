import type { SupabaseClient } from "@supabase/supabase-js";

export function createGameProgressService(supabase: SupabaseClient) {
  async function saveLevelProgress(levelCompleted: number): Promise<number | null> {
    try {
      if (!Number.isInteger(levelCompleted) || levelCompleted < 1) {
        throw new RangeError("levelCompleted must be a positive integer.");
      }

      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;

      const user = userData.user;
      if (!user) {
        console.info("[game-progress] Progress was not saved because no user is signed in.");
        return null;
      }

      const { data, error } = await supabase.rpc("update_highest_level", {
        user_id_param: user.id,
        incoming_level: levelCompleted,
      });
      if (error) throw error;
      if (typeof data !== "number" || !Number.isInteger(data) || data < 1) {
        throw new Error("Supabase returned an invalid stored progress level.");
      }

      return data;
    } catch (error) {
      console.error("[game-progress] Failed to save level progress.", error);
      throw error;
    }
  }

  async function loadGameProgress(): Promise<number> {
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;

      const user = userData.user;
      if (!user) return 1;

      const { data, error } = await supabase
        .from("user_progress")
        .select("highest_level")
        .eq("user_id", user.id)
        .maybeSingle();
      if (error) throw error;
      if (!data) return 1;

      if (
        typeof data.highest_level !== "number" ||
        !Number.isInteger(data.highest_level) ||
        data.highest_level < 1
      ) {
        throw new Error("Supabase returned an invalid stored progress level.");
      }

      return data.highest_level;
    } catch (error) {
      console.error("[game-progress] Failed to load level progress.", error);
      throw error;
    }
  }

  async function saveGameSave(
    gameId: string,
    slotId: string,
    payload: Record<string, unknown>,
    saveVersion = 1,
    operationId: string,
  ): Promise<Record<string, unknown>> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(gameId)) throw new RangeError("Invalid gameId.");
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slotId)) throw new RangeError("Invalid slotId.");
    if (!Number.isInteger(saveVersion) || saveVersion < 1) throw new RangeError("Invalid saveVersion.");
    if (!operationId || typeof operationId !== "string") throw new RangeError("Invalid operationId.");
    const serialized = JSON.stringify(payload);
    if (serialized.length > 65536) throw new RangeError("Save payload exceeds 64 KiB.");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
    const payloadHash = `sha256-${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) throw new Error("Sign in required.");
    const { data, error } = await supabase.rpc("merge_player_save", {
      p_game_id: gameId,
      p_slot_id: slotId,
      p_save_version: saveVersion,
      p_payload: payload,
      p_payload_hash: payloadHash,
      p_operation_id: operationId,
      p_expected_revision: null,
    });
    if (error) throw error;
    if (!data || typeof data !== "object") throw new Error("Supabase returned an invalid save result.");
    return data as Record<string, unknown>;
  }

  async function loadGameSave(gameId: string, slotId = "default"): Promise<Record<string, unknown> | null> {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) return null;
    const { data, error } = await supabase
      .from("player_game_saves")
      .select("revision,save_version,payload,payload_hash,progress_summary,updated_at")
      .eq("game_id", gameId)
      .eq("slot_id", slotId)
      .maybeSingle();
    if (error) throw error;
    return data as Record<string, unknown> | null;
  }

  async function listGameSaveBackups(gameId: string, slotId = "default"): Promise<Record<string, unknown>[]> {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) return [];
    const { data, error } = await supabase
      .from("player_save_revisions")
      .select("revision,save_version,payload,payload_hash,progress_summary,created_at")
      .eq("game_id", gameId)
      .eq("slot_id", slotId)
      .order("revision", { ascending: false })
      .limit(10);
    if (error) throw error;
    return (data || []) as Record<string, unknown>[];
  }

  return { saveLevelProgress, loadGameProgress, saveGameSave, loadGameSave, listGameSaveBackups };
}
