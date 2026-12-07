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
      console.error("[game-progress] Failed to load level progress; starting at level 1.", error);
      return 1;
    }
  }

  return { saveLevelProgress, loadGameProgress };
}
