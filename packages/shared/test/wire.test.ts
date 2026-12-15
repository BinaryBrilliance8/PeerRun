import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runSchema, clientSchema } from "../src/index.js";
test("limits use UTF-8 bytes and bound wire update frames", () => {
  const roomId = randomUUID(),
    language = "python";
  assert.ok(
    runSchema.safeParse({ roomId, language, code: "x".repeat(16384) }).success,
  );
  assert.equal(
    runSchema.safeParse({ roomId, language, code: "🚀".repeat(5000) }).success,
    false,
  );
  assert.equal(
    clientSchema.safeParse({ type: "update", update: "??" }).success,
    false,
  );
  assert.equal(
    clientSchema.safeParse({ type: "cursor", anchor: -1, head: 1 }).success,
    false,
  );
});
