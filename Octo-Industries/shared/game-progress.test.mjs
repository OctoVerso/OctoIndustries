import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { transform } from "esbuild";

const source = await readFile(new URL("./game-progress.ts", import.meta.url), "utf8");
const { code } = await transform(source, { loader: "ts", format: "esm" });
const { createGameProgressService } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);

test("load progress does not turn a failed cloud read into level one", async () => {
  const failure = new Error("network unavailable");
  const service = createGameProgressService({
    auth: { getUser: async () => ({ data: { user: { id: "player-1" } }, error: null }) },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: failure }) }),
      }),
    }),
  });
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(service.loadGameProgress(), (error) => error === failure);
  } finally {
    console.error = originalError;
  }
});

test("load progress starts at level one only without an account or cloud row", async () => {
  const signedOut = createGameProgressService({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  });
  assert.equal(await signedOut.loadGameProgress(), 1);

  const noCloudRow = createGameProgressService({
    auth: { getUser: async () => ({ data: { user: { id: "player-1" } }, error: null }) },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      }),
    }),
  });
  assert.equal(await noCloudRow.loadGameProgress(), 1);
});
